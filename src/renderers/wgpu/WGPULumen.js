/**
 * Lumen-lite GI & Rough Reflections for FourJS native wgpu:
 * - Persistent 3D world-space surface/radiance cache (16x8x16 voxel probe grid)
 * - Dynamic emissive injection + temporal surface cache update
 * - Multi-bounce 3D radiance propagation (far-field & off-screen GI)
 * - Hybrid screen-space + world-space final gather + rough specular reflections
 * - Quality presets & DynamicGlobalIlluminationMethod / ReflectionMethod controls
 */

export const LUMEN_INJECT_WGSL = /* wgsl */`
struct LumenParams {
  invVP: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  gridMin: vec4<f32>,      // xyz = min, w = cellSize
  gridDims: vec4<f32>,     // xyz = dims, w = updateSpeed
  params: vec4<f32>,       // x = emissiveBoost, y = multiBounce, z = maxTraceDist, w = reset
};
@group(0) @binding(0) var<uniform> u: LumenParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var emissiveTex: texture_2d<f32>;
@group(0) @binding(3) var albedoTex: texture_2d<f32>;
@group(0) @binding(4) var normalTex: texture_2d<f32>;
@group(0) @binding(5) var depthTex: texture_depth_2d;
@group(0) @binding(6) var<storage, read_write> radianceCache: array<vec4<f32>>;

fn worldFromDepth(uv: vec2<f32>, d: f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0, d, 1.0);
  let wp = u.invVP * ndc;
  return wp.xyz / wp.w;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec3<u32>(u32(u.gridDims.x), u32(u.gridDims.y), u32(u.gridDims.z));
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) { return; }

  let idx = gid.x + gid.y * dims.x + gid.z * dims.x * dims.y;
  let cellSize = u.gridMin.w;
  let cellCenter = u.gridMin.xyz + (vec3<f32>(gid) + 0.5) * cellSize;

  var prev = radianceCache[idx];
  if (u.params.w > 0.5) {
    prev = vec4<f32>(0.0);
  }

  let clip = u.viewProj * vec4<f32>(cellCenter, 1.0);
  if (clip.w <= 0.001) {
    radianceCache[idx] = prev;
    return;
  }
  let ndc = clip.xyz / clip.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    // Off-screen cell retains persistent radiance
    radianceCache[idx] = prev;
    return;
  }

  let texDim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(uv * vec2<f32>(texDim)), vec2<i32>(0), texDim - 1);
  let d = textureLoad(depthTex, px, 0);
  if (d >= 1.0) {
    radianceCache[idx] = prev;
    return;
  }

  let surfWorld = worldFromDepth(uv, d);
  let dist = length(surfWorld - cellCenter);
  if (dist > cellSize * 1.5) {
    radianceCache[idx] = prev;
    return;
  }

  let direct = textureLoad(hdrTex, px, 0).rgb;
  let emissive = textureLoad(emissiveTex, px, 0).rgb * u.params.x;
  let albedo = textureLoad(albedoTex, px, 0).rgb;
  let injected = direct * albedo + emissive + prev.rgb * albedo * u.params.y;
  let alpha = clamp(u.gridDims.w, 0.05, 1.0);
  let blended = mix(prev.rgb, injected, alpha);
  radianceCache[idx] = vec4<f32>(blended, 1.0);
}
`;

