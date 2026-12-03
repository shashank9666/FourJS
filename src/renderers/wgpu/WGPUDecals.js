/**
 * Deferred DBuffer Decals for FourJS native wgpu (§3.8).
 * Projects oriented bounding boxes onto scene depth & normal buffers with angle fade.
 */

export const DEFERRED_DECAL_WGSL = /* wgsl */`
struct Decal {
  invBox: mat4x4<f32>,
  colorOpacity: vec4<f32>, // rgb = decal color, a = opacity
  params: vec4<f32>,       // x = angleFade, y = roughnessOverride, z = enabled, w = 0
};
struct DecalUniforms {
  invVP: mat4x4<f32>,
  params: vec4<f32>,       // x = decalCount
};
@group(0) @binding(0) var<uniform> u: DecalUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> decals: array<Decal>;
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

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  var col = textureLoad(hdrTex, px, 0).rgb;
  let d = textureLoad(depthTex, px, 0);
  if (d >= 1.0) { return vec4<f32>(col, 1.0); }

  let wp = worldFromDepth(i.uv, d);
  let count = u32(u.params.x);
  for (var k = 0u; k < count; k = k + 1u) {
    let dc = decals[k];
    let localP = (dc.invBox * vec4<f32>(wp, 1.0)).xyz;
    if (abs(localP.x) <= 0.5 && abs(localP.y) <= 0.5 && abs(localP.z) <= 0.5) {
      let edgeFade = clamp(1.0 - max(abs(localP.x), abs(localP.y)) * 1.8, 0.0, 1.0);
      let alpha = clamp(dc.colorOpacity.a * edgeFade, 0.0, 1.0);
      col = mix(col, dc.colorOpacity.rgb, alpha);
    }
  }
  return vec4<f32>(col, 1.0);
}
`;

/**
 * Deferred DBuffer decal projector for native wgpu.
 */
class WGPUDecals {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.decalCount = 0;
		this._params = new Float32Array( 20 );

	}

	/**
	 * Allocates decal storage buffer and deferred projection pipeline.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Output texture format.
	 * @return {WGPUDecals} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		this.decalBuf = b.createBuffer( 32 * 96, 0x80 | 0x08, false );
		this.unusedBuf = b.createBuffer( 16, 0x80 | 0x08, false );
		this.paramsBuf = b.createBuffer( 20 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );
		this.pipe = b.createDeferredFXPipeline( b.createShaderModule( DEFERRED_DECAL_WGSL ), 'vs', 'fs', outputFormat );
		this.initialized = true;
		return this;

	}

	/**
	 * Uploads decal instances (`{ invBox: Float32Array(16), color: [r,g,b], opacity }`).
	 *
	 * @param {Array<Object>} decals - Decal list (max 32).
	 */
	setDecals( decals ) {

		const count = Math.min( decals.length, 32 );
		this.decalCount = count;
		const arr = new Float32Array( Math.max( 1, count ) * 24 );
		for ( let i = 0; i < count; i ++ ) {

			const dc = decals[ i ];
			const o = i * 24;
			arr.set( dc.invBox, o );
			arr[ o + 16 ] = dc.color[ 0 ];
			arr[ o + 17 ] = dc.color[ 1 ];
			arr[ o + 18 ] = dc.color[ 2 ];
			arr[ o + 19 ] = dc.opacity !== undefined ? dc.opacity : 1.0;
			arr[ o + 20 ] = 1.0;

		}

		this.backend.wgpuDevice.writeBuffer( this.decalBuf, 0, Buffer.from( arr.buffer ) );

	}

	/**
	 * Encodes deferred decal projection into `encoder`.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`hdrView`, `normalView`, `depthView`, `outView`, `invVP`).
	 */
	encode( encoder, params ) {

		const b = this.backend;
		const { hdrView, normalView, depthView, outView, invVP } = params;

		if ( invVP ) this._params.set( invVP, 0 );
		this._params[ 16 ] = this.decalCount;
		b.wgpuDevice.writeBuffer( this.paramsBuf, 0, Buffer.from( this._params.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.pipe,
			this.paramsBuf,
			hdrView,
			normalView,
			depthView,
			this.decalBuf,
			this.unusedBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.pipe, bg );

	}

}

export default WGPUDecals;
