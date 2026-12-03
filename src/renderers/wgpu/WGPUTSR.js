/**
 * Temporal Super Resolution (TSR / AAM_TSR) for FourJS native wgpu:
 * - Halton (2,3) sub-pixel jitter sequence
 * - 5-tap Catmull-Rom bicubic history reconstruction
 * - Closest-depth 3x3 velocity dilation
 * - YCoCg 3x3 variance clipping + disocclusion rejection
 * - Reactive mask (transparents / particles / UI / fast-changing emissives)
 * - Motion-dependent temporal weighting + camera-cut reset
 * - RCAS contrast-adaptive sharpening pass
 * - Dynamic resolution scaling integration
 */

export const TSR_RESOLVE_WGSL = /* wgsl */`
struct TSRParams {
  invVP: mat4x4<f32>,
  prevVP: mat4x4<f32>,
  params: vec4<f32>,   // x=jitterX, y=jitterY, z=renderW, w=renderH
  params2: vec4<f32>,  // x=outW, y=outH, z=reactiveWeight, w=reset
  params3: vec4<f32>,  // x=disocclusionThresh, y=gamma, z=minAlpha, w=maxAlpha
};
@group(0) @binding(0) var<uniform> u: TSRParams;
@group(0) @binding(1) var curTex: texture_2d<f32>;
@group(0) @binding(2) var histTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var prevDepthTex: texture_depth_2d;
@group(0) @binding(5) var velTex: texture_2d<f32>;
@group(0) @binding(6) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

fn rgbToYCoCg(c: vec3<f32>) -> vec3<f32> {
  let y = dot(c, vec3<f32>(0.25, 0.5, 0.25));
  let co = dot(c, vec3<f32>(0.5, 0.0, -0.5));
  let cg = dot(c, vec3<f32>(-0.25, 0.5, -0.25));
  return vec3<f32>(y, co, cg);
}

fn yCoCgToRgb(c: vec3<f32>) -> vec3<f32> {
  let t = c.x - c.z;
  return max(vec3<f32>(t + c.y, c.x + c.z, t - c.y), vec3<f32>(0.0));
}

fn sampleCatmullRom(tex: texture_2d<f32>, uv: vec2<f32>, texSize: vec2<f32>) -> vec3<f32> {
  let pos = uv * texSize;
  let tc = floor(pos - 0.5) + 0.5;
  let f = pos - tc;
  let f2 = f * f;
  let f3 = f2 * f;

  let w0 = f2 - 0.5 * (f3 + f);
  let w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  let w3 = 0.5 * (f3 - f2);
  let w2 = 1.0 - w0 - w1 - w3;

  let w12 = w1 + w2;
  let off12 = w2 / max(w12, vec2<f32>(1e-4));

  let tc0 = (tc - 1.0) / texSize;
  let tc3 = (tc + 2.0) / texSize;
  let tc12 = (tc + off12) / texSize;

  let c0 = textureSampleLevel(tex, samp, vec2<f32>(tc12.x, tc0.y), 0.0).rgb * (w12.x * w0.y);
  let c1 = textureSampleLevel(tex, samp, vec2<f32>(tc0.x, tc12.y), 0.0).rgb * (w0.x * w12.y);
  let c2 = textureSampleLevel(tex, samp, vec2<f32>(tc12.x, tc12.y), 0.0).rgb * (w12.x * w12.y);
  let c3 = textureSampleLevel(tex, samp, vec2<f32>(tc3.x, tc12.y), 0.0).rgb * (w3.x * w12.y);
  let c4 = textureSampleLevel(tex, samp, vec2<f32>(tc12.x, tc3.y), 0.0).rgb * (w12.x * w3.y);

  let wSum = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max((c0 + c1 + c2 + c3 + c4) / max(wSum, 1e-4), vec3<f32>(0.0));
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let renderDim = vec2<i32>(i32(u.params.z), i32(u.params.w));
  let outSize = vec2<f32>(u.params2.x, u.params2.y);
  let reactiveWeight = u.params2.z;
  let resetFlag = u.params2.w;

  let jitterUv = vec2<f32>(u.params.x, u.params.y) / max(vec2<f32>(renderDim), vec2<f32>(1.0));
  let unjitterUv = clamp(i.uv - jitterUv, vec2<f32>(0.0), vec2<f32>(1.0));
  let curCol = textureSampleLevel(curTex, samp, unjitterUv, 0.0).rgb;

  if (resetFlag > 0.5) {
    return vec4<f32>(curCol, 1.0);
  }

  let rCoord = clamp(vec2<i32>(i.uv * vec2<f32>(renderDim)), vec2<i32>(0), renderDim - 1);

  // Closest-depth 3x3 velocity dilation + YCoCg neighborhood statistics
  var bestD = 1.0;
  var bestCoord = rCoord;
  var m1 = vec3<f32>(0.0);
  var m2 = vec3<f32>(0.0);

  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      let sc = clamp(rCoord + vec2<i32>(x, y), vec2<i32>(0), renderDim - 1);
      let d = textureLoad(depthTex, sc, 0);
      if (d < bestD) {
        bestD = d;
        bestCoord = sc;
      }
      let sRgb = textureLoad(curTex, sc, 0).rgb;
      let sY = rgbToYCoCg(sRgb);
      m1 = m1 + sY;
      m2 = m2 + sY * sY;
    }
  }

  let mean = m1 / 9.0;
  let variance = max(m2 / 9.0 - mean * mean, vec3<f32>(0.0));
  let stddev = sqrt(variance);
  let gamma = u.params3.y;
  let boxMin = mean - gamma * stddev;
  let boxMax = mean + gamma * stddev;

  let velSample = textureLoad(velTex, bestCoord, 0);
  let vel = velSample.xy;
  let reactive = clamp(velSample.z * reactiveWeight, 0.0, 1.0);
  let prevUv = i.uv - vel;

  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    return vec4<f32>(curCol, 1.0);
  }

  // Disocclusion check against previous frame depth
  let prevCoord = clamp(vec2<i32>(prevUv * vec2<f32>(renderDim)), vec2<i32>(0), renderDim - 1);
  let prevD = textureLoad(prevDepthTex, prevCoord, 0);
  let disocclusion = abs(bestD - prevD) > u.params3.x;
  if (disocclusion) {
    return vec4<f32>(curCol, 1.0);
  }

  let histRgb = sampleCatmullRom(histTex, prevUv, outSize);
  let histY = clamp(rgbToYCoCg(histRgb), boxMin, boxMax);
  let clampedHist = yCoCgToRgb(histY);

  let speed = length(vel * outSize);
  let minA = u.params3.z;
  let maxA = u.params3.w;
  let motionAlpha = clamp(minA + speed * 0.04, minA, maxA);
  let alpha = clamp(mix(motionAlpha, 1.0, reactive), minA, 1.0);

  return vec4<f32>(mix(clampedHist, curCol, alpha), 1.0);
}
`;

