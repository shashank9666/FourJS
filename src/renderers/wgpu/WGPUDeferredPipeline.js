import WGPURenderGraph from './WGPURenderGraph.js';
import WGPUSSGIPass, { SSGI_WGSL, SSGI_TEMPORAL_WGSL } from './WGSSGI.js';
import { BLOOM_THRESHOLD_WGSL, BLOOM_BLUR_WGSL, COMPOSITE_WGSL, TAA_VELOCITY_WGSL, AUTO_EXPOSURE_HISTOGRAM_WGSL, AUTO_EXPOSURE_ADAPT_WGSL, LOCAL_EXPOSURE_LUMA_WGSL, LOCAL_EXPOSURE_APPLY_WGSL, PHYSICAL_DOF_WGSL, RENDER_OUTPUT_WGSL, WGPUPostPipeline, physicalExposure } from './WGPUPost.js';
import WGPUPhysicalCamera from './WGPUPhysicalCamera.js';
import PostProcessVolumeManager from './WGPUPostProcessVolume.js';
import WGPUTSR, { TSR_RESOLVE_WGSL, TSR_SHARPEN_WGSL } from './WGPUTSR.js';
import DynamicResolutionController from './DynamicResolution.js';
import WGPULumen, { LUMEN_INJECT_WGSL, LUMEN_PROPAGATE_WGSL, LUMEN_GATHER_WGSL } from './WGPULumen.js';
import WGPUVSM, { VSM_MARK_PAGES_WGSL, VSM_RESOLVE_WGSL } from './WGPUVSM.js';
import WGPUMegaLights, { MEGALIGHTS_RESOLVE_WGSL } from './WGPUMegaLights.js';
import WGPURayTracing, { RT_DEFERRED_WGSL, PATHTRACER_COMPUTE_WGSL } from './WGPURayTracing.js';
import WGPUSubstrate, { SUBSTRATE_SHADING_WGSL, SUBSTRATE_SSSS_WGSL } from './WGPUSubstrate.js';
import WGPUAtmosphere, { SKY_ATMOSPHERE_WGSL } from './WGPUAtmosphere.js';
import WGPUNanite, { POM_RVT_WGSL, NANITE_CULL_WGSL } from './WGPUNanite.js';
import WGPUReferenceMode from './WGPUReferenceMode.js';
import WGPURestirNFOR, { RESTIR_GI_WGSL, NFOR_DENOISE_WGSL } from './WGPURestirNFOR.js';
import WGPUSDF, { SDF_BUILD_WGSL, SDF_TRACE_WGSL } from './WGPUSDF.js';
import WGPUDecals, { DEFERRED_DECAL_WGSL } from './WGPUDecals.js';
import WGPUExtras, { REFLECTION_CAPTURE_WGSL } from './WGPUExtras.js';
import WGPUIBL, { BRDF_LUT_WGSL, EQUIRECT_TO_CUBE_WGSL, IRRADIANCE_CONV_WGSL, PREFILTER_WGSL } from './WGPUIBL.js';
import WGPUShadows, { computeCSMSplits, PCSS_WGSL, POINT_SHADOW_WGSL } from './WGPUShadows.js';
import { normalizePBRMaterial, validateAlbedo, PBR_EXTENSIONS, CLEARCOAT_WGSL, TRANSMISSION_WGSL } from './WGPUMaterials.js';
import { HIZ_WGSL } from './WGPUHiZ.js';
import { SSGI_DENOISE_WGSL } from './WGPUDenoise.js';

/**
 * FourJS native deferred pipeline - GBuffer, Hi-Z, SSAO, lighting, SSR, SSGI, TAA, bloom, post.
 * Uses WGPUBackend native primitives (Rust wgpu). Designed for Node/native runtime.
 */
class WGPUDeferredPipeline {

	constructor( backend ) {

		this.backend = backend;
		this.graph = new WGPURenderGraph( backend );
		this.ibl = new WGPUIBL( backend );
		this.shadows = new WGPUShadows( backend );
		this.ssgi = new WGPUSSGIPass( backend );
		this.physicalCamera = new WGPUPhysicalCamera();
		this.postProcessVolumes = new PostProcessVolumeManager();
		this.postPipeline = new WGPUPostPipeline( backend );
		this.tsr = new WGPUTSR( backend );
		this.dynamicResolution = new DynamicResolutionController();
		this.lumen = new WGPULumen( backend );
		this.vsm = new WGPUVSM( backend );
		this.megaLights = new WGPUMegaLights( backend );
		this.rayTracing = new WGPURayTracing( backend );
		this.substrate = new WGPUSubstrate( backend );
		this.atmosphere = new WGPUAtmosphere( backend );
		this.nanite = new WGPUNanite( backend );
		this.referenceMode = new WGPUReferenceMode( this );
		this.restirNfor = new WGPURestirNFOR( backend );
		this.sdf = new WGPUSDF( backend );
		this.decals = new WGPUDecals( backend );
		this.extras = new WGPUExtras( backend );
		this.targets = {};
		this.settings = {
			ssr: true, ssao: true, ssgi: true, ssgiTemporal: true, lumen: true, vsm: true, megaLights: false, rayTracing: false,
			bloom: true, taa: true, tsr: true, fxaa: false, shadows: true,
			exposure: 0.95, physicalExposure: false, ev100: 0.0, autoExposureEnabled: false, localExposureEnabled: false,
			dofEnabled: false, tsrRenderScale: 0.75, tsrSharpness: 0.5, bloomThreshold: 1.2, bloomStrength: 0.05, tonemap: 'aces'
		};

	}

