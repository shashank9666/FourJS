/**
 * Strata / Substrate layered materials, SubsurfaceProfile, SSSS, and UE5 shading models
 * for FourJS native wgpu:
 * - Shading models: DefaultLit (0), Subsurface/PreintegratedSkin (1), ClearCoat (2),
 *   Hair/Marschner (3), Cloth (4), Eye (5), TwoSidedFoliage (6), ThinTranslucent (7),
 *   SingleLayerWater (8)
 * - Layered slab blending with closure budget clamping
 * - Per-channel RGB SubsurfaceProfile & Screen-Space Subsurface Scattering (SSSS)
 */

export const SHADING_MODELS = {
	DefaultLit: 0,
	Subsurface: 1,
	PreintegratedSkin: 1,
	ClearCoat: 2,
	Hair: 3,
	Cloth: 4,
	Eye: 5,
	TwoSidedFoliage: 6,
	ThinTranslucent: 7,
	SingleLayerWater: 8
};

export const SUBSTRATE_SHADING_WGSL = /* wgsl */`
struct Slab {
  baseColorRough: vec4<f32>, // rgb = albedo, a = roughness
  f0Metallic: vec4<f32>,     // rgb = F0, a = metallic
  coatSheen: vec4<f32>,      // x = clearcoat, y = coatRough, z = sheen, w = coverage
  extra: vec4<f32>,          // x = shadingModel, y = sssProfileId, z = anisotropy, w = thinOpacity
};
struct SSSProfile {
  radiusRGB: vec4<f32>,      // rgb = per-channel scatter radius, w = strength
  scatterColor: vec4<f32>,   // rgb = scatter tint, w = wrapFactor
};
struct SubParams {
  invVP: mat4x4<f32>,
  lightDir: vec4<f32>,       // xyz = dir to light, w = intensity
  lightColor: vec4<f32>,     // rgb = color, w = maxClosures
  params: vec4<f32>,         // x = slabCount, y = time, z = waterDepth, w = shadingOverride
};
@group(0) @binding(0) var<uniform> u: SubParams;
@group(0) @binding(1) var albedoTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> slabs: array<Slab>;
@group(0) @binding(5) var<storage, read> sssProfiles: array<SSSProfile>;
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

fn d_ggx(ndoth: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = ndoth * ndoth * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-5);
}

fn f_schlick(vdotH: f32, f0: vec3<f32>) -> vec3<f32> {
  return f0 + (1.0 - f0) * pow(clamp(1.0 - vdotH, 0.0, 1.0), 5.0);
}

fn evalSlab(slab: Slab, N: vec3<f32>, V: vec3<f32>, L: vec3<f32>, texAlbedo: vec3<f32>) -> vec3<f32> {
  let model = i32(select(slab.extra.x, u.params.w, u.params.w >= 0.0) + 0.5);
  let base = slab.baseColorRough.rgb * texAlbedo;
  let rough = clamp(slab.baseColorRough.a, 0.04, 1.0);
  let metallic = clamp(slab.f0Metallic.a, 0.0, 1.0);
  let f0 = mix(slab.f0Metallic.rgb, base, metallic);
  let H = normalize(V + L);
  let ndotl = max(dot(N, L), 0.0);
  let ndotv = max(dot(N, V), 1e-4);
  let ndoth = max(dot(N, H), 0.0);
  let vdoth = max(dot(V, H), 0.0);

  let spec = d_ggx(ndoth, rough * rough) * f_schlick(vdoth, f0) / max(4.0 * ndotv * max(ndotl, 0.05), 0.01);
  let diff = base * (1.0 - metallic) / 3.14159265;
  var col = (diff + spec) * ndotl;

  if (model == 1) {
    // Subsurface / Preintegrated Skin (per-channel RGB wrap + scatter)
    let profIdx = u32(max(0.0, slab.extra.y));
    let prof = sssProfiles[profIdx];
    let wrap = prof.scatterColor.w;
    let wrapDiff = clamp((dot(N, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
    let sss = prof.scatterColor.rgb * prof.radiusRGB.rgb * prof.radiusRGB.w * pow(wrapDiff, 1.4);
    col = base * (ndotl * 0.65) + sss + spec * ndotl;
  } else if (model == 2) {
    // ClearCoat
    let coatStr = slab.coatSheen.x;
    let coatR = clamp(slab.coatSheen.y, 0.04, 1.0);
    let coatSpec = d_ggx(ndoth, coatR * coatR) * f_schlick(vdoth, vec3<f32>(0.04)) * coatStr;
    col = col * (1.0 - 0.25 * coatStr) + coatSpec * ndotl;
  } else if (model == 3) {
    // Hair (Marschner-inspired R + TT + TRT anisotropic lobe)
    let T = normalize(cross(N, vec3<f32>(0.0, 1.0, 0.0)) + vec3<f32>(1e-4, 0.0, 0.0));
    let tdoth = dot(T, H);
    let sinTH = sqrt(max(1.0 - tdoth * tdoth, 0.0));
    let lobeR = pow(sinTH, mix(64.0, 8.0, rough));
    let backLit = pow(max(dot(-V, L), 0.0), 3.0) * 0.5;
    col = base * (0.35 + 0.65 * ndotl + backLit) + vec3<f32>(lobeR * 0.45);
  } else if (model == 4) {
    // Cloth (Charlie sheen + velvet rim)
    let sheen = slab.coatSheen.z;
    let rim = pow(1.0 - ndotv, 3.0) * sheen;
    col = diff * ndotl + base * rim * 0.8 + spec * ndotl * 0.2;
  } else if (model == 5) {
    // Eye (cornea specular + iris parallax)
    let corneaSpec = d_ggx(ndoth, 0.02) * f_schlick(vdoth, vec3<f32>(0.028));
    let irisShift = V.xy * 0.04;
    let irisRing = smoothstep(0.45, 0.15, length(irisShift));
    col = base * (0.4 + 0.6 * ndotl) * (0.8 + 0.4 * irisRing) + corneaSpec * ndotl;
  } else if (model == 6) {
    // TwoSidedFoliage (backlit subsurface transmission)
    let back = pow(max(dot(V, -L), 0.0), 2.5) * 0.75;
    col = (diff + spec) * ndotl + base * back;
  } else if (model == 7) {
    // ThinTranslucent (colored Beer-Lambert transmission)
    let trans = exp(- (vec3<f32>(1.0) - base) * (1.0 - slab.extra.w) * 2.0);
    let back = pow(max(dot(V, -L), 0.0), 2.0) * trans;
    col = spec * ndotl + back * 0.8 + diff * ndotl * 0.35;
  } else if (model == 8) {
    // SingleLayerWater (absorption + scattering + Fresnel)
    let waterDepth = max(u.params.z, 0.1);
    let absorption = exp(-vec3<f32>(0.45, 0.15, 0.08) * waterDepth);
    let scatter = vec3<f32>(0.02, 0.18, 0.22) * (1.0 - exp(-waterDepth * 0.6));
    let fresnel = f_schlick(ndotv, vec3<f32>(0.02));
    col = base * absorption + scatter + spec * ndotl + fresnel * 0.35;
  }

  return col * u.lightColor.rgb * u.lightDir.w;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let d = textureLoad(depthTex, px, 0);
  if (d >= 1.0) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }

  let N = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let texAlb = textureLoad(albedoTex, px, 0).rgb;
  let V = normalize(worldFromDepth(i.uv, 0.0) - worldFromDepth(i.uv, 0.5));
  let L = normalize(u.lightDir.xyz);

  let maxClosures = u32(max(1.0, u.lightColor.w));
  let count = min(u32(max(1.0, u.params.x)), maxClosures);
  var outCol = vec3<f32>(0.0);
  var remWeight = 1.0;

  for (var s = 0u; s < count; s = s + 1u) {
    let slab = slabs[s];
    let cov = clamp(slab.coatSheen.w, 0.0, 1.0) * remWeight;
    outCol = outCol + evalSlab(slab, N, V, L, texAlb) * cov;
    remWeight = remWeight * (1.0 - clamp(slab.coatSheen.w, 0.0, 1.0));
  }

  return vec4<f32>(outCol, 1.0);
}
`;

