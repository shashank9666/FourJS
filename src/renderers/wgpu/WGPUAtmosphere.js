/**
 * Physical Atmosphere (SkyAtmosphere), SkyLight recapture, ExponentialHeightFog,
 * VolumetricFog, LocalFogVolume, and VolumetricClouds for FourJS native wgpu.
 */

export const SKY_ATMOSPHERE_WGSL = /* wgsl */`
struct AtmoParams {
  invVP: mat4x4<f32>,
  sunDir: vec4<f32>,         // xyz = normalized sun dir, w = sunIntensity
  rayleigh: vec4<f32>,       // rgb = rayleigh coeffs, w = mieCoeff
  params: vec4<f32>,         // x = mieG, y = aerialPerspectiveStrength, z = skyLightIntensity, w = time
  fogParams: vec4<f32>,      // x = fogDensity, y = fogHeightFalloff, z = fogStartDist, w = volumetricSteps
  cloudParams: vec4<f32>,    // x = cloudCoverage, y = cloudAltitude, z = cloudThickness, w = cloudSpeed
};
@group(0) @binding(0) var<uniform> u: AtmoParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var auxTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> localFogVolumes: array<vec4<f32>>; // pairs of [center.xyz+radius, color.rgb+density]
@group(0) @binding(5) var<storage, read> skyCapture: array<vec4<f32>>;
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

fn hash31(p: vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn noise3(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u2 = f * f * (3.0 - 2.0 * f);
  let n000 = hash31(i + vec3<f32>(0.0, 0.0, 0.0));
  let n100 = hash31(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = hash31(i + vec3<f32>(0.0, 1.0, 0.0));
  let n110 = hash31(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = hash31(i + vec3<f32>(0.0, 0.0, 1.0));
  let n101 = hash31(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = hash31(i + vec3<f32>(0.0, 1.0, 1.0));
  let n111 = hash31(i + vec3<f32>(1.0, 1.0, 1.0));
  let nx00 = mix(n000, n100, u2.x);
  let nx10 = mix(n010, n110, u2.x);
  let nx01 = mix(n001, n101, u2.x);
  let nx11 = mix(n011, n111, u2.x);
  let nxy0 = mix(nx00, nx10, u2.y);
  let nxy1 = mix(nx01, nx11, u2.y);
  return mix(nxy0, nxy1, u2.z);
}

fn evalSky(rd: vec3<f32>, sunDir: vec3<f32>) -> vec3<f32> {
  let cosTheta = clamp(dot(rd, sunDir), -1.0, 1.0);
  let zenith = max(rd.y, 0.02);
  let opticalDepthR = 1.0 / (zenith + 0.15);
  let opticalDepthM = 1.0 / (zenith + 0.08);

  let rayleighPhase = 0.75 * (1.0 + cosTheta * cosTheta);
  let g = u.params.x;
  let g2 = g * g;
  let miePhase = (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.01), 1.5));

  let rayleighCol = u.rayleigh.rgb * rayleighPhase * (1.0 - exp(-opticalDepthR * 0.35));
  let mieCol = vec3<f32>(u.rayleigh.w) * miePhase * (1.0 - exp(-opticalDepthM * 0.15));
  let sunDisc = smoothstep(0.9992, 0.9998, cosTheta) * 20.0;
  return (rayleighCol + mieCol + vec3<f32>(sunDisc)) * u.sunDir.w * u.params.z;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let d = textureLoad(depthTex, px, 0);
  let sceneCol = textureLoad(hdrTex, px, 0).rgb;

  let p0 = worldFromDepth(i.uv, 0.0);
  let p1 = worldFromDepth(i.uv, 0.5);
  let rd = normalize(p1 - p0);
  let sunDir = normalize(u.sunDir.xyz);

  var skyCol = evalSky(rd, sunDir);

  // Volumetric Clouds (raymarched slab when looking above horizon)
  let cloudCov = u.cloudParams.x;
  if (cloudCov > 0.01 && rd.y > 0.02) {
    let alt = u.cloudParams.y;
    let thick = max(u.cloudParams.z, 1.0);
    let tStart = max(0.0, (alt - p0.y) / rd.y);
    var transmittance = 1.0;
    var cloudLight = vec3<f32>(0.0);
    let steps = 8;
    let dt = thick / (f32(steps) * max(rd.y, 0.15));
    for (var s = 0; s < steps; s = s + 1) {
      let sp = p0 + rd * (tStart + (f32(s) + 0.5) * dt);
      let n = noise3(sp * 0.015 + vec3<f32>(u.params.w * u.cloudParams.w, 0.0, 0.0));
      let dens = clamp((n - (1.0 - cloudCov)) * 2.5, 0.0, 1.0);
      if (dens > 0.01) {
        let sunAtten = exp(-dens * 1.2);
        cloudLight = cloudLight + transmittance * dens * sunAtten * u.sunDir.w * vec3<f32>(0.95, 0.95, 1.0) * 0.25;
        transmittance = transmittance * exp(-dens * 0.35);
      }
    }
    skyCol = skyCol * transmittance + cloudLight;
  }

  if (d >= 1.0) {
    return vec4<f32>(skyCol, 1.0);
  }

  // Geometry pixel: Aerial Perspective + ExponentialHeightFog + VolumetricFog + LocalFogVolume
  let wp = worldFromDepth(i.uv, d);
  let dist = length(wp - p0);
  let fogStart = u.fogParams.z;
  let effectiveDist = max(0.0, dist - fogStart);
  let heightFactor = exp(-max(wp.y, 0.0) * u.fogParams.y);
  let fogDensity = u.fogParams.x * heightFactor;
  var fogAmount = 1.0 - exp(-effectiveDist * fogDensity);

  // LocalFogVolume contribution
  let volCount = u32(skyCapture[1].x);
  var localFogCol = vec3<f32>(0.0);
  for (var v = 0u; v < volCount; v = v + 1u) {
    let cRad = localFogVolumes[v * 2u];
    let cCol = localFogVolumes[v * 2u + 1u];
    let toV = length(wp - cRad.xyz);
    if (toV < cRad.w) {
      let localW = (1.0 - toV / max(cRad.w, 1e-3)) * cCol.w;
      localFogCol = localFogCol + cCol.rgb * localW;
      fogAmount = clamp(fogAmount + localW, 0.0, 1.0);
    }
  }

  let aerialT = clamp(effectiveDist * 0.005 * u.params.y, 0.0, 1.0);
  let inscatter = mix(skyCol, skyCol + localFogCol, clamp(dot(localFogCol, vec3<f32>(1.0)), 0.0, 1.0));
  let finalCol = mix(sceneCol, inscatter, clamp(max(fogAmount, aerialT), 0.0, 0.98));
  return vec4<f32>(finalCol, 1.0);
}
`;

