/**
 * Scene-wide Signed Distance Field (SDF), DFAO, Distance-Field Shadows, and DFGI
 * for FourJS native wgpu (§2.6).
 */

export const SDF_BUILD_WGSL = /* wgsl */`
struct SDFPrim {
  centerType: vec4<f32>, // xyz = center, w = 0 (box) or 1 (sphere)
  extRadius: vec4<f32>,  // xyz = halfExtents (box) or radius.xxx (sphere), w = primCount on [0]
};
struct SDFParams {
  gridMin: vec4<f32>,    // xyz = min, w = cellSize
  gridDims: vec4<f32>,   // xyz = dims, w = primCount
};
@group(0) @binding(0) var<uniform> u: SDFParams;
@group(0) @binding(1) var<storage, read> prims: array<SDFPrim>;
@group(0) @binding(2) var<storage, read> unusedIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> sdfField: array<f32>;
@group(0) @binding(4) var<storage, read_write> unusedOut: array<f32>;

fn sdBox(p: vec3<f32>, b: vec3<f32>) -> f32 {
  let q = abs(p) - b;
  return length(max(q, vec3<f32>(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = vec3<u32>(u32(u.gridDims.x), u32(u.gridDims.y), u32(u.gridDims.z));
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) { return; }

  let wp = u.gridMin.xyz + (vec3<f32>(gid) + 0.5) * u.gridMin.w;
  let count = u32(u.gridDims.w);
  var bestD = 100.0;
  for (var i = 0u; i < count; i = i + 1u) {
    let pr = prims[i];
    let rel = wp - pr.centerType.xyz;
    var d = 100.0;
    if (pr.centerType.w > 0.5) {
      d = length(rel) - pr.extRadius.x;
    } else {
      d = sdBox(rel, pr.extRadius.xyz);
    }
    bestD = min(bestD, d);
  }

  let idx = gid.x + gid.y * dims.x + gid.z * dims.x * dims.y;
  sdfField[idx] = bestD;
}
`;

export const SDF_TRACE_WGSL = /* wgsl */`
struct SDFTraceParams {
  invVP: mat4x4<f32>,
  gridMin: vec4<f32>,    // xyz = min, w = cellSize
  gridDims: vec4<f32>,   // xyz = dims, w = mode (0=off, 1=DFAO, 2=DFShadows, 3=DFGI)
  lightDir: vec4<f32>,   // xyz = dir to light, w = softness
};
@group(0) @binding(0) var<uniform> u: SDFTraceParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> sdfField: array<f32>;
@group(0) @binding(5) var<storage, read> unusedBuf: array<f32>;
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

fn sampleSDF(wp: vec3<f32>) -> f32 {
  let dims = vec3<i32>(i32(u.gridDims.x), i32(u.gridDims.y), i32(u.gridDims.z));
  let cell = max(u.gridMin.w, 1e-3);
  let gp = (wp - u.gridMin.xyz) / cell - 0.5;
  let base = clamp(vec3<i32>(floor(gp)), vec3<i32>(0), dims - 1);
  let f = clamp(gp - vec3<f32>(base), vec3<f32>(0.0), vec3<f32>(1.0));

  var acc = 0.0;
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
        acc = acc + sdfField[idx] * (wx * wy * wz);
      }
    }
  }
  return acc;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let col = textureLoad(hdrTex, px, 0).rgb;
  let d = textureLoad(depthTex, px, 0);
  let mode = i32(u.gridDims.w + 0.5);
  if (mode == 0 || d >= 1.0) { return vec4<f32>(col, 1.0); }

  let N = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let wp = worldFromDepth(i.uv, d);

  if (mode == 1) {
    // DFAO: sample SDF along normal at increasing distances
    var ao = 1.0;
    var weight = 0.5;
    for (var s = 1; s <= 5; s = s + 1) {
      let hr = 0.25 * f32(s);
      let dist = sampleSDF(wp + N * hr);
      ao = ao - weight * clamp(hr - dist, 0.0, 1.0);
      weight = weight * 0.5;
    }
    ao = clamp(ao, 0.1, 1.0);
    return vec4<f32>(col * ao, ao);
  }

  if (mode == 2) {
    // Distance-Field Soft Shadows
    let rd = normalize(u.lightDir.xyz);
    var res = 1.0;
    var t = 0.1;
    let k = max(u.lightDir.w, 2.0);
    for (var s = 0; s < 16; s = s + 1) {
      let h = sampleSDF(wp + N * 0.05 + rd * t);
      if (h < 0.02) {
        res = 0.0;
        break;
      }
      res = min(res, k * h / t);
      t = t + clamp(h, 0.05, 1.0);
      if (t > 12.0) { break; }
    }
    let vis = clamp(res, 0.1, 1.0);
    return vec4<f32>(col * vis, vis);
  }

  // mode == 3: DFGI sky visibility + bounce approximation
  let skyVis = clamp(sampleSDF(wp + N * 1.0) * 0.5 + 0.5, 0.0, 1.0);
  let dfgi = vec3<f32>(0.25, 0.35, 0.5) * skyVis * 0.4;
  return vec4<f32>(col + dfgi, 1.0);
}
`;

/**
 * Scene-wide 3D SDF, DFAO, Distance-Field Shadows, and DFGI for native wgpu.
 */
class WGPUSDF {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.gridDims = [ 16, 16, 16 ];
		this.gridMin = [ - 4.0, - 4.0, - 4.0 ];
		this.cellSize = 0.5;
		this.primCount = 0;

