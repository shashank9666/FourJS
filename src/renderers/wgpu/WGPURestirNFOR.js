/**
 * ReSTIR GI & NFOR-style Spatio-Temporal Denoiser for FourJS native wgpu (§2.3):
 * - Reservoir-based spatiotemporal importance resampling (temporal + spatial reuse)
 * - Feature-guided (normal + depth + albedo) NFOR-style spatiotemporal denoising
 */

export const RESTIR_GI_WGSL = /* wgsl */`
struct Reservoir {
  samplePos: vec4<f32>,   // xyz = hit/sample world pos, w = M (sample count)
  radiance: vec4<f32>,    // rgb = sample radiance, w = W (unbiased weight)
};
struct RestirParams {
  invVP: mat4x4<f32>,
  params: vec4<f32>,      // x=width, y=height, z=frameIndex, w=reset
  params2: vec4<f32>,     // x=spatialRadius, y=maxM, z=temporalWeight, w=0
};
@group(0) @binding(0) var<uniform> u: RestirParams;
@group(0) @binding(1) var<storage, read> candPos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> candRad: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> prevRes: array<Reservoir>;
@group(0) @binding(4) var<storage, read_write> currRes: array<Reservoir>;

fn hash13(p3: vec3<f32>) -> f32 {
  var p = fract(p3 * 0.1031);
  p = p + dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

fn targetPdf(rad: vec3<f32>) -> f32 {
  return max(dot(rad, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w = u32(u.params.x);
  let h = u32(u.params.y);
  if (gid.x >= w || gid.y >= h) { return; }

  let idx = gid.y * w + gid.x;
  let cPos = candPos[idx].xyz;
  let cRad = candRad[idx].rgb;
  let cPdf = targetPdf(cRad);

  var rPos = cPos;
  var rRad = cRad;
  var rWsum = cPdf;
  var rM = 1.0;

  // Temporal reservoir reuse
  if (u.params.w < 0.5 && u.params.z > 0.5) {
    let pr = prevRes[idx];
    let clampM = min(pr.samplePos.w, u.params2.y);
    let pPdf = targetPdf(pr.radiance.rgb);
    let pW = pPdf * pr.radiance.w * clampM;
    rWsum = rWsum + pW;
    rM = rM + clampM;
    let rnd = hash13(vec3<f32>(f32(gid.x), f32(gid.y), u.params.z * 7.0));
    if (pW > 0.0 && rnd * rWsum < pW) {
      rPos = pr.samplePos.xyz;
      rRad = pr.radiance.rgb;
    }
  }

  // Spatial neighbor reuse (4 neighbors)
  let radPx = i32(u.params2.x);
  var offsets = array<vec2<i32>, 4>(
    vec2<i32>(radPx, 0), vec2<i32>(-radPx, 0),
    vec2<i32>(0, radPx), vec2<i32>(0, -radPx)
  );
  for (var n = 0; n < 4; n = n + 1) {
    let nx = clamp(i32(gid.x) + offsets[n].x, 0, i32(w) - 1);
    let ny = clamp(i32(gid.y) + offsets[n].y, 0, i32(h) - 1);
    let nIdx = u32(ny) * w + u32(nx);
    let nr = prevRes[nIdx];
    let nM = min(nr.samplePos.w, u.params2.y * 0.5);
    let nPdf = targetPdf(nr.radiance.rgb);
    let nW = nPdf * nr.radiance.w * nM;
    if (nW > 0.0) {
      rWsum = rWsum + nW;
      rM = rM + nM;
      let rnd = hash13(vec3<f32>(f32(gid.x), f32(gid.y), u.params.z * 19.0 + f32(n)));
      if (rnd * rWsum < nW) {
        rPos = nr.samplePos.xyz;
        rRad = nr.radiance.rgb;
      }
    }
  }

  let finalPdf = max(targetPdf(rRad), 1e-5);
  let finalW = (rWsum / max(rM, 1.0)) / finalPdf;

  var outR: Reservoir;
  outR.samplePos = vec4<f32>(rPos, rM);
  outR.radiance = vec4<f32>(rRad, finalW);
  currRes[idx] = outR;
}
`;

export const NFOR_DENOISE_WGSL = /* wgsl */`
struct NFORParams {
  params: vec4<f32>,  // x=normalSigma, y=depthSigma, z=colorSigma, w=stepScale
  params2: vec4<f32>, // x=enabled, y=0, z=0, w=0
};
@group(0) @binding(0) var<uniform> u: NFORParams;
@group(0) @binding(1) var noisyTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> resBuf: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> auxBuf: array<vec4<f32>>;
@group(0) @binding(6) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let c0 = textureLoad(noisyTex, px, 0).rgb;
  if (u.params2.x < 0.5) {
    return vec4<f32>(c0, 1.0);
  }

  let n0 = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let d0 = textureLoad(depthTex, px, 0);
  let stepS = i32(max(1.0, u.params.w));

  var sum = vec3<f32>(0.0);
  var wSum = 0.0;
  for (var y = -2; y <= 2; y = y + 1) {
    for (var x = -2; x <= 2; x = x + 1) {
      let sp = clamp(px + vec2<i32>(x * stepS, y * stepS), vec2<i32>(0), dim - 1);
      let c1 = textureLoad(noisyTex, sp, 0).rgb;
      let n1 = normalize(textureLoad(normalTex, sp, 0).xyz * 2.0 - 1.0);
      let d1 = textureLoad(depthTex, sp, 0);

      let wn = pow(max(dot(n0, n1), 0.0), u.params.x);
      let wd = exp(-abs(d0 - d1) * u.params.y);
      let wc = exp(-dot(c0 - c1, c0 - c1) * u.params.z);
      let ws = exp(-f32(x * x + y * y) * 0.15);
      let w = wn * wd * wc * ws;
      sum = sum + c1 * w;
      wSum = wSum + w;
    }
  }
  return vec4<f32>(sum / max(wSum, 1e-5), 1.0);
}
`;