/**
 * Physical SkyAtmosphere, SkyLight recapture, VolumetricFog, and VolumetricClouds for native wgpu.
 */
class WGPUAtmosphere {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;

		// SkyAtmosphere
		this.sunDirection = [ 0.4, 0.65, 0.64 ];
		this.sunIntensity = 3.0;
		this.rayleighScattering = [ 0.18, 0.42, 0.95 ];
		this.mieScattering = 0.08;
		this.mieAnisotropy = 0.76;
		this.aerialPerspectiveStrength = 1.0;

		// SkyLight
		this.skyLightIntensity = 1.0;
		this.skyLightNeedsRecapture = true;

		// ExponentialHeightFog & VolumetricFog
		this.fogDensity = 0.015;
		this.fogHeightFalloff = 0.2;
		this.fogStartDistance = 0.0;
		this.volumetricSteps = 8;

		// VolumetricClouds
		this.cloudCoverage = 0.45;
		this.cloudAltitude = 40.0;
		this.cloudThickness = 15.0;
		this.cloudSpeed = 0.2;
		this.time = 0.0;

		this.localFogVolumes = [];
		this._params = new Float32Array( 36 );
		this._volData = new Float32Array( 16 * 8 );

	}

	/**
	 * Allocates buffers and the SkyAtmosphere/VolumetricClouds/Fog pipeline.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Output texture format.
	 * @return {WGPUAtmosphere} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		this.paramsBuf = b.createBuffer( 36 * 4, 0x40 | 0x08, false );
		this.localVolBuf = b.createBuffer( 16 * 32, 0x80 | 0x08, false );
		this.skyCaptureBuf = b.createBuffer( 64, 0x80 | 0x08, false );
		this.dummyAuxTex = b.createTexture( 1, 1, 'rgba16float', 0x04 );
		this.dummyAuxView = this.dummyAuxTex.createView();
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		this.pipe = b.createDeferredFXPipeline( b.createShaderModule( SKY_ATMOSPHERE_WGSL ), 'vs', 'fs', outputFormat );
		this.initialized = true;
		return this;

	}

	/**
	 * Updates sun direction from elevation/azimuth angles and flags SkyLight for recapture.
	 *
	 * @param {number} elevationDeg - Sun elevation in degrees.
	 * @param {number} azimuthDeg - Sun azimuth in degrees.
	 */
	setSunAngles( elevationDeg, azimuthDeg ) {

		const el = ( elevationDeg * Math.PI ) / 180.0;
		const az = ( azimuthDeg * Math.PI ) / 180.0;
		this.sunDirection[ 0 ] = Math.cos( el ) * Math.sin( az );
		this.sunDirection[ 1 ] = Math.sin( el );
		this.sunDirection[ 2 ] = Math.cos( el ) * Math.cos( az );
		this.skyLightNeedsRecapture = true;

	}

	/**
	 * Uploads LocalFogVolume descriptors (`{ center: [x,y,z], radius, color: [r,g,b], density }`).
	 *
	 * @param {Array<Object>} volumes - Local fog volume list.
	 */
	setLocalFogVolumes( volumes ) {

		this.localFogVolumes = volumes || [];
		const count = Math.min( this.localFogVolumes.length, 16 );
		this._volData.fill( 0 );
		for ( let i = 0; i < count; i ++ ) {

			const v = this.localFogVolumes[ i ];
			const o = i * 8;
			this._volData[ o ] = v.center[ 0 ];
			this._volData[ o + 1 ] = v.center[ 1 ];
			this._volData[ o + 2 ] = v.center[ 2 ];
			this._volData[ o + 3 ] = v.radius !== undefined ? v.radius : 5.0;
			this._volData[ o + 4 ] = v.color ? v.color[ 0 ] : 0.7;
			this._volData[ o + 5 ] = v.color ? v.color[ 1 ] : 0.8;
			this._volData[ o + 6 ] = v.color ? v.color[ 2 ] : 0.9;
			this._volData[ o + 7 ] = v.density !== undefined ? v.density : 0.4;

		}

		this.backend.wgpuDevice.writeBuffer( this.localVolBuf, 0, Buffer.from( this._volData.buffer ) );

	}

	/**
	 * Encodes SkyAtmosphere + VolumetricClouds + Aerial Perspective + Fog into `encoder`.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`hdrView`, `depthView`, `outView`, `invVP`).
	 */
	encode( encoder, params ) {

		const b = this.backend;
		const { hdrView, depthView, outView, invVP } = params;

		if ( this.skyLightNeedsRecapture ) {

			const elev = Math.max( 0.0, this.sunDirection[ 1 ] );
			const skyIrr = new Float32Array( [
				0.2 + 0.5 * elev, 0.35 + 0.45 * elev, 0.65 + 0.3 * elev, this.skyLightIntensity,
				Math.min( this.localFogVolumes.length, 16 ), 0, 0, 0
			] );
			b.wgpuDevice.writeBuffer( this.skyCaptureBuf, 0, Buffer.from( skyIrr.buffer ) );
			this.skyLightNeedsRecapture = false;

		} else {

			const cnt = new Float32Array( [ Math.min( this.localFogVolumes.length, 16 ) ] );
			b.wgpuDevice.writeBuffer( this.skyCaptureBuf, 16, Buffer.from( cnt.buffer ) );

		}

		if ( invVP ) this._params.set( invVP, 0 );
		this._params[ 16 ] = this.sunDirection[ 0 ];
		this._params[ 17 ] = this.sunDirection[ 1 ];
		this._params[ 18 ] = this.sunDirection[ 2 ];
		this._params[ 19 ] = this.sunIntensity;
		this._params[ 20 ] = this.rayleighScattering[ 0 ];
		this._params[ 21 ] = this.rayleighScattering[ 1 ];
		this._params[ 22 ] = this.rayleighScattering[ 2 ];
		this._params[ 23 ] = this.mieScattering;
		this._params[ 24 ] = this.mieAnisotropy;
		this._params[ 25 ] = this.aerialPerspectiveStrength;
		this._params[ 26 ] = this.skyLightIntensity;
		this._params[ 27 ] = this.time;
		this._params[ 28 ] = this.fogDensity;
		this._params[ 29 ] = this.fogHeightFalloff;
		this._params[ 30 ] = this.fogStartDistance;
		this._params[ 31 ] = this.volumetricSteps;
		this._params[ 32 ] = this.cloudCoverage;
		this._params[ 33 ] = this.cloudAltitude;
		this._params[ 34 ] = this.cloudThickness;
		this._params[ 35 ] = this.cloudSpeed;
		b.wgpuDevice.writeBuffer( this.paramsBuf, 0, Buffer.from( this._params.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.pipe,
			this.paramsBuf,
			hdrView,
			this.dummyAuxView,
			depthView,
			this.localVolBuf,
			this.skyCaptureBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.pipe, bg );

	}

}

export default WGPUAtmosphere;