	init( width, height ) {

		const b = this.backend;
		this.width = width; this.height = height;
		const rt = 0x10 | 0x04;
		this.targets.gNormal = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.gAlbedo = b.createTexture( width, height, 'rgba8unorm', rt );
		this.targets.gEmissive = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.gVelocity = b.createTexture( width, height, 'rg16float', rt );
		this.targets.depth = b.createTexture( width, height, 'depth24plus', 0x10 | 0x04 );
		this.targets.hdr = b.createTexture( width, height, 'rgba16float', rt | 0x01 );
		this.targets.ssr = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.ssao = b.createTexture( width, height, 'rgba8unorm', rt );
		this.targets.ssgi = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.ssgiHistory = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.ssgiDenoised = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.bloomA = b.createTexture( Math.max( 1, width >> 1 ), Math.max( 1, height >> 1 ), 'rgba16float', rt );
		this.targets.bloomB = b.createTexture( Math.max( 1, width >> 1 ), Math.max( 1, height >> 1 ), 'rgba16float', rt );
		this.targets.taaA = b.createTexture( width, height, 'rgba16float', rt | 0x01 );
		this.targets.taaB = b.createTexture( width, height, 'rgba16float', rt | 0x01 );
		for ( const k of Object.keys( this.targets ) ) this.targets[ k + 'View' ] = this.targets[ k ].createView();
		this.samplers = { linear: b.createSampler( 'linear', 'repeat' ), nearest: b.createSampler( 'nearest', 'clamp-to-edge' ) };
		this.postPipeline.init( width, height, 'rgba8unorm' );
		this.tsr.init( width, height, this.settings.tsrRenderScale, 'rgba16float' );
		this.lumen.init( 'rgba16float' );
		this.vsm.init( 'rgba16float' );
		this.megaLights.init( 2048, 'rgba16float' );
		this.rayTracing.init( width, height, 'rgba16float' );
		this.substrate.init( 'rgba16float' );
		this.atmosphere.init( 'rgba16float' );
		this.nanite.init( 'rgba16float' );
		this.restirNfor.init( width, height, 'rgba16float' );
		this.sdf.init( 'rgba16float' );
		this.decals.init( 'rgba16float' );
		this.extras.init( 'rgba16float' );
		this.graph.compile( width, height );
		return this;

	}

	resize( width, height ) {

		this.init( width, height );
		this.graph.resize( width, height );
		return this;

	}

	static shaders() {

		return {
			ssgi: SSGI_WGSL, ssgiTemporal: SSGI_TEMPORAL_WGSL, ssgiDenoise: SSGI_DENOISE_WGSL,
			bloomThreshold: BLOOM_THRESHOLD_WGSL, bloomBlur: BLOOM_BLUR_WGSL, composite: COMPOSITE_WGSL, taaVelocity: TAA_VELOCITY_WGSL,
			autoExposureHistogram: AUTO_EXPOSURE_HISTOGRAM_WGSL, autoExposureAdapt: AUTO_EXPOSURE_ADAPT_WGSL,
			localExposureLuma: LOCAL_EXPOSURE_LUMA_WGSL, localExposureApply: LOCAL_EXPOSURE_APPLY_WGSL,
			physicalDof: PHYSICAL_DOF_WGSL, renderOutput: RENDER_OUTPUT_WGSL,
			tsrResolve: TSR_RESOLVE_WGSL, tsrSharpen: TSR_SHARPEN_WGSL,
			lumenInject: LUMEN_INJECT_WGSL, lumenPropagate: LUMEN_PROPAGATE_WGSL, lumenGather: LUMEN_GATHER_WGSL,
			vsmMarkPages: VSM_MARK_PAGES_WGSL, vsmResolve: VSM_RESOLVE_WGSL,
			megaLightsResolve: MEGALIGHTS_RESOLVE_WGSL,
			rtDeferred: RT_DEFERRED_WGSL, pathTracer: PATHTRACER_COMPUTE_WGSL,
			substrateShading: SUBSTRATE_SHADING_WGSL, substrateSSSS: SUBSTRATE_SSSS_WGSL,
			skyAtmosphere: SKY_ATMOSPHERE_WGSL,
			pomRvt: POM_RVT_WGSL, naniteCull: NANITE_CULL_WGSL,
			restirGI: RESTIR_GI_WGSL, nforDenoise: NFOR_DENOISE_WGSL,
			sdfBuild: SDF_BUILD_WGSL, sdfTrace: SDF_TRACE_WGSL,
			deferredDecal: DEFERRED_DECAL_WGSL,
			reflectionCapture: REFLECTION_CAPTURE_WGSL,
			brdfLUT: BRDF_LUT_WGSL, equirectToCube: EQUIRECT_TO_CUBE_WGSL, irradianceConv: IRRADIANCE_CONV_WGSL, prefilter: PREFILTER_WGSL,
			pcss: PCSS_WGSL, pointShadow: POINT_SHADOW_WGSL, hiz: HIZ_WGSL,
			clearcoat: CLEARCOAT_WGSL, transmission: TRANSMISSION_WGSL
		};

	}

	normalizeMaterial( mat ) { return normalizePBRMaterial( mat ); }
	validateAlbedo( srgb ) { return validateAlbedo( srgb ); }
	getCSMSplits( near, far ) { return computeCSMSplits( near, far, this.shadows.sun.cascades, this.shadows.sun.lambda ); }
	getPhysicalExposure( ev100 ) { return physicalExposure( ev100 ); }
	get pbrExtensions() { return PBR_EXTENSIONS; }

}

export default WGPUDeferredPipeline;