export const TSR_SHARPEN_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var aux: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> exposureBuf: array<f32, 4>;
@group(0) @binding(5) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(hdr));
  let c = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let sharpness = clamp(u.params.x, 0.0, 1.0);

  let e = textureLoad(hdr, c, 0).rgb;
  if (sharpness <= 0.0) {
    return vec4<f32>(e, 1.0);
  }
  let n = textureLoad(hdr, clamp(c + vec2<i32>(0, -1), vec2<i32>(0), dim - 1), 0).rgb;
  let s = textureLoad(hdr, clamp(c + vec2<i32>(0, 1), vec2<i32>(0), dim - 1), 0).rgb;
  let w = textureLoad(hdr, clamp(c + vec2<i32>(-1, 0), vec2<i32>(0), dim - 1), 0).rgb;
  let r = textureLoad(hdr, clamp(c + vec2<i32>(1, 0), vec2<i32>(0), dim - 1), 0).rgb;

  let mn = min(min(n, s), min(w, r));
  let mx = max(max(n, s), max(w, r));
  let amp = clamp(min(mn, 2.0 - mx) / max(mx, vec3<f32>(1e-4)), vec3<f32>(0.0), vec3<f32>(1.0));
  let peak = -1.0 / mix(8.0, 5.0, sharpness);
  let wgt = sqrt(amp) * peak;
  let outc = clamp((e + (n + s + w + r) * wgt) / max(1.0 + 4.0 * wgt, vec3<f32>(1e-4)), vec3<f32>(0.0), vec3<f32>(64.0));
  return vec4<f32>(outc, 1.0);
}
`;

function halton( index, base ) {

	let f = 1.0;
	let r = 0.0;
	let i = index;
	while ( i > 0 ) {

		f = f / base;
		r = r + f * ( i % base );
		i = Math.floor( i / base );

	}

	return r;

}

/**
 * Native wgpu Temporal Super Resolution (AAM_TSR) pipeline.
 */
class WGPUTSR {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.outWidth = 0;
		this.outHeight = 0;
		this.renderWidth = 0;
		this.renderHeight = 0;
		this.renderScale = 0.75;
		this.frameIndex = 0;
		this.sharpness = 0.5;
		this.reactiveWeight = 1.0;
		this.disocclusionThresh = 0.02;
		this.varianceGamma = 1.25;
		this.minAlpha = 0.08;
		this.maxAlpha = 0.35;

		this._paramsData = new Float32Array( 44 );
		this._sharpenData = new Float32Array( 8 );
		this._jitter = [ 0, 0 ];

	}

	/**
	 * Initializes TSR history buffers, previous depth, and pipelines.
	 *
	 * @param {number} outWidth - Output display width in pixels.
	 * @param {number} outHeight - Output display height in pixels.
	 * @param {number} [renderScale=0.75] - Internal render resolution scale in `[0.5, 1.0]`.
	 * @param {string} [format='rgba16float'] - Intermediate HDR/history texture format.
	 * @return {WGPUTSR} This instance.
	 */
	init( outWidth, outHeight, renderScale = 0.75, format = 'rgba16float' ) {

		const b = this.backend;
		this.outWidth = outWidth;
		this.outHeight = outHeight;
		this.renderScale = Math.min( 1.0, Math.max( 0.5, renderScale ) );
		this.renderWidth = Math.max( 1, Math.round( outWidth * this.renderScale ) );
		this.renderHeight = Math.max( 1, Math.round( outHeight * this.renderScale ) );
		this.format = format;

		const TEX_RT = 0x10 | 0x04 | 0x01;
		const TEX_COPY = 0x04 | 0x02 | 0x01;
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		this.historyReadTex = b.createTexture( outWidth, outHeight, format, TEX_COPY );
		this.historyReadView = this.historyReadTex.createView();
		this.historyWriteTex = b.createTexture( outWidth, outHeight, format, TEX_RT );
		this.historyWriteView = this.historyWriteTex.createView();
		this.prevDepthTex = b.createTexture( this.renderWidth, this.renderHeight, 'depth24plus', 0x10 | 0x04 | 0x02 );
		this.prevDepthView = this.prevDepthTex.createView();

		this.dummyExposureBuf = b.createBuffer( 16, 0x80 | 0x08, false );
		this.dummyAuxTex = b.createTexture( 1, 1, 'rgba16float', 0x04 );
		this.dummyAuxView = this.dummyAuxTex.createView();
		this.dummyDepthTex = b.createTexture( 1, 1, 'depth24plus', 0x10 | 0x04 );
		this.dummyDepthView = this.dummyDepthTex.createView();

		this.tsrParamsBuf = b.createBuffer( 44 * 4, 0x40 | 0x08, false );
		this.sharpenParamsBuf = b.createBuffer( 32, 0x40 | 0x08, false );

		this.resolvePipe = b.createTSRPipeline( b.createShaderModule( TSR_RESOLVE_WGSL ), 'vs', 'fs', format );
		this.sharpenPipe = b.createPostProcessPipeline( b.createShaderModule( TSR_SHARPEN_WGSL ), 'vs', 'fs', format );
		this.initialized = true;
		return this;

	}

	/**
	 * Resizes output or internal render resolution (e.g. when DynamicResolutionController changes scale).
	 *
	 * @param {number} outWidth - Output width.
	 * @param {number} outHeight - Output height.
	 * @param {number} [renderScale=this.renderScale] - New internal render scale.
	 * @return {WGPUTSR} This instance.
	 */
	resize( outWidth, outHeight, renderScale = this.renderScale ) {

		const nextScale = Math.min( 1.0, Math.max( 0.5, renderScale ) );
		const nextRW = Math.max( 1, Math.round( outWidth * nextScale ) );
		const nextRH = Math.max( 1, Math.round( outHeight * nextScale ) );

		if ( outWidth === this.outWidth && outHeight === this.outHeight && nextRW === this.renderWidth && nextRH === this.renderHeight ) {

			return this;

		}

		if ( outWidth !== this.outWidth || outHeight !== this.outHeight ) {

			return this.init( outWidth, outHeight, nextScale, this.format );

		}

		// Only internal render scale changed: preserve output history, reallocate prevDepthTex.
		this.renderScale = nextScale;
		this.renderWidth = nextRW;
		this.renderHeight = nextRH;
		this.prevDepthTex = this.backend.createTexture( nextRW, nextRH, 'depth24plus', 0x10 | 0x04 | 0x02 );
		this.prevDepthView = this.prevDepthTex.createView();
		return this;

	}

	/**
	 * Returns sub-pixel Halton (2, 3) jitter in pixels `[-0.5, 0.5]` for the current frame.
	 *
	 * @param {number} [frameIndex=this.frameIndex] - Frame index.
	 * @return {Array<number>} `[jitterX, jitterY]` in pixels.
	 */
	getJitter( frameIndex = this.frameIndex ) {

		const idx = ( frameIndex % 16 ) + 1;
		this._jitter[ 0 ] = halton( idx, 2 ) - 0.5;
		this._jitter[ 1 ] = halton( idx, 3 ) - 0.5;
		return this._jitter;

	}

	/**
	 * Encodes TSR temporal resolve + RCAS sharpen + history/depth updates into `encoder`.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Frame inputs (`currentView`, `depthTex`, `depthView`, `velocityView`, `outView`, `invVP`, `prevVP`, `reset`, `sharpness`).
	 */
	encode( encoder, params ) {

		const b = this.backend;
		const {
			currentView,
			depthTex,
			depthView,
			velocityView,
			outView,
			invVP = null,
			prevVP = null,
			reset = false,
			sharpness = this.sharpness
		} = params;

		const jitter = this.getJitter( this.frameIndex );
		if ( invVP ) this._paramsData.set( invVP, 0 );
		if ( prevVP ) this._paramsData.set( prevVP, 16 );
		this._paramsData[ 32 ] = jitter[ 0 ];
		this._paramsData[ 33 ] = jitter[ 1 ];
		this._paramsData[ 34 ] = this.renderWidth;
		this._paramsData[ 35 ] = this.renderHeight;
		this._paramsData[ 36 ] = this.outWidth;
		this._paramsData[ 37 ] = this.outHeight;
		this._paramsData[ 38 ] = this.reactiveWeight;
		this._paramsData[ 39 ] = ( reset || this.frameIndex === 0 ) ? 1.0 : 0.0;
		this._paramsData[ 40 ] = this.disocclusionThresh;
		this._paramsData[ 41 ] = this.varianceGamma;
		this._paramsData[ 42 ] = this.minAlpha;
		this._paramsData[ 43 ] = this.maxAlpha;
		b.wgpuDevice.writeBuffer( this.tsrParamsBuf, 0, Buffer.from( this._paramsData.buffer ) );

		const tsrBG = b.createTSRBindGroup(
			this.resolvePipe,
			this.tsrParamsBuf,
			currentView,
			this.historyReadView,
			depthView,
			this.prevDepthView,
			velocityView,
			this.sampler
		);
		encoder.renderFullscreen( this.historyWriteView, this.resolvePipe, tsrBG );
		encoder.copyTextureToTexture( this.historyWriteTex, this.historyReadTex );
		if ( depthTex ) encoder.copyTextureToTexture( depthTex, this.prevDepthTex );

		this._sharpenData[ 0 ] = sharpness;
		b.wgpuDevice.writeBuffer( this.sharpenParamsBuf, 0, Buffer.from( this._sharpenData.buffer ) );
		const sharpenBG = b.createPostProcessBindGroup(
			this.sharpenPipe,
			this.sharpenParamsBuf,
			this.historyWriteView,
			this.dummyAuxView,
			this.dummyDepthView,
			this.dummyExposureBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.sharpenPipe, sharpenBG );

		this.frameIndex ++;

	}

}

export { halton };
export default WGPUTSR;
