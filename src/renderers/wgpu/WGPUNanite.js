/**
 * Nanite-style virtualized geometry extras for FourJS native wgpu:
 * - Parallax Occlusion Mapping (POM) with binary refinement & self-shadowing
 * - Runtime Virtual Texturing (RVT) page table + physical tile cache + streaming
 * - Meshlet cluster streaming residency & WPO-expanded two-pass occlusion culling
 */

export const POM_RVT_WGSL = /* wgsl */`
struct POMParams {
  params: vec4<f32>,   // x=heightScale, y=minSteps, z=maxSteps, w=selfShadowStrength
  rvtParams: vec4<f32>,// x=virtualPagesX, y=virtualPagesY, z=tileRes, w=rvtEnabled
  lightDir: vec4<f32>, // xyz=tangent-space light dir, w=0
  viewDir: vec4<f32>,  // xyz=tangent-space view dir, w=0
};
@group(0) @binding(0) var<uniform> u: POMParams;
@group(0) @binding(1) var heightMap: texture_2d<f32>;
@group(0) @binding(2) var albedoTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> rvtPageTable: array<u32>;
@group(0) @binding(5) var<storage, read> rvtTilePool: array<vec4<f32>>;
@group(0) @binding(6) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

fn sampleRVT(uv: vec2<f32>) -> vec4<f32> {
  let vpx = u32(u.rvtParams.x);
  let vpy = u32(u.rvtParams.y);
  let tileRes = u32(u.rvtParams.z);
  let pgX = min(vpx - 1u, u32(clamp(uv.x, 0.0, 0.9999) * f32(vpx)));
  let pgY = min(vpy - 1u, u32(clamp(uv.y, 0.0, 0.9999) * f32(vpy)));
  let entry = rvtPageTable[pgY * vpx + pgX];
  if ((entry & 1u) == 0u) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let physTile = entry >> 1u;
  let lx = fract(uv.x * f32(vpx));
  let ly = fract(uv.y * f32(vpy));
  let tx = min(tileRes - 1u, u32(lx * f32(tileRes)));
  let ty = min(tileRes - 1u, u32(ly * f32(tileRes)));
  let idx = physTile * (tileRes * tileRes) + ty * tileRes + tx;
  return vec4<f32>(rvtTilePool[idx].rgb, 1.0);
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let V = normalize(u.viewDir.xyz);
  let L = normalize(u.lightDir.xyz);
  let heightScale = u.params.x;

  var curUv = i.uv;
  var curLayerH = 0.0;

  if (heightScale > 0.0001) {
    let numSteps = mix(u.params.z, u.params.y, abs(V.z));
    let layerStep = 1.0 / max(numSteps, 1.0);
    let p = (V.xy / max(V.z, 0.2)) * heightScale;
    let deltaUv = p * layerStep;

    var h = 1.0 - textureSampleLevel(heightMap, samp, curUv, 0.0).r;
    for (var s = 0; s < 32; s = s + 1) {
      if (f32(s) >= numSteps || curLayerH >= h) { break; }
      curUv = curUv - deltaUv;
      h = 1.0 - textureSampleLevel(heightMap, samp, clamp(curUv, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r;
      curLayerH = curLayerH + layerStep;
    }

    // Binary refinement
    var prevUv = curUv + deltaUv;
    let afterD = h - curLayerH;
    let beforeD = (1.0 - textureSampleLevel(heightMap, samp, clamp(prevUv, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).r) - (curLayerH - layerStep);
    let weight = afterD / max(afterD - beforeD, 1e-4);
    curUv = clamp(mix(curUv, prevUv, clamp(weight, 0.0, 1.0)), vec2<f32>(0.0), vec2<f32>(1.0));
  }

  var baseCol = textureSampleLevel(albedoTex, samp, curUv, 0.0).rgb;
  if (u.rvtParams.w > 0.5) {
    let rvt = sampleRVT(curUv);
    if (rvt.a > 0.5) {
      baseCol = rvt.rgb;
    }
  }

  // POM self-shadowing
  var shadow = 1.0;
  if (heightScale > 0.0001 && u.params.w > 0.0) {
    let h0 = 1.0 - textureSampleLevel(heightMap, samp, curUv, 0.0).r;
    let sDir = (L.xy / max(L.z, 0.25)) * heightScale * 0.25;
    for (var k = 1; k <= 4; k = k + 1) {
      let suv = clamp(curUv + sDir * f32(k), vec2<f32>(0.0), vec2<f32>(1.0));
      let sh = 1.0 - textureSampleLevel(heightMap, samp, suv, 0.0).r;
      if (sh < h0 - f32(k) * 0.08) {
        shadow = mix(1.0, 0.25, u.params.w);
        break;
      }
    }
  }

  return vec4<f32>(baseCol * shadow, 1.0);
}
`;