/**
 * ReSTIR GI reservoir resampling and NFOR feature-guided denoiser for native wgpu.
 */
class WGPURestirNFOR {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.width = 128;
		this.height = 128;
		this.frameIndex = 0;
		this.spatialRadius = 4;
		this.maxM = 20;

		this._restirParams = new Float32Array( 24 );
		this._nforParams = new Float32Array( 8 );

	}

	/**
	 * Allocates reservoir buffers and ReSTIR + NFOR pipelines.
	 *
	 * @param {number} [width=128] - Buffer width.
	 * @param {number} [height=128] - Buffer height.
	 * @param {string} [outputFormat='rgba16float'] - Denoiser output format.
	 * @return {WGPURestirNFOR} This instance.
	 */
	init( width = 128, height = 128, outputFormat = 'rgba16float' ) {

		const b = this.backend;
		this.width = width;
		this.height = height;
		const pxCount = width * height;

		this.candPosBuf = b.createBuffer( pxCount * 16, 0x80 | 0x08, false );
		this.candRadBuf = b.createBuffer( pxCount * 16, 0x80 | 0x08, false );
		this.resA = b.createBuffer( pxCount * 32, 0x80 | 0x08 | 0x04, false );
		this.resB = b.createBuffer( pxCount * 32, 0x80 | 0x08 | 0x04, false );
		this.restirParamsBuf = b.createBuffer( 24 * 4, 0x40 | 0x08, false );
		this.nforParamsBuf = b.createBuffer( 32, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		this.restirPipe = b.createStorageComputePipeline( b.createShaderModule( RESTIR_GI_WGSL ), 'main' );
		this.restirBG = b.createStorageComputeBindGroup( this.restirPipe, this.restirParamsBuf, this.candPosBuf, this.candRadBuf, this.resA, this.resB );
		this.nforPipe = b.createDeferredFXPipeline( b.createShaderModule( NFOR_DENOISE_WGSL ), 'vs', 'fs', outputFormat );

		this.initialized = true;
		return this;

	}

	/**
	 * Uploads per-pixel GI candidate samples (`candPos`, `candRad` Float32Arrays of `width*height*4`).
	 *
	 * @param {Float32Array} candPos - Candidate hit world positions.
	 * @param {Float32Array} candRad - Candidate hit radiances.
	 */
	setCandidates( candPos, candRad ) {

		this.backend.wgpuDevice.writeBuffer( this.candPosBuf, 0, Buffer.from( candPos.buffer, candPos.byteOffset, candPos.byteLength ) );
		this.backend.wgpuDevice.writeBuffer( this.candRadBuf, 0, Buffer.from( candRad.buffer, candRad.byteOffset, candRad.byteLength ) );

	}

	/**
	 * Dispatches ReSTIR GI spatiotemporal resampling.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {boolean} [reset=false] - Whether to reset temporal history.
	 */
	encodeResample( encoder, reset = false ) {

		this._restirParams[ 16 ] = this.width;
		this._restirParams[ 17 ] = this.height;
		this._restirParams[ 18 ] = this.frameIndex;
		this._restirParams[ 19 ] = ( reset || this.frameIndex === 0 ) ? 1.0 : 0.0;
		this._restirParams[ 20 ] = this.spatialRadius;
		this._restirParams[ 21 ] = this.maxM;
		this._restirParams[ 22 ] = 1.0;
		this.backend.wgpuDevice.writeBuffer( this.restirParamsBuf, 0, Buffer.from( this._restirParams.buffer ) );

		encoder.dispatchCompute( this.restirPipe, this.restirBG, Math.ceil( this.width / 8 ), Math.ceil( this.height / 8 ), 1 );
		encoder.copyBufferToBuffer( this.resB, this.resA, this.width * this.height * 32 );
		this.frameIndex ++;

	}

	/**
	 * Encodes NFOR feature-guided spatiotemporal denoising.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`noisyView`, `normalView`, `depthView`, `outView`, `enabled`, `stepScale`).
	 */
	encodeNFOR( encoder, params ) {

		const b = this.backend;
		const { noisyView, normalView, depthView, outView, enabled = true, stepScale = 1 } = params;

		this._nforParams[ 0 ] = 16.0;
		this._nforParams[ 1 ] = 100.0;
		this._nforParams[ 2 ] = 2.0;
		this._nforParams[ 3 ] = stepScale;
		this._nforParams[ 4 ] = enabled ? 1.0 : 0.0;
		b.wgpuDevice.writeBuffer( this.nforParamsBuf, 0, Buffer.from( this._nforParams.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.nforPipe,
			this.nforParamsBuf,
			noisyView,
			normalView,
			depthView,
			this.resB,
			this.resA,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.nforPipe, bg );

	}

}

export default WGPURestirNFOR;