export const LUMEN_PROPAGATE_WGSL = /* wgsl */`
struct LumenParams {
  invVP: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  gridMin: vec4<f32>,
  gridDims: vec4<f32>,
  params: vec4<f32>, // y = multiBounce
};
@group(0) @binding(0) var<uniform> u: LumenParams;
@group(0) @binding(1) var<storage, read> cacheSrc: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> cacheDst: array<vec4<f32>>;

fn getCell(p: vec3<i32>, dims: vec3<i32>) -> vec4<f32> {
  if (p.x < 0 || p.y < 0 || p.z < 0 || p.x >= dims.x || p.y >= dims.y || p.z >= dims.z) {
    return vec4<f32>(0.0);
  }
  let idx = u32(p.x + p.y * dims.x + p.z * dims.x * dims.y);
  return cacheSrc[idx];
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec3<i32>(i32(u.gridDims.x), i32(u.gridDims.y), i32(u.gridDims.z));
  let p = vec3<i32>(gid);
  if (p.x >= dims.x || p.y >= dims.y || p.z >= dims.z) { return; }

  let idx = u32(p.x + p.y * dims.x + p.z * dims.x * dims.y);
  let selfVal = cacheSrc[idx];
  var nSum = vec3<f32>(0.0);
  var wSum = 0.0;

  let offsets = array<vec3<i32>, 6>(
    vec3<i32>(1, 0, 0), vec3<i32>(-1, 0, 0),
    vec3<i32>(0, 1, 0), vec3<i32>(0, -1, 0),
    vec3<i32>(0, 0, 1), vec3<i32>(0, 0, -1)
  );
  for (var i = 0; i < 6; i = i + 1) {
    let nc = getCell(p + offsets[i], dims);
    if (nc.w > 0.0 || dot(nc.rgb, vec3<f32>(1.0)) > 0.0) {
      nSum = nSum + nc.rgb;
      wSum = wSum + 1.0;
    }
  }

  let bounce = clamp(u.params.y, 0.0, 0.9);
  let avgNeighbor = select(vec3<f32>(0.0), nSum / max(wSum, 1.0), wSum > 0.0);
  let propagated = max(selfVal.rgb, avgNeighbor * bounce);
  cacheDst[idx] = vec4<f32>(propagated, max(selfVal.w, select(0.0, 0.5, wSum > 0.0)));
}
`;

export const LUMEN_GATHER_WGSL = /* wgsl */`
struct LumenParams {
  invVP: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  gridMin: vec4<f32>,      // xyz = min, w = cellSize
  gridDims: vec4<f32>,     // xyz = dims, w = updateSpeed
  params: vec4<f32>,       // x = giStrength, y = reflStrength, z = maxTraceDist, w = skyBoost
};
@group(0) @binding(0) var<uniform> u: LumenParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var albedoTex: texture_2d<f32>;
@group(0) @binding(4) var depthTex: texture_depth_2d;
@group(0) @binding(5) var<storage, read> radianceCache: array<vec4<f32>>;
@group(0) @binding(6) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

fn worldFromDepth(uv: vec2<f32>, d: f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0, d, 1.0);
  let wp = u.invVP * ndc;
  return wp.xyz / wp.w;
}

fn sampleCache(worldPos: vec3<f32>) -> vec3<f32> {
  let dims = vec3<i32>(i32(u.gridDims.x), i32(u.gridDims.y), i32(u.gridDims.z));
  let cellSize = max(u.gridMin.w, 1e-3);
  let gp = (worldPos - u.gridMin.xyz) / cellSize - 0.5;
  let base = clamp(vec3<i32>(floor(gp)), vec3<i32>(0), dims - 1);
  let f = clamp(gp - vec3<f32>(base), vec3<f32>(0.0), vec3<f32>(1.0));

  var acc = vec3<f32>(0.0);
  for (var dz = 0; dz <= 1; dz = dz + 1) {
    let wz = select(1.0 - f.z, f.z, dz == 1);
    let cz = min(base.z + dz, dims.z - 1);
    for (var dy = 0; dy <= 1; dy = dy + 1) {
      let wy = select(1.0 - f.y, f.y, dy == 1);
      let cy = min(base.y + dy, dims.y - 1);
      for (var dx = 0; dx <= 1; dx = dx + 1) {
        let wx = select(1.0 - f.x, f.x, dx == 1);
        let cx = min(base.x + dx, dims.x - 1);
        let idx = u32(cx + cy * dims.x + cz * dims.x * dims.y);
        acc = acc + radianceCache[idx].rgb * (wx * wy * wz);
      }
    }
  }
  return acc;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let d = textureLoad(depthTex, px, 0);
  let direct = textureLoad(hdrTex, px, 0).rgb;
  if (d >= 1.0) {
    return vec4<f32>(direct, 1.0);
  }

  let N = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let albSample = textureLoad(albedoTex, px, 0);
  let albedo = albSample.rgb;
  let roughness = clamp(albSample.a, 0.04, 1.0);
  let world = worldFromDepth(i.uv, d);
  let V = normalize(worldFromDepth(i.uv, 0.0) - worldFromDepth(i.uv, 0.5));
  let R = reflect(-V, N);

  // World-space radiance cache lookup (off-screen + far-field + multi-bounce)
  let cellSize = u.gridMin.w;
  let worldGI = sampleCache(world + N * cellSize * 0.75);
  let worldRefl = sampleCache(world + R * cellSize * (1.0 + roughness * 2.0));

  // Near-field screen-space GI + rough reflection trace
  var ssGI = vec3<f32>(0.0);
  var ssRefl = vec3<f32>(0.0);
  var ssReflHit = 0.0;
  let traceDist = u.params.z;

  for (var s = 1; s <= 4; s = s + 1) {
    let stepD = (f32(s) / 4.0) * traceDist;
    let rp = world + R * stepD;
    let clip = u.viewProj * vec4<f32>(rp, 1.0);
    if (clip.w > 0.001) {
      let ndc = clip.xyz / clip.w;
      let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
      if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
        let spx = clamp(vec2<i32>(suv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
        let sd = textureLoad(depthTex, spx, 0);
        if (sd < 1.0) {
          let sWorld = worldFromDepth(suv, sd);
          if (length(sWorld - rp) < cellSize * 0.8 && ssReflHit < 0.5) {
            ssRefl = textureSampleLevel(hdrTex, samp, suv, 0.0).rgb;
            ssReflHit = 1.0;
          }
          ssGI = ssGI + textureSampleLevel(hdrTex, samp, suv, 0.0).rgb * max(dot(N, normalize(sWorld - world)), 0.0);
        }
      }
    }
  }
  ssGI = ssGI * 0.25;

  let gi = mix(worldGI, max(worldGI, ssGI), 0.5) * albedo * u.params.x;
  let roughRefl = mix(ssRefl, worldRefl, clamp(roughness * 0.85 + (1.0 - ssReflHit), 0.0, 1.0));
  let fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  let refl = roughRefl * fresnel * (1.0 - roughness * 0.5) * u.params.y;

  return vec4<f32>(direct + gi + refl, 1.0);
}
`;