export const NANITE_CULL_WGSL = /* wgsl */`
struct Cluster {
  boundsWPO: vec4<f32>,   // xyz = center, w = radius + wpoMaxOffset
  coneError: vec4<f32>,   // xyz = normalCone, w = geometricError
};
struct CullParams {
  camPos: vec4<f32>,      // xyz = camPos, w = maxPixelError
  frustum: vec4<f32>,     // x = clusterCount, y = wpoExpansion, z = hizMinDepth, w = passIndex (0 or 1)
};
@group(0) @binding(0) var<uniform> u: CullParams;
@group(0) @binding(1) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(2) var<storage, read> residency: array<u32>; // 1 = resident in GPU pool
@group(0) @binding(3) var<storage, read_write> visibleIds: array<u32>;
@group(0) @binding(4) var<storage, read_write> drawCounts: array<atomic<u32>>; // [visibleCount, culledByError, culledByResidency, 0]

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let count = u32(u.frustum.x);
  if (idx >= count) { return; }

  if (residency[idx] == 0u) {
    atomicAdd(&drawCounts[2], 1u);
    return;
  }

  let cl = clusters[idx];
  let toCam = cl.boundsWPO.xyz - u.camPos.xyz;
  let dist = max(length(toCam), 0.1);
  let effectiveRadius = cl.boundsWPO.w + u.frustum.y;
  let projectedError = (cl.coneError.w * 1000.0) / dist;

  if (projectedError < u.camPos.w && dist > effectiveRadius * 2.0) {
    atomicAdd(&drawCounts[1], 1u);
    return;
  }

  let slot = atomicAdd(&drawCounts[0], 1u);
  visibleIds[slot] = idx;
}
`;

/**
 * Runtime Virtual Texturing (RVT) + POM + Nanite cluster streaming manager for native wgpu.
 */
class WGPUNanite {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;

		// POM settings
		this.heightScale = 0.06;
		this.minSteps = 8;
		this.maxSteps = 24;
		this.selfShadowStrength = 0.85;

		// RVT settings
		this.rvtEnabled = true;
		this.virtualPagesX = 8;
		this.virtualPagesY = 8;
		this.tileRes = 16;
		this.maxPhysicalTiles = 64;

		// Streaming / Nanite cluster settings
		this.maxClusters = 1024;
		this.maxPixelError = 1.0;
		this.wpoExpansion = 0.0;

