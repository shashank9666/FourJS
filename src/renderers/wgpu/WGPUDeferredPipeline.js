import WGPURenderGraph from './WGPURenderGraph.js';
import WGPUSSGIPass, { SSGI_WGSL, SSGI_TEMPORAL_WGSL } from './WGSSGI.js';
import { BLOOM_THRESHOLD_WGSL, BLOOM_BLUR_WGSL, COMPOSITE_WGSL, TAA_VELOCITY_WGSL } from './WGPUPost.js';
import WGPUIBL, { BRDF_LUT_WGSL, EQUIRECT_TO_CUBE_WGSL } from './WGPUIBL.js';
import WGPUShadows, { computeCSMSplits, PCSS_WGSL } from './WGPUShadows.js';
import { normalizePBRMaterial, validateAlbedo, PBR_EXTENSIONS } from './WGPUMaterials.js';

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
		this.targets = {};
		this.settings = {
			ssr: true, ssao: true, ssgi: true, bloom: true, taa: true, fxaa: false, shadows: true,
			exposure: 0.95, bloomThreshold: 1.2, bloomStrength: 0.05, tonemap: 'aces'
		};

	}

	init( width, height ) {

		const b = this.backend;
		this.width = width; this.height = height;
		const rt = 0x10 | 0x04;
		this.targets.gNormal = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.gAlbedo = b.createTexture( width, height, 'rgba8unorm', rt );
		this.targets.gEmissive = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.depth = b.createTexture( width, height, 'depth24plus', 0x10 | 0x04 );
		this.targets.hdr = b.createTexture( width, height, 'rgba16float', rt | 0x01 );
		this.targets.ssr = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.ssao = b.createTexture( width, height, 'rgba8unorm', rt );
		this.targets.ssgi = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.ssgiHistory = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.velocity = b.createTexture( width, height, 'rgba16float', rt );
		this.targets.bloomA = b.createTexture( Math.max( 1, width >> 1 ), Math.max( 1, height >> 1 ), 'rgba16float', rt );
		this.targets.bloomB = b.createTexture( Math.max( 1, width >> 1 ), Math.max( 1, height >> 1 ), 'rgba16float', rt );
		this.targets.taaA = b.createTexture( width, height, 'rgba16float', rt | 0x01 );
		this.targets.taaB = b.createTexture( width, height, 'rgba16float', rt | 0x01 );
		for ( const k of Object.keys( this.targets ) ) this.targets[ k + 'View' ] = this.targets[ k ].createView();
		this.samplers = { linear: b.createSampler( 'linear', 'repeat' ), nearest: b.createSampler( 'nearest', 'clamp-to-edge' ) };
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
			ssgi: SSGI_WGSL, ssgiTemporal: SSGI_TEMPORAL_WGSL,
			bloomThreshold: BLOOM_THRESHOLD_WGSL, bloomBlur: BLOOM_BLUR_WGSL, composite: COMPOSITE_WGSL, taaVelocity: TAA_VELOCITY_WGSL,
			brdfLUT: BRDF_LUT_WGSL, equirectToCube: EQUIRECT_TO_CUBE_WGSL, pcss: PCSS_WGSL
		};

	}

	normalizeMaterial( mat ) { return normalizePBRMaterial( mat ); }
	validateAlbedo( srgb ) { return validateAlbedo( srgb ); }
	getCSMSplits( near, far ) { return computeCSMSplits( near, far, this.shadows.sun.cascades, this.shadows.sun.lambda ); }
	get pbrExtensions() { return PBR_EXTENSIONS; }

}

export default WGPUDeferredPipeline;
