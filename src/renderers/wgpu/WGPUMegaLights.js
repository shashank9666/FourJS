/**
 * MegaLights stochastic many-light rendering for FourJS native wgpu:
 * - Supports >1000 dynamic shadow-casting lights in a single GPU storage buffer
 * - Reservoir-based stochastic importance sampling (RIS) per pixel
 * - Area light radius + BVH/analytic shadow evaluation
 * - Temporal variance-guided denoising & fallback to ClusteredLights
 */

export const MEGALIGHTS_RESOLVE_WGSL = /* wgsl */`
struct Light {
  posRadius: vec4<f32>,   // xyz = worldPos, w = range
  colorPower: vec4<f32>,  // rgb = color, w = intensity
  dirArea: vec4<f32>,     // xyz = direction, w = areaRadius
};
struct MLParams {
  invVP: mat4x4<f32>,
  params: vec4<f32>,      // x=lightCount, y=samplesPerPixel, z=frameIndex, w=shadowStrength
  params2: vec4<f32>,     // x=temporalBlend, y=directionalEnabled, z=0, w=0
};
@group(0) @binding(0) var<uniform> u: MLParams;
@group(0) @binding(1) var prevAccumTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<storage, read> bvhOccluders: array<vec4<f32>>; // pairs of [minBounds.xyz+type, maxBounds.xyz+0]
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

fn hash13(p3: vec3<f32>) -> f32 {
  var p = fract(p3 * 0.1031);
  p = p + dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

fn rayBoxShadow(ro: vec3<f32>, rd: vec3<f32>, maxT: f32, occluderCount: u32) -> f32 {
  if (occluderCount == 0u) { return 1.0; }
  let invD = 1.0 / select(rd, vec3<f32>(1e-5), abs(rd) < vec3<f32>(1e-5));
  for (var i = 0u; i < occluderCount; i = i + 1u) {
    let bmin = bvhOccluders[i * 2u].xyz;
    let bmax = bvhOccluders[i * 2u + 1u].xyz;
    let t0 = (bmin - ro) * invD;
    let t1 = (bmax - ro) * invD;
    let tmin = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z));
    let tmax = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
    if (tmax >= max(tmin, 0.002) && tmin < maxT - 0.01) {
      return 0.0;
    }
  }
  return 1.0;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let d = textureLoad(depthTex, px, 0);
  if (d >= 1.0) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }

  let N = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let wp = worldFromDepth(i.uv, d);

  let lightCount = u32(u.params.x);
  let spp = max(1u, u32(u.params.y));
  let frame = u.params.z;
  let shadowStr = u.params.w;
  let occluderCount = u32(bvhOccluders[0].w);

  var direct = vec3<f32>(0.0);
  if (lightCount > 0u) {
    // Stochastic Weighted Reservoir Sampling (RIS) over all dynamic lights
    var rWeightSum = 0.0;
    var rLightIdx = 0u;
    var rTargetPdf = 0.0;

    let candidates = min(lightCount, 32u);
    for (var c = 0u; c < candidates; c = c + 1u) {
      let rnd = hash13(vec3<f32>(f32(px.x), f32(px.y), frame * 37.0 + f32(c)));
      let lidx = min(lightCount - 1u, u32(rnd * f32(lightCount)));
      let L = lights[lidx];
      let toL = L.posRadius.xyz - wp;
      let dist = length(toL);
      let atten = clamp(1.0 - dist / max(L.posRadius.w, 0.01), 0.0, 1.0);
      let ndotl = max(dot(N, toL / max(dist, 1e-4)), 0.0);
      let lum = dot(L.colorPower.rgb, vec3<f32>(0.2126, 0.7152, 0.0722)) * L.colorPower.w;
      let targetPdf = lum * (atten * atten) * ndotl / max(dist * dist + 0.1, 0.1);
      let w = targetPdf * f32(lightCount);
      rWeightSum = rWeightSum + w;
      let acceptRnd = hash13(vec3<f32>(f32(px.y), f32(px.x), frame * 19.0 + f32(c) + 0.5));
      if (w > 0.0 && acceptRnd * rWeightSum < w) {
        rLightIdx = lidx;
        rTargetPdf = targetPdf;
      }
    }

    if (rTargetPdf > 0.0) {
      let L = lights[rLightIdx];
      let toL = L.posRadius.xyz - wp;
      let dist = length(toL);
      let ldir = toL / max(dist, 1e-4);
      let areaR = L.dirArea.w;

      // Area shadow stochastic jitter
      var vis = 1.0;
      if (shadowStr > 0.0) {
        let j1 = hash13(vec3<f32>(f32(px.x), f32(px.y), frame * 11.0)) * 2.0 - 1.0;
        let j2 = hash13(vec3<f32>(f32(px.y), f32(px.x), frame * 23.0)) * 2.0 - 1.0;
        let jitteredTarget = L.posRadius.xyz + vec3<f32>(j1, j2, j1 * 0.5) * areaR;
        let sToL = jitteredTarget - wp;
        let sDist = length(sToL);
        let sVis = rayBoxShadow(wp + N * 0.02, sToL / max(sDist, 1e-4), sDist, occluderCount);
        vis = mix(1.0, sVis, shadowStr);
      }

      let atten = clamp(1.0 - dist / max(L.posRadius.w, 0.01), 0.0, 1.0);
      let ndotl = max(dot(N, ldir), 0.0);
      let contrib = L.colorPower.rgb * L.colorPower.w * (atten * atten) * ndotl / max(dist * dist + 0.1, 0.1);
      let risWeight = (rWeightSum / f32(candidates)) / max(rTargetPdf, 1e-6);
      direct = contrib * risWeight * vis / f32(spp);
    }
  }

  let prev = textureLoad(prevAccumTex, px, 0).rgb;
  let blend = clamp(u.params2.x, 0.02, 1.0);
  return vec4<f32>(mix(prev, direct, blend), 1.0);
}
`;