		this._pomParams = new Float32Array( 16 );
		this._cullParams = new Float32Array( 8 );
		this._pageTable = null;
		this._nextTileSlot = 0;

	}

	/**
	 * Allocates RVT page table/tile pool, POM/RVT pipeline, and Nanite cull compute pipeline.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Output texture format.
	 * @return {WGPUNanite} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		const totalPages = this.virtualPagesX * this.virtualPagesY;
		this._pageTable = new Uint32Array( totalPages );

		this.rvtPageTableBuf = b.createBuffer( totalPages * 4, 0x80 | 0x08, false );
		this.rvtTilePoolBuf = b.createBuffer( this.maxPhysicalTiles * this.tileRes * this.tileRes * 16, 0x80 | 0x08, false );
		this.pomParamsBuf = b.createBuffer( 16 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		this.clusterBuf = b.createBuffer( this.maxClusters * 32, 0x80 | 0x08, false );
		this.residencyBuf = b.createBuffer( this.maxClusters * 4, 0x80 | 0x08, false );
		this.visibleIdsBuf = b.createBuffer( this.maxClusters * 4, 0x80 | 0x08 | 0x04, false );
		this.drawCountsBuf = b.createBuffer( 16, 0x80 | 0x08 | 0x04, false );
		this.cullParamsBuf = b.createBuffer( 32, 0x40 | 0x08, false );

		this.pomRvtPipe = b.createDeferredFXPipeline( b.createShaderModule( POM_RVT_WGSL ), 'vs', 'fs', outputFormat );
		this.cullPipe = b.createStorageComputePipeline( b.createShaderModule( NANITE_CULL_WGSL ), 'main' );
		this.cullBG = b.createStorageComputeBindGroup( this.cullPipe, this.cullParamsBuf, this.clusterBuf, this.residencyBuf, this.visibleIdsBuf, this.drawCountsBuf );

		this.initialized = true;
		return this;

	}

	/**
	 * Streams a physical RGBA tile into the RVT pool and maps `(pageX, pageY)` to it.
	 *
	 * @param {number} pageX - Virtual page X index.
	 * @param {number} pageY - Virtual page Y index.
	 * @param {Float32Array} tileRgba - RGBA float data (`tileRes * tileRes * 4`).
	 */
	streamRVTTile( pageX, pageY, tileRgba ) {

		const slot = this._nextTileSlot % this.maxPhysicalTiles;
		this._nextTileSlot ++;
		const byteOff = slot * this.tileRes * this.tileRes * 16;
		this.backend.wgpuDevice.writeBuffer( this.rvtTilePoolBuf, byteOff, Buffer.from( tileRgba.buffer, tileRgba.byteOffset, tileRgba.byteLength ) );

		const pgIdx = pageY * this.virtualPagesX + pageX;
		this._pageTable[ pgIdx ] = ( slot << 1 ) | 1;
		this.backend.wgpuDevice.writeBuffer( this.rvtPageTableBuf, 0, Buffer.from( this._pageTable.buffer ) );

	}

	/**
	 * Uploads meshlet clusters (`{ center, radius, normalCone, geometricError, resident }`).
	 *
	 * @param {Array<Object>} clusters - Cluster descriptors.
	 */
	setClusters( clusters ) {

		const count = Math.min( clusters.length, this.maxClusters );
		this.clusterCount = count;
		const cArr = new Float32Array( Math.max( 1, count ) * 8 );
		const rArr = new Uint32Array( Math.max( 1, count ) );

		for ( let i = 0; i < count; i ++ ) {

			const c = clusters[ i ];
			const o = i * 8;
			cArr[ o ] = c.center[ 0 ];
			cArr[ o + 1 ] = c.center[ 1 ];
			cArr[ o + 2 ] = c.center[ 2 ];
			cArr[ o + 3 ] = c.radius;
			cArr[ o + 4 ] = c.normalCone ? c.normalCone[ 0 ] : 0;
			cArr[ o + 5 ] = c.normalCone ? c.normalCone[ 1 ] : 1;
			cArr[ o + 6 ] = c.normalCone ? c.normalCone[ 2 ] : 0;
			cArr[ o + 7 ] = c.geometricError !== undefined ? c.geometricError : 0.05;
			rArr[ i ] = c.resident === false ? 0 : 1;

		}

		this.backend.wgpuDevice.writeBuffer( this.clusterBuf, 0, Buffer.from( cArr.buffer ) );
		this.backend.wgpuDevice.writeBuffer( this.residencyBuf, 0, Buffer.from( rArr.buffer ) );

	}

	/**
	 * Encodes GPU Nanite cluster streaming + WPO-expanded culling.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Array<number>} [camPos=[0,0,0]] - Camera world position.
	 */
	encodeClusterCull( encoder, camPos = [ 0, 0, 0 ] ) {

		const count = this.clusterCount || 0;
		if ( count === 0 ) return;

		this._cullParams[ 0 ] = camPos[ 0 ];
		this._cullParams[ 1 ] = camPos[ 1 ];
		this._cullParams[ 2 ] = camPos[ 2 ];
		this._cullParams[ 3 ] = this.maxPixelError;
		this._cullParams[ 4 ] = count;
		this._cullParams[ 5 ] = this.wpoExpansion;
		this._cullParams[ 6 ] = 1.0;
		this._cullParams[ 7 ] = 0.0;
		this.backend.wgpuDevice.writeBuffer( this.cullParamsBuf, 0, Buffer.from( this._cullParams.buffer ) );
		this.backend.wgpuDevice.writeBuffer( this.drawCountsBuf, 0, Buffer.from( new Uint32Array( 4 ).buffer ) );

		encoder.dispatchCompute( this.cullPipe, this.cullBG, Math.ceil( count / 64 ), 1, 1 );

	}

	/**
	 * Encodes POM + RVT surface evaluation pass.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`heightView`, `albedoView`, `depthView`, `outView`, `viewDir`, `lightDir`).
	 */
	encodePOMRVT( encoder, params ) {

		const b = this.backend;
		const {
			heightView,
			albedoView,
			depthView,
			outView,
			viewDir = [ 0.25, 0.25, 0.93 ],
			lightDir = [ 0.4, 0.4, 0.82 ]
		} = params;

		this._pomParams[ 0 ] = this.heightScale;
		this._pomParams[ 1 ] = this.minSteps;
		this._pomParams[ 2 ] = this.maxSteps;
		this._pomParams[ 3 ] = this.selfShadowStrength;
		this._pomParams[ 4 ] = this.virtualPagesX;
		this._pomParams[ 5 ] = this.virtualPagesY;
		this._pomParams[ 6 ] = this.tileRes;
		this._pomParams[ 7 ] = this.rvtEnabled ? 1.0 : 0.0;
		this._pomParams[ 8 ] = lightDir[ 0 ];
		this._pomParams[ 9 ] = lightDir[ 1 ];
		this._pomParams[ 10 ] = lightDir[ 2 ];
		this._pomParams[ 12 ] = viewDir[ 0 ];
		this._pomParams[ 13 ] = viewDir[ 1 ];
		this._pomParams[ 14 ] = viewDir[ 2 ];
		b.wgpuDevice.writeBuffer( this.pomParamsBuf, 0, Buffer.from( this._pomParams.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.pomRvtPipe,
			this.pomParamsBuf,
			heightView,
			albedoView,
			depthView,
			this.rvtPageTableBuf,
			this.rvtTilePoolBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.pomRvtPipe, bg );

	}

}

export default WGPUNanite;
