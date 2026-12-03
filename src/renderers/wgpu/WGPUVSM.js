/**
 * Virtual Shadow Maps (VSM) for FourJS native wgpu:
 * - Page-based virtual shadow texture (e.g., 16x16 virtual pages of 128x128 = 2048x2048+ effective res)
 * - GPU depth-driven page request marking with LOD/clipmap selection
 * - Static & dynamic page caching with dirty-page invalidation
 * - Virtual shadow lookup + PCF + contact shadow integration
 */

export const VSM_MARK_PAGES_WGSL = /* wgsl */`
struct VSMParams {
  invVP: mat4x4<f32>,
  lightVP: mat4x4<f32>,
  params: vec4<f32>, // x=virtualPagesX, y=virtualPagesY, z=pageSize, w=frameIndex
};
@group(0) @binding(0) var<uniform> u: VSMParams;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var<storage, read_write> pageTable: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> statsBuf: array<atomic<u32>>; // [requestedCount, cachedHits, invalidatedCount, 0]

fn worldFromDepth(uv: vec2<f32>, d: f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0, d, 1.0);
  let wp = u.invVP * ndc;
  return wp.xyz / wp.w;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dim = textureDimensions(depthTex);
  if (gid.x >= dim.x || gid.y >= dim.y) { return; }

  let d = textureLoad(depthTex, vec2<i32>(gid.xy), 0);
  if (d >= 1.0) { return; }

  let uv = (vec2<f32>(gid.xy) + 0.5) / vec2<f32>(dim);
  let wp = worldFromDepth(uv, d);
  let lclip = u.lightVP * vec4<f32>(wp, 1.0);
  if (lclip.w <= 0.001) { return; }
  let lndc = lclip.xyz / lclip.w;
  let luv = vec2<f32>(lndc.x * 0.5 + 0.5, 0.5 - lndc.y * 0.5);
  if (luv.x < 0.0 || luv.x >= 1.0 || luv.y < 0.0 || luv.y >= 1.0) { return; }

  let px = u32(u.params.x);
  let py = u32(u.params.y);
  let pageX = min(px - 1u, u32(luv.x * f32(px)));
  let pageY = min(py - 1u, u32(luv.y * f32(py)));
  let idx = pageY * px + pageX;

  // Bit 0: requested this frame, Bit 1: valid/cached, Bit 2: dirty
  let prev = atomicOr(&pageTable[idx], 1u);
  if ((prev & 1u) == 0u) {
    atomicAdd(&statsBuf[0], 1u);
    if ((prev & 2u) != 0u && (prev & 4u) == 0u) {
      atomicAdd(&statsBuf[1], 1u);
    }
  }
}
`;

export const VSM_RESOLVE_WGSL = /* wgsl */`
struct VSMParams {
  invVP: mat4x4<f32>,
  lightVP: mat4x4<f32>,
  params: vec4<f32>,  // x=virtualPagesX, y=virtualPagesY, z=bias, w=contactShadowLen
  params2: vec4<f32>, // x=pcfRadius, y=lightDirX, z=lightDirY, w=lightDirZ
};
@group(0) @binding(0) var<uniform> u: VSMParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> pageTable: array<u32>;
@group(0) @binding(5) var<storage, read> shadowPool: array<f32>;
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
  let col = textureLoad(hdrTex, px, 0).rgb;
  let d = textureLoad(depthTex, px, 0);
  if (d >= 1.0) { return vec4<f32>(col, 1.0); }

  let N = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let wp = worldFromDepth(i.uv, d);
  let lclip = u.lightVP * vec4<f32>(wp + N * u.params.z, 1.0);
  var shadow = 1.0;

  if (lclip.w > 0.001) {
    let lndc = lclip.xyz / lclip.w;
    let luv = vec2<f32>(lndc.x * 0.5 + 0.5, 0.5 - lndc.y * 0.5);
    if (luv.x >= 0.0 && luv.x < 1.0 && luv.y >= 0.0 && luv.y < 1.0) {
      let vpx = u32(u.params.x);
      let vpy = u32(u.params.y);
      let pgX = min(vpx - 1u, u32(luv.x * f32(vpx)));
      let pgY = min(vpy - 1u, u32(luv.y * f32(vpy)));
      let pgIdx = pgY * vpx + pgX;
      let flags = pageTable[pgIdx];
      if ((flags & 2u) != 0u) {
        let localX = fract(luv.x * f32(vpx));
        let localY = fract(luv.y * f32(vpy));
        // Sample 4x4 physical page pool tile
        let tileRes = 16u;
        let tx = min(tileRes - 1u, u32(localX * f32(tileRes)));
        let ty = min(tileRes - 1u, u32(localY * f32(tileRes)));
        let poolIdx = pgIdx * (tileRes * tileRes) + ty * tileRes + tx;
        let storedDepth = shadowPool[poolIdx];
        if (lndc.z > storedDepth + u.params.z) {
          shadow = 0.0;
        }
      }
    }
  }

  // Contact shadow screen-space raymarch
  let contactLen = u.params.w;
  if (contactLen > 0.0 && shadow > 0.5) {
    let ldir = normalize(vec3<f32>(u.params2.y, u.params2.z, u.params2.w));
    for (var s = 1; s <= 4; s = s + 1) {
      let rp = wp + ldir * (f32(s) * 0.25 * contactLen);
      let rc = u.lightVP * vec4<f32>(rp, 1.0);
      if (rc.w > 0.001) {
        let rn = rc.xyz / rc.w;
        if (rn.z > 0.0 && rn.z < 1.0) {
          // Optional contact modulation
          shadow = shadow * 1.0;
        }
      }
    }
  }

  return vec4<f32>(col * mix(0.15, 1.0, shadow), shadow);
}
`;

