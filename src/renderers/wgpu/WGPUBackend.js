import { createRequire } from 'module';
import WebGPUBackend from '../webgpu/WebGPUBackend.js';

/**
 * A native wgpu backend for FourJS that replaces browser `navigator.gpu`
 * with direct device access via the Rust `fourjs-wgpu` N-API addon.
 *
 * @augments WebGPUBackend
 */
class WGPUBackend extends WebGPUBackend {

	constructor( parameters = {} ) {

		super( parameters );

		this.isWGPUBackend = true;
		this.wgpuInstance = null;
		this.wgpuAdapter = null;
		this.wgpuDevice = null;

	}

	/**
	 * Initializes the native wgpu instance, adapter, and device.
	 *
	 * @async
	 * @param {Renderer} renderer - The renderer instance.
	 * @return {Promise<void>}
	 */
	async init( renderer ) {

		const native = this._loadNativeAddon();

		this.wgpuInstance = new native.WgpuInstance();
		this.wgpuAdapter = this.wgpuInstance.requestAdapter( this.parameters.powerPreference || 'high-performance' );
		this.wgpuDevice = this.wgpuAdapter.requestDevice();
		this.adapterInfo = this.wgpuAdapter.getInfo();

	}

	createBuffer( size, usage, mappedAtCreation = false ) {

		return this.wgpuDevice.createBuffer( size, usage, mappedAtCreation );

	}

	createTexture( width, height, format = 'rgba8unorm', usage = 0x10 | 0x01 ) {

		return this.wgpuDevice.createTexture( width, height, format, usage );

	}

	createShaderModule( code ) {

		return this.wgpuDevice.createShaderModule( code );

	}