		this._buildParams = new Float32Array( 8 );
		this._traceParams = new Float32Array( 28 );

	}

	/**
	 * Allocates 3D SDF field buffer and build + trace pipelines.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Output texture format.
	 * @return {WGPUSDF} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		const cellCount = this.gridDims[ 0 ] * this.gridDims[ 1 ] * this.gridDims[ 2 ];

		this.primBuf = b.createBuffer( 64 * 32, 0x80 | 0x08, false );
		this.sdfBuf = b.createBuffer( cellCount * 4, 0x80 | 0x08 | 0x04, false );
		this.unusedBuf = b.createBuffer( 16, 0x80 | 0x08, false );
		this.unusedWriteBuf = b.createBuffer( 16, 0x80 | 0x08, false );
		this.buildParamsBuf = b.createBuffer( 32, 0x40 | 0x08, false );
		this.traceParamsBuf = b.createBuffer( 28 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		this.buildPipe = b.createStorageComputePipeline( b.createShaderModule( SDF_BUILD_WGSL ), 'main' );
		this.buildBG = b.createStorageComputeBindGroup( this.buildPipe, this.buildParamsBuf, this.primBuf, this.unusedBuf, this.sdfBuf, this.unusedWriteBuf );
		this.tracePipe = b.createDeferredFXPipeline( b.createShaderModule( SDF_TRACE_WGSL ), 'vs', 'fs', outputFormat );

		this.initialized = true;
		return this;

	}

	/**
	 * Uploads scene SDF primitives (`{ type: 'box'|'sphere', center: [x,y,z], halfExtents|radius }`).
	 *
	 * @param {Array<Object>} primitives - Primitive descriptors.
	 */
	setPrimitives( primitives ) {

		const count = Math.min( primitives.length, 64 );
		this.primCount = count;
		const arr = new Float32Array( Math.max( 1, count ) * 8 );
		for ( let i = 0; i < count; i ++ ) {

			const p = primitives[ i ];
			const o = i * 8;
			arr[ o ] = p.center[ 0 ];
			arr[ o + 1 ] = p.center[ 1 ];
			arr[ o + 2 ] = p.center[ 2 ];
			arr[ o + 3 ] = p.type === 'sphere' ? 1.0 : 0.0;
			if ( p.type === 'sphere' ) {

				arr[ o + 4 ] = p.radius;
				arr[ o + 5 ] = p.radius;
				arr[ o + 6 ] = p.radius;

			} else {

				arr[ o + 4 ] = p.halfExtents[ 0 ];
				arr[ o + 5 ] = p.halfExtents[ 1 ];
				arr[ o + 6 ] = p.halfExtents[ 2 ];

			}

		}

		this.backend.wgpuDevice.writeBuffer( this.primBuf, 0, Buffer.from( arr.buffer ) );

	}

	/**
	 * Dispatches GPU compute pass to populate the 3D scene SDF volume.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 */
	encodeBuild( encoder ) {

		this._buildParams[ 0 ] = this.gridMin[ 0 ];
		this._buildParams[ 1 ] = this.gridMin[ 1 ];
		this._buildParams[ 2 ] = this.gridMin[ 2 ];
		this._buildParams[ 3 ] = this.cellSize;
		this._buildParams[ 4 ] = this.gridDims[ 0 ];
		this._buildParams[ 5 ] = this.gridDims[ 1 ];
		this._buildParams[ 6 ] = this.gridDims[ 2 ];
		this._buildParams[ 7 ] = this.primCount;
		this.backend.wgpuDevice.writeBuffer( this.buildParamsBuf, 0, Buffer.from( this._buildParams.buffer ) );

		encoder.dispatchCompute(
			this.buildPipe,
			this.buildBG,
			Math.ceil( this.gridDims[ 0 ] / 4 ),
			Math.ceil( this.gridDims[ 1 ] / 4 ),
			Math.ceil( this.gridDims[ 2 ] / 4 )
		);

	}

	/**
	 * Encodes DFAO (`mode=1`), Distance-Field Soft Shadows (`mode=2`), or DFGI (`mode=3`).
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`mode`, `hdrView`, `normalView`, `depthView`, `outView`, `invVP`, `lightDir`, `softness`).
	 */
	encodeTrace( encoder, params ) {

		const b = this.backend;
		const {
			mode = 1,
			hdrView,
			normalView,
			depthView,
			outView,
			invVP,
			lightDir = [ 0.5, 1.0, 0.3 ],
			softness = 8.0
		} = params;

		if ( invVP ) this._traceParams.set( invVP, 0 );
		this._traceParams[ 16 ] = this.gridMin[ 0 ];
		this._traceParams[ 17 ] = this.gridMin[ 1 ];
		this._traceParams[ 18 ] = this.gridMin[ 2 ];
		this._traceParams[ 19 ] = this.cellSize;
		this._traceParams[ 20 ] = this.gridDims[ 0 ];
		this._traceParams[ 21 ] = this.gridDims[ 1 ];
		this._traceParams[ 22 ] = this.gridDims[ 2 ];
		this._traceParams[ 23 ] = mode;
		this._traceParams[ 24 ] = lightDir[ 0 ];
		this._traceParams[ 25 ] = lightDir[ 1 ];
		this._traceParams[ 26 ] = lightDir[ 2 ];
		this._traceParams[ 27 ] = softness;
		b.wgpuDevice.writeBuffer( this.traceParamsBuf, 0, Buffer.from( this._traceParams.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.tracePipe,
			this.traceParamsBuf,
			hdrView,
			normalView,
			depthView,
			this.sdfBuf,
			this.unusedBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.tracePipe, bg );

	}

}

export default WGPUSDF;