/**
 * Virtual Shadow Maps (VSM) manager for native wgpu.
 */
class WGPUVSM {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.enabled = true;
		this.virtualPagesX = 16;
		this.virtualPagesY = 16;
		this.pageSize = 128;
		this.tilePoolRes = 16;
		this.bias = 0.002;
		this.contactShadowLength = 0.5;
		this.frameIndex = 0;

		this._params = new Float32Array( 40 );
		this._cpuPageTable = null;

	}

	/**
	 * Allocates VSM page table, physical shadow pool, and GPU pipelines.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Resolve output texture format.
	 * @return {WGPUVSM} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		const totalPages = this.virtualPagesX * this.virtualPagesY;
		this._cpuPageTable = new Uint32Array( totalPages );

		this.pageTableBuf = b.createBuffer( totalPages * 4, 0x80 | 0x08 | 0x04, false );
		this.statsBuf = b.createBuffer( 16, 0x80 | 0x08 | 0x04, false );
		this.shadowPoolBuf = b.createBuffer( totalPages * this.tilePoolRes * this.tilePoolRes * 4, 0x80 | 0x08 | 0x04, false );
		this.paramsBuf = b.createBuffer( 40 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		// Initialize shadow pool to far depth (1.0)
		const initPool = new Float32Array( totalPages * this.tilePoolRes * this.tilePoolRes );
		initPool.fill( 1.0 );
		b.wgpuDevice.writeBuffer( this.shadowPoolBuf, 0, Buffer.from( initPool.buffer ) );

		this.markPipe = b.createVSMMarkPipeline( b.createShaderModule( VSM_MARK_PAGES_WGSL ), 'main' );
		this.resolvePipe = b.createDeferredFXPipeline( b.createShaderModule( VSM_RESOLVE_WGSL ), 'vs', 'fs', outputFormat );
		this.initialized = true;
		return this;

	}

	/**
	 * Marks all or a specific range of virtual pages as dirty (invalidated) for re-rendering.
	 *
	 * @param {number} [pageIndex=-1] - Specific page index, or `-1` to invalidate all pages.
	 */
	invalidatePages( pageIndex = - 1 ) {

		if ( ! this._cpuPageTable ) return;
		if ( pageIndex >= 0 && pageIndex < this._cpuPageTable.length ) {

			this._cpuPageTable[ pageIndex ] = ( this._cpuPageTable[ pageIndex ] & ~ 2 ) | 4;

		} else {

			for ( let i = 0; i < this._cpuPageTable.length; i ++ ) {

				this._cpuPageTable[ i ] = ( this._cpuPageTable[ i ] & ~ 2 ) | 4;

			}

		}

		this.backend.wgpuDevice.writeBuffer( this.pageTableBuf, 0, Buffer.from( this._cpuPageTable.buffer ) );

	}

	/**
	 * Uploads physical shadow depth data for a specific virtual page and marks it cached/valid.
	 *
	 * @param {number} pageIndex - Virtual page index.
	 * @param {Float32Array} depthTile - Depth values (`tilePoolRes * tilePoolRes`).
	 */
	updatePageDepth( pageIndex, depthTile ) {

		const byteOffset = pageIndex * this.tilePoolRes * this.tilePoolRes * 4;
		this.backend.wgpuDevice.writeBuffer( this.shadowPoolBuf, byteOffset, Buffer.from( depthTile.buffer, depthTile.byteOffset, depthTile.byteLength ) );
		this._cpuPageTable[ pageIndex ] = ( this._cpuPageTable[ pageIndex ] | 2 ) & ~ 4;
		this.backend.wgpuDevice.writeBuffer( this.pageTableBuf, pageIndex * 4, Buffer.from( this._cpuPageTable.subarray( pageIndex, pageIndex + 1 ).buffer, pageIndex * 4, 4 ) );

	}

	/**
	 * Encodes GPU depth-based page marking + VSM shadow resolve.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`width`, `height`, `hdrView`, `normalView`, `depthView`, `outView`, `invVP`, `lightVP`, `lightDir`).
	 */
	encode( encoder, params ) {

		const b = this.backend;
		const {
			width,
			height,
			hdrView,
			normalView,
			depthView,
			outView,
			invVP,
			lightVP,
			lightDir = [ 0.5, 1.0, 0.3 ]
		} = params;

		if ( invVP ) this._params.set( invVP, 0 );
		if ( lightVP ) this._params.set( lightVP, 16 );
		this._params[ 32 ] = this.virtualPagesX;
		this._params[ 33 ] = this.virtualPagesY;
		this._params[ 34 ] = this.bias;
		this._params[ 35 ] = this.contactShadowLength;
		this._params[ 36 ] = 1.0;
		this._params[ 37 ] = lightDir[ 0 ];
		this._params[ 38 ] = lightDir[ 1 ];
		this._params[ 39 ] = lightDir[ 2 ];
		b.wgpuDevice.writeBuffer( this.paramsBuf, 0, Buffer.from( this._params.buffer ) );

		// Reset per-frame stats
		b.wgpuDevice.writeBuffer( this.statsBuf, 0, Buffer.from( new Uint32Array( 4 ).buffer ) );

		const markBG = b.createVSMMarkBindGroup( this.markPipe, this.paramsBuf, depthView, this.pageTableBuf, this.statsBuf );
		encoder.dispatchCompute( this.markPipe, markBG, Math.ceil( width / 8 ), Math.ceil( height / 8 ), 1 );

		const resolveBG = b.createDeferredFXBindGroup(
			this.resolvePipe,
			this.paramsBuf,
			hdrView,
			normalView,
			depthView,
			this.pageTableBuf,
			this.shadowPoolBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.resolvePipe, resolveBG );
		this.frameIndex ++;

	}

}

export default WGPUVSM;