	createRenderPipeline( shader, vertexEntry = 'vs_main', fragmentEntry = 'fs_main', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createRenderPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createFullscreenPipeline( shader, vertexEntry = 'vs_fullscreen', fragmentEntry = 'fs_main', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createFullscreenPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createLitPipeline( shader, vertexEntry = 'vs_main', fragmentEntry = 'fs_main', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createLitPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createLitBindGroup( pipeline, paramsBuffer, shadowView, sampler ) {

		return this.wgpuDevice.createLitBindGroup( pipeline, paramsBuffer, shadowView, sampler );

	}

	createShadowPipeline( shader, vertexEntry = 'vs_shadow' ) {

		return this.wgpuDevice.createShadowPipeline( shader, vertexEntry );

	}

	createComparisonSampler() {

		return this.wgpuDevice.createComparisonSampler();

	}

	createUniformBindGroup( pipeline, buffer ) {

		return this.wgpuDevice.createUniformBindGroup( pipeline, buffer );

	}

	createTexturedPipeline( shader, vertexEntry = 'vs_main', fragmentEntry = 'fs_main', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createTexturedPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createTexturedBindGroup( pipeline, paramsBuffer, baseColorView, texSampler, normalView, mrView, shadowView, shadowSampler ) {

		return this.wgpuDevice.createTexturedBindGroup( pipeline, paramsBuffer, baseColorView, texSampler, normalView, mrView, shadowView, shadowSampler );

	}

	createTexturedShadowPipeline( shader, vertexEntry = 'vs_shadow' ) {

		return this.wgpuDevice.createTexturedShadowPipeline( shader, vertexEntry );

	}

	writeTexture( texture, data ) {

		return this.wgpuDevice.writeTexture( texture, data );

	}

	createSampler( filter = 'linear', address = 'clamp-to-edge' ) {

		return this.wgpuDevice.createSampler( filter, address );

	}

	createTaaPipeline( shader, vertexEntry = 'vs_fullscreen', fragmentEntry = 'fs_main', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createTaaPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createTaaBindGroup( pipeline, currentView, historyView, depthView, sampler, paramsBuffer ) {

		return this.wgpuDevice.createTaaBindGroup( pipeline, currentView, historyView, depthView, sampler, paramsBuffer );

	}

	createVelocityPipeline( shader, vertexEntry = 'vs_main', fragmentEntry = 'fs_main', colorFormat = 'rgba8unorm', velocityFormat = 'rgba16float' ) {

		return this.wgpuDevice.createVelocityPipeline( shader, vertexEntry, fragmentEntry, colorFormat, velocityFormat );

	}

	createTaaVelocityPipeline( shader, vertexEntry = 'vs_fullscreen', fragmentEntry = 'fs_main', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createTaaVelocityPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createTaaVelocityBindGroup( pipeline, currentView, historyView, depthView, velocityView, sampler, paramsBuffer ) {

		return this.wgpuDevice.createTaaVelocityBindGroup( pipeline, currentView, historyView, depthView, velocityView, sampler, paramsBuffer );

	}

	createTaaStablePipeline( shader, vertexEntry = 'vs_fullscreen', fragmentEntry = 'fs_main', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createTaaStablePipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createTaaStableBindGroup( pipeline, currentView, historyView, depthView, previousDepthView, velocityView, sampler, paramsBuffer ) {

		return this.wgpuDevice.createTaaStableBindGroup( pipeline, currentView, historyView, depthView, previousDepthView, velocityView, sampler, paramsBuffer );

	}

	createCommandEncoder() {

		return this.wgpuDevice.createCommandEncoder();

	}

	submit( commandBuffer ) {

		return this.wgpuDevice.submit( commandBuffer );

	}

	readBuffer( buffer ) {

		return this.wgpuDevice.readBuffer( buffer );

	}

	// --- GBuffer / Lumen-style primitives ---

	createGBufferPipeline( shader, vertexEntry = 'vs', fragmentEntry = 'fs' ) {

		return this.wgpuDevice.createGbufferPipeline( shader, vertexEntry, fragmentEntry );

	}

	createGBufferBindGroup( pipeline, params, baseColorView, texSampler, normalView, mrView ) {

		return this.wgpuDevice.createGbufferBindGroup( pipeline, params, baseColorView, texSampler, normalView, mrView );

	}

	createSSRPipeline( shader, vertexEntry = 'vs', fragmentEntry = 'fs' ) {

		return this.wgpuDevice.createSsrPipeline( shader, vertexEntry, fragmentEntry );

	}

	createSSRBindGroup( pipeline, params, gNormal, gAlbedo, gDepth, scene, hiz, samp ) {

		return this.wgpuDevice.createSsrBindGroup( pipeline, params, gNormal, gAlbedo, gDepth, scene, hiz, samp );

	}

	createHiZComputePipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createHizComputePipeline( shader, entry );

	}

	createHiZBindGroup( pipeline, src, dst ) {

		return this.wgpuDevice.createHizBindGroup( pipeline, src, dst );

	}

	createDepthToHiZPipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createDepthToHizPipeline( shader, entry );

	}

	createDepthToHiZBindGroup( pipeline, depth, dst ) {

		return this.wgpuDevice.createDepthToHizBindGroup( pipeline, depth, dst );

	}

	// --- Step 1: Auto Exposure & Post-Process Pipeline ---

	createAutoExposureHistogramPipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createAutoExposureHistogramPipeline( shader, entry );

	}

	createAutoExposureHistogramBindGroup( pipeline, params, hdrView, histogram ) {

		return this.wgpuDevice.createAutoExposureHistogramBindGroup( pipeline, params, hdrView, histogram );

	}

	createAutoExposureAdaptPipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createAutoExposureAdaptPipeline( shader, entry );

	}

	createAutoExposureAdaptBindGroup( pipeline, params, histogram, exposure ) {

		return this.wgpuDevice.createAutoExposureAdaptBindGroup( pipeline, params, histogram, exposure );

	}

	createPostProcessPipeline( shader, vertexEntry = 'vs', fragmentEntry = 'fs', targetFormat = 'rgba8unorm' ) {

		return this.wgpuDevice.createPostProcessPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createPostProcessBindGroup( pipeline, params, hdrView, auxView, depthView, exposure, sampler ) {

		return this.wgpuDevice.createPostProcessBindGroup( pipeline, params, hdrView, auxView, depthView, exposure, sampler );

	}

	// --- Step 2: Temporal Super Resolution (TSR) ---

	createTSRPipeline( shader, vertexEntry = 'vs', fragmentEntry = 'fs', targetFormat = 'rgba16float' ) {

		return this.wgpuDevice.createTsrPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createTSRBindGroup( pipeline, params, currentView, historyView, depthView, prevDepthView, velocityView, sampler ) {

		return this.wgpuDevice.createTsrBindGroup( pipeline, params, currentView, historyView, depthView, prevDepthView, velocityView, sampler );

	}

	// --- Step 3: Lumen-lite (Surface/Radiance Cache, Propagate, Hybrid Gather) ---

	createLumenInjectPipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createLumenInjectPipeline( shader, entry );

	}

	createLumenInjectBindGroup( pipeline, params, hdrView, emissiveView, albedoView, normalView, depthView, radianceCache ) {

		return this.wgpuDevice.createLumenInjectBindGroup( pipeline, params, hdrView, emissiveView, albedoView, normalView, depthView, radianceCache );

	}

	createLumenPropagatePipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createLumenPropagatePipeline( shader, entry );

	}

	createLumenPropagateBindGroup( pipeline, params, cacheSrc, cacheDst ) {

		return this.wgpuDevice.createLumenPropagateBindGroup( pipeline, params, cacheSrc, cacheDst );

	}

	createLumenGatherPipeline( shader, vertexEntry = 'vs', fragmentEntry = 'fs', targetFormat = 'rgba16float' ) {

		return this.wgpuDevice.createLumenGatherPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createLumenGatherBindGroup( pipeline, params, hdrView, normalView, albedoView, depthView, radianceCache, sampler ) {

		return this.wgpuDevice.createLumenGatherBindGroup( pipeline, params, hdrView, normalView, albedoView, depthView, radianceCache, sampler );

	}

	// --- Step 4 & 5: VSM, MegaLights, Hardware/Software BVH Ray Tracing & PathTracer ---

	hasHardwareRayTracing() {

		return this.wgpuDevice.hasHardwareRayTracing();

	}

	createVSMMarkPipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createVsmMarkPipeline( shader, entry );

	}

	createVSMMarkBindGroup( pipeline, params, depthView, pageTable, statsBuf ) {

		return this.wgpuDevice.createVsmMarkBindGroup( pipeline, params, depthView, pageTable, statsBuf );

	}

	createStorageComputePipeline( shader, entry = 'main' ) {

		return this.wgpuDevice.createStorageComputePipeline( shader, entry );

	}

	createStorageComputeBindGroup( pipeline, params, inA, inB, outA, outB ) {

		return this.wgpuDevice.createStorageComputeBindGroup( pipeline, params, inA, inB, outA, outB );

	}

	createDeferredFXPipeline( shader, vertexEntry = 'vs', fragmentEntry = 'fs', targetFormat = 'rgba16float' ) {

		return this.wgpuDevice.createDeferredFxPipeline( shader, vertexEntry, fragmentEntry, targetFormat );

	}

	createDeferredFXBindGroup( pipeline, params, texA, texB, depthView, bufA, bufB, sampler ) {

		return this.wgpuDevice.createDeferredFxBindGroup( pipeline, params, texA, texB, depthView, bufA, bufB, sampler );

	}

	_loadNativeAddon() {

		try {

			const require = createRequire( import.meta.url );
			return require( '../../../native/fourjs_wgpu.node' );

		} catch ( err ) {

			throw new Error(
				`FourJS WGPUBackend: Could not load native wgpu addon (native/fourjs_wgpu.node). ` +
				`Build it with "cargo build" in native/. Original error: ${err.message}`
			);

		}

	}

}

export default WGPUBackend;
