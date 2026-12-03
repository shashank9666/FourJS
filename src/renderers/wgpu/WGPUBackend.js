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

	createUniformBindGroup( pipeline, buffer ) {

		return this.wgpuDevice.createUniformBindGroup( pipeline, buffer );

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

	createCommandEncoder() {

		return this.wgpuDevice.createCommandEncoder();

	}

	submit( commandBuffer ) {

		return this.wgpuDevice.submit( commandBuffer );

	}

	readBuffer( buffer ) {

		return this.wgpuDevice.readBuffer( buffer );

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