export const SUBSTRATE_SSSS_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> }; // params = [radiusR, radiusG, radiusB, strength], params2 = [dirX, dirY, enabled, 0]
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
  let center = textureSampleLevel(hdr, samp, i.uv, 0.0).rgb;
  if (u.params2.z < 0.5) {
    return vec4<f32>(center, 1.0);
  }
  let dim = vec2<f32>(textureDimensions(hdr));
  let dir = vec2<f32>(u.params2.x, u.params2.y) / max(dim, vec2<f32>(1.0));
  let radii = max(u.params.xyz, vec3<f32>(0.01));

  var acc = vec3<f32>(0.0);
  var wSum = vec3<f32>(0.0);
  for (var s = -4; s <= 4; s = s + 1) {
    let f = f32(s);
    // Per-channel RGB offset scaling for separate R/G/B scattering radii
    let offR = clamp(i.uv + dir * f * radii.r, vec2<f32>(0.0), vec2<f32>(1.0));
    let offG = clamp(i.uv + dir * f * radii.g, vec2<f32>(0.0), vec2<f32>(1.0));
    let offB = clamp(i.uv + dir * f * radii.b, vec2<f32>(0.0), vec2<f32>(1.0));
    let w = exp(- (f * f) * 0.2);
    acc.r = acc.r + textureSampleLevel(hdr, samp, offR, 0.0).r * w;
    acc.g = acc.g + textureSampleLevel(hdr, samp, offG, 0.0).g * w;
    acc.b = acc.b + textureSampleLevel(hdr, samp, offB, 0.0).b * w;
    wSum = wSum + vec3<f32>(w);
  }
  let blurred = acc / max(wSum, vec3<f32>(1e-4));
  return vec4<f32>(mix(center, blurred, clamp(u.params.w, 0.0, 1.0)), 1.0);
}
`;

/**
 * Represents a SubsurfaceProfile with per-channel RGB scattering radii.
 */
export class SubsurfaceProfile {

	/**
	 * @param {Object} [params={}] - Profile parameters.
	 */
	constructor( params = {} ) {

		this.radiusRGB = params.radiusRGB || [ 1.0, 0.45, 0.25 ];
		this.scatterColor = params.scatterColor || [ 1.0, 0.35, 0.2 ];
		this.strength = params.strength !== undefined ? params.strength : 0.85;
		this.wrapFactor = params.wrapFactor !== undefined ? params.wrapFactor : 0.5;

	}

}

/**
 * Represents a single Substrate physical slab.
 */
export class SubstrateSlab {

	/**
	 * @param {Object} [params={}] - Slab parameters.
	 */
	constructor( params = {} ) {

		this.baseColor = params.baseColor || [ 0.8, 0.8, 0.8 ];
		this.roughness = params.roughness !== undefined ? params.roughness : 0.5;
		this.f0 = params.f0 || [ 0.04, 0.04, 0.04 ];
		this.metallic = params.metallic !== undefined ? params.metallic : 0.0;
		this.clearcoat = params.clearcoat !== undefined ? params.clearcoat : 0.0;
		this.clearcoatRoughness = params.clearcoatRoughness !== undefined ? params.clearcoatRoughness : 0.1;
		this.sheen = params.sheen !== undefined ? params.sheen : 0.0;
		this.coverage = params.coverage !== undefined ? params.coverage : 1.0;
		this.shadingModel = params.shadingModel !== undefined ? params.shadingModel : SHADING_MODELS.DefaultLit;
		this.sssProfileId = params.sssProfileId !== undefined ? params.sssProfileId : 0;
		this.anisotropy = params.anisotropy !== undefined ? params.anisotropy : 0.0;
		this.thinOpacity = params.thinOpacity !== undefined ? params.thinOpacity : 0.5;

	}

}

/**
 * Substrate layered material & SSSS evaluator for native wgpu.
 */
class WGPUSubstrate {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.maxClosuresPerPixel = 4;
		this.slabs = [ new SubstrateSlab() ];
		this.sssProfiles = [ new SubsurfaceProfile() ];

		this._params = new Float32Array( 28 );
		this._ssssParams = new Float32Array( 8 );

	}

	/**
	 * Allocates Substrate slab/profile storage buffers and shading + SSSS pipelines.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Output texture format.
	 * @return {WGPUSubstrate} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		this.slabBuf = b.createBuffer( 16 * 64, 0x80 | 0x08, false );
		this.profileBuf = b.createBuffer( 16 * 32, 0x80 | 0x08, false );
		this.paramsBuf = b.createBuffer( 28 * 4, 0x40 | 0x08, false );
		this.ssssParamsBuf = b.createBuffer( 32, 0x40 | 0x08, false );
		this.dummyExpBuf = b.createBuffer( 16, 0x80 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		this.shadePipe = b.createDeferredFXPipeline( b.createShaderModule( SUBSTRATE_SHADING_WGSL ), 'vs', 'fs', outputFormat );
		this.ssssPipe = b.createPostProcessPipeline( b.createShaderModule( SUBSTRATE_SSSS_WGSL ), 'vs', 'fs', outputFormat );
		this.uploadSlabsAndProfiles();
		this.initialized = true;
		return this;

	}

	/**
	 * Uploads `this.slabs` and `this.sssProfiles` to GPU storage buffers.
	 */
	uploadSlabsAndProfiles() {

		const slabCount = Math.min( this.slabs.length, 16 );
		const sArr = new Float32Array( Math.max( 1, slabCount ) * 16 );
		for ( let i = 0; i < slabCount; i ++ ) {

			const s = this.slabs[ i ];
			const o = i * 16;
			sArr[ o ] = s.baseColor[ 0 ];
			sArr[ o + 1 ] = s.baseColor[ 1 ];
			sArr[ o + 2 ] = s.baseColor[ 2 ];
			sArr[ o + 3 ] = s.roughness;
			sArr[ o + 4 ] = s.f0[ 0 ];
			sArr[ o + 5 ] = s.f0[ 1 ];
			sArr[ o + 6 ] = s.f0[ 2 ];
			sArr[ o + 7 ] = s.metallic;
			sArr[ o + 8 ] = s.clearcoat;
			sArr[ o + 9 ] = s.clearcoatRoughness;
			sArr[ o + 10 ] = s.sheen;
			sArr[ o + 11 ] = s.coverage;
			sArr[ o + 12 ] = s.shadingModel;
			sArr[ o + 13 ] = s.sssProfileId;
			sArr[ o + 14 ] = s.anisotropy;
			sArr[ o + 15 ] = s.thinOpacity;

		}

		this.backend.wgpuDevice.writeBuffer( this.slabBuf, 0, Buffer.from( sArr.buffer ) );

		const profCount = Math.min( this.sssProfiles.length, 16 );
		const pArr = new Float32Array( Math.max( 1, profCount ) * 8 );
		for ( let i = 0; i < profCount; i ++ ) {

			const p = this.sssProfiles[ i ];
			const o = i * 8;
			pArr[ o ] = p.radiusRGB[ 0 ];
			pArr[ o + 1 ] = p.radiusRGB[ 1 ];
			pArr[ o + 2 ] = p.radiusRGB[ 2 ];
			pArr[ o + 3 ] = p.strength;
			pArr[ o + 4 ] = p.scatterColor[ 0 ];
			pArr[ o + 5 ] = p.scatterColor[ 1 ];
			pArr[ o + 6 ] = p.scatterColor[ 2 ];
			pArr[ o + 7 ] = p.wrapFactor;

		}

		this.backend.wgpuDevice.writeBuffer( this.profileBuf, 0, Buffer.from( pArr.buffer ) );

	}

	/**
	 * Encodes Substrate layered shading evaluation.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`albedoView`, `normalView`, `depthView`, `outView`, `invVP`, `lightDir`, `lightColor`, `lightIntensity`, `waterDepth`, `shadingOverride`).
	 */
	encodeShade( encoder, params ) {

		const b = this.backend;
		const {
			albedoView,
			normalView,
			depthView,
			outView,
			invVP,
			lightDir = [ 0.5, 1.0, 0.3 ],
			lightColor = [ 1.0, 0.98, 0.95 ],
			lightIntensity = 2.0,
			waterDepth = 1.0,
			shadingOverride = - 1
		} = params;

		if ( invVP ) this._params.set( invVP, 0 );
		this._params[ 16 ] = lightDir[ 0 ];
		this._params[ 17 ] = lightDir[ 1 ];
		this._params[ 18 ] = lightDir[ 2 ];
		this._params[ 19 ] = lightIntensity;
		this._params[ 20 ] = lightColor[ 0 ];
		this._params[ 21 ] = lightColor[ 1 ];
		this._params[ 22 ] = lightColor[ 2 ];
		this._params[ 23 ] = this.maxClosuresPerPixel;
		this._params[ 24 ] = this.slabs.length;
		this._params[ 25 ] = 0.0;
		this._params[ 26 ] = waterDepth;
		this._params[ 27 ] = shadingOverride;
		b.wgpuDevice.writeBuffer( this.paramsBuf, 0, Buffer.from( this._params.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.shadePipe,
			this.paramsBuf,
			albedoView,
			normalView,
			depthView,
			this.slabBuf,
			this.profileBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.shadePipe, bg );

	}

	/**
	 * Encodes a Screen-Space Subsurface Scattering (SSSS) blur pass using a SubsurfaceProfile.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`srcView`, `albedoView`, `depthView`, `outView`, `profileIndex`, `dir`, `enabled`).
	 */
	encodeSSSS( encoder, params ) {

		const b = this.backend;
		const { srcView, albedoView, depthView, outView, profileIndex = 0, dir = [ 1, 0 ], enabled = true } = params;
		const prof = this.sssProfiles[ profileIndex ] || this.sssProfiles[ 0 ];

		this._ssssParams[ 0 ] = prof.radiusRGB[ 0 ];
		this._ssssParams[ 1 ] = prof.radiusRGB[ 1 ];
		this._ssssParams[ 2 ] = prof.radiusRGB[ 2 ];
		this._ssssParams[ 3 ] = prof.strength;
		this._ssssParams[ 4 ] = dir[ 0 ];
		this._ssssParams[ 5 ] = dir[ 1 ];
		this._ssssParams[ 6 ] = enabled ? 1.0 : 0.0;
		this._ssssParams[ 7 ] = 0.0;
		b.wgpuDevice.writeBuffer( this.ssssParamsBuf, 0, Buffer.from( this._ssssParams.buffer ) );

		const bg = b.createPostProcessBindGroup(
			this.ssssPipe,
			this.ssssParamsBuf,
			srcView,
			albedoView,
			depthView,
			this.dummyExpBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.ssssPipe, bg );

	}

}

export default WGPUSubstrate;