export const LUMEN_QUALITY_PRESETS = {
	lite: { updateSpeed: 0.2, multiBounce: 0.45, giStrength: 0.85, reflectionStrength: 0.6, maxTraceDistance: 4.0 },
	medium: { updateSpeed: 0.25, multiBounce: 0.55, giStrength: 1.0, reflectionStrength: 0.8, maxTraceDistance: 6.0 },
	high: { updateSpeed: 0.35, multiBounce: 0.65, giStrength: 1.1, reflectionStrength: 1.0, maxTraceDistance: 8.0 },
	epic: { updateSpeed: 0.5, multiBounce: 0.75, giStrength: 1.2, reflectionStrength: 1.15, maxTraceDistance: 12.0 }
};

/**
 * Lumen-lite hybrid dynamic GI and rough reflection pipeline for native wgpu.
 */
class WGPULumen {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.dynamicGIMethod = 'lumen'; // 'lumen' | 'ssgi' | 'none'
		this.reflectionMethod = 'lumen'; // 'lumen' | 'ssr' | 'ibl' | 'none'
		this.quality = 'medium';

		this.gridDims = [ 16, 8, 16 ];
		this.gridMin = [ - 8.0, - 2.0, - 8.0 ];
		this.cellSize = 1.0;

		this.updateSpeed = 0.25;
		this.emissiveBoost = 1.5;
		this.multiBounce = 0.55;
		this.giStrength = 1.0;
		this.reflectionStrength = 0.8;
		this.maxTraceDistance = 6.0;