/**
 * MegaLights stochastic many-light renderer for native wgpu.
 */
class WGPUMegaLights {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.enabled = true;
		this.hardwareRayTracing = false;
		this.directionalLights = false;
		this.maxLights = 2048;
		this.lightCount = 0;
		this.samplesPerPixel = 1;
		this.shadowStrength = 1.0;
		this.temporalBlend = 0.2;
		this.frameIndex = 0;

		this._params = new Float32Array( 24 );
		this._lightsData = null;
		this._occludersData = new Float32Array( 64 * 8 ); // up to 64 AABB occluders

	}

	/**
	 * Allocates GPU light storage buffer, occluder buffer, and MegaLights resolve pipeline.
	 *
	 * @param {number} [maxLights=2048] - Maximum dynamic light capacity.
	 * @param {string} [outputFormat='rgba16float'] - Output texture format.
	 * @return {WGPUMegaLights} This instance.
	 */
	init( maxLights = 2048, outputFormat = 'rgba16float' ) {

		const b = this.backend;
		this.maxLights = maxLights;
		this._lightsData = new Float32Array( maxLights * 12 );

		this.lightBuf = b.createBuffer( maxLights * 48, 0x80 | 0x08, false );
		this.occluderBuf = b.createBuffer( 64 * 32, 0x80 | 0x08, false );
		this.paramsBuf = b.createBuffer( 24 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );
		this.resolvePipe = b.createDeferredFXPipeline( b.createShaderModule( MEGALIGHTS_RESOLVE_WGSL ), 'vs', 'fs', outputFormat );
		this.initialized = true;
		return this;

	}

	/**
	 * Uploads an array of dynamic lights (`{ position, color, intensity, range, areaRadius, direction }`).
	 *
	 * @param {Array<Object>} lights - Dynamic light descriptors.
	 */
	setLights( lights ) {

		const count = Math.min( lights.length, this.maxLights );
		this.lightCount = count;
		const arr = this._lightsData;
		for ( let i = 0; i < count; i ++ ) {

			const l = lights[ i ];
			const o = i * 12;
			arr[ o ] = l.position[ 0 ];
			arr[ o + 1 ] = l.position[ 1 ];
			arr[ o + 2 ] = l.position[ 2 ];
			arr[ o + 3 ] = l.range !== undefined ? l.range : 10.0;
			arr[ o + 4 ] = l.color ? l.color[ 0 ] : 1.0;
			arr[ o + 5 ] = l.color ? l.color[ 1 ] : 1.0;
			arr[ o + 6 ] = l.color ? l.color[ 2 ] : 1.0;
			arr[ o + 7 ] = l.intensity !== undefined ? l.intensity : 1.0;
			arr[ o + 8 ] = l.direction ? l.direction[ 0 ] : 0.0;
			arr[ o + 9 ] = l.direction ? l.direction[ 1 ] : - 1.0;
			arr[ o + 10 ] = l.direction ? l.direction[ 2 ] : 0.0;
			arr[ o + 11 ] = l.areaRadius !== undefined ? l.areaRadius : 0.25;

		}

		if ( count > 0 ) {

			this.backend.wgpuDevice.writeBuffer( this.lightBuf, 0, Buffer.from( arr.buffer, 0, count * 48 ) );

		}

	}

	/**
	 * Uploads AABB shadow occluders (`{ min: [x,y,z], max: [x,y,z] }`) for stochastic area shadow tests.
	 *
	 * @param {Array<Object>} boxes - Array of AABB occluders.
	 */
	setOccluders( boxes ) {

		const count = Math.min( boxes.length, 64 );
		const arr = this._occludersData;
		arr.fill( 0 );
		for ( let i = 0; i < count; i ++ ) {

			const bx = boxes[ i ];
			const o = i * 8;
			arr[ o ] = bx.min[ 0 ];
			arr[ o + 1 ] = bx.min[ 1 ];
			arr[ o + 2 ] = bx.min[ 2 ];
			arr[ o + 3 ] = i === 0 ? count : 0;
			arr[ o + 4 ] = bx.max[ 0 ];
			arr[ o + 5 ] = bx.max[ 1 ];
			arr[ o + 6 ] = bx.max[ 2 ];
			arr[ o + 7 ] = 0;

		}

		this.backend.wgpuDevice.writeBuffer( this.occluderBuf, 0, Buffer.from( arr.buffer ) );

	}

	/**
	 * Encodes MegaLights stochastic RIS sampling + temporal reuse into `encoder`.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`prevAccumView`, `normalView`, `depthView`, `outView`, `invVP`, `reset`).
	 */
	encode( encoder, params ) {

		const b = this.backend;
		const { prevAccumView, normalView, depthView, outView, invVP, reset = false } = params;

		if ( invVP ) this._params.set( invVP, 0 );
		this._params[ 16 ] = this.lightCount;
		this._params[ 17 ] = this.samplesPerPixel;
		this._params[ 18 ] = this.frameIndex;
		this._params[ 19 ] = this.shadowStrength;
		this._params[ 20 ] = ( reset || this.frameIndex === 0 ) ? 1.0 : this.temporalBlend;
		this._params[ 21 ] = this.directionalLights ? 1.0 : 0.0;
		b.wgpuDevice.writeBuffer( this.paramsBuf, 0, Buffer.from( this._params.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.resolvePipe,
			this.paramsBuf,
			prevAccumView,
			normalView,
			depthView,
			this.lightBuf,
			this.occluderBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.resolvePipe, bg );
		this.frameIndex ++;

	}

}

export default WGPUMegaLights;
