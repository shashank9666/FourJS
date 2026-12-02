import Renderer from '../common/Renderer.js';
import WGPUBackend from './WGPUBackend.js';

/**
 * FourJS renderer backed by native Rust `wgpu` instead of browser WebGPU.
 *
 * @augments Renderer
 */
class WGPURenderer extends Renderer {

	constructor( parameters = {} ) {

		const backend = new WGPUBackend( parameters );

		super( backend, parameters );

		this.isWGPURenderer = true;

	}

}

export default WGPURenderer;