		this._params = new Float32Array( 44 );

	}

	/**
	 * Applies a named Lumen quality preset (`lite`, `medium`, `high`, `epic`).
	 *
	 * @param {string} presetName - Preset identifier.
	 */
	setQuality( presetName ) {

		const p = LUMEN_QUALITY_PRESETS[ presetName ];
		if ( ! p ) return;
		this.quality = presetName;
		this.updateSpeed = p.updateSpeed;
		this.multiBounce = p.multiBounce;
		this.giStrength = p.giStrength;
		this.reflectionStrength = p.reflectionStrength;
		this.maxTraceDistance = p.maxTraceDistance;

	}

	/**
	 * Allocates the persistent 3D radiance cache buffers and compute/gather pipelines.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Gather output texture format.
	 * @return {WGPULumen} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		const cellCount = this.gridDims[ 0 ] * this.gridDims[ 1 ] * this.gridDims[ 2 ];
		const bufBytes = cellCount * 16;

		this.cacheA = b.createBuffer( bufBytes, 0x80 | 0x08 | 0x04, false );
		this.cacheB = b.createBuffer( bufBytes, 0x80 | 0x08 | 0x04, false );
		this.paramsBuf = b.createBuffer( 44 * 4, 0x40 | 0x08, false );
		this.gatherParamsBuf = b.createBuffer( 44 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		this.injectPipe = b.createLumenInjectPipeline( b.createShaderModule( LUMEN_INJECT_WGSL ), 'main' );
		this.propagatePipe = b.createLumenPropagatePipeline( b.createShaderModule( LUMEN_PROPAGATE_WGSL ), 'main' );
		this.gatherPipe = b.createLumenGatherPipeline( b.createShaderModule( LUMEN_GATHER_WGSL ), 'vs', 'fs', outputFormat );

		this.propBG = b.createLumenPropagateBindGroup( this.propagatePipe, this.paramsBuf, this.cacheA, this.cacheB );
		this.initialized = true;
		return this;

	}

	/**
	 * Encodes Surface/Emissive Injection -> Multi-bounce Propagation -> Hybrid Gather.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Frame inputs (`hdrView`, `emissiveView`, `albedoView`, `normalView`, `depthView`, `outView`, `invVP`, `viewProj`, `reset`).
	 */
	encode( encoder, params ) {

		const b = this.backend;
		const {
			hdrView,
			emissiveView,
			albedoView,
			normalView,
			depthView,
			outView,
			invVP,
			viewProj,
			reset = false
		} = params;

		if ( invVP ) this._params.set( invVP, 0 );
		if ( viewProj ) this._params.set( viewProj, 16 );
		this._params[ 32 ] = this.gridMin[ 0 ];
		this._params[ 33 ] = this.gridMin[ 1 ];
		this._params[ 34 ] = this.gridMin[ 2 ];
		this._params[ 35 ] = this.cellSize;
		this._params[ 36 ] = this.gridDims[ 0 ];
		this._params[ 37 ] = this.gridDims[ 1 ];
		this._params[ 38 ] = this.gridDims[ 2 ];
		this._params[ 39 ] = this.updateSpeed;
		this._params[ 40 ] = this.emissiveBoost;
		this._params[ 41 ] = this.multiBounce;
		this._params[ 42 ] = this.maxTraceDistance;
		this._params[ 43 ] = reset ? 1.0 : 0.0;
		b.wgpuDevice.writeBuffer( this.paramsBuf, 0, Buffer.from( this._params.buffer ) );

		const injectBG = b.createLumenInjectBindGroup(
			this.injectPipe,
			this.paramsBuf,
			hdrView,
			emissiveView,
			albedoView,
			normalView,
			depthView,
			this.cacheA
		);
		const gx = Math.ceil( this.gridDims[ 0 ] / 4 );
		const gy = Math.ceil( this.gridDims[ 1 ] / 4 );
		const gz = Math.ceil( this.gridDims[ 2 ] / 4 );

		encoder.dispatchCompute( this.injectPipe, injectBG, gx, gy, gz );
		encoder.dispatchCompute( this.propagatePipe, this.propBG, gx, gy, gz );
		encoder.copyBufferToBuffer( this.cacheB, this.cacheA, this.gridDims[ 0 ] * this.gridDims[ 1 ] * this.gridDims[ 2 ] * 16 );

		this._params[ 40 ] = this.dynamicGIMethod === 'none' ? 0.0 : this.giStrength;
		this._params[ 41 ] = this.reflectionMethod === 'none' ? 0.0 : this.reflectionStrength;
		b.wgpuDevice.writeBuffer( this.gatherParamsBuf, 0, Buffer.from( this._params.buffer ) );

		const gatherBG = b.createLumenGatherBindGroup(
			this.gatherPipe,
			this.gatherParamsBuf,
			hdrView,
			normalView,
			albedoView,
			depthView,
			this.cacheB,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.gatherPipe, gatherBG );

	}

}

export default WGPULumen;
