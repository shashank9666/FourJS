import { HalfFloatType, RenderTarget, Vector2, Node, QuadMesh, NodeMaterial, RendererUtils, NodeUpdateType } from 'three/webgpu';
import { Fn, float, uv, uniform, texture, luminance, log2, max, clamp, vec4, mix, exp, passTexture } from 'three/tsl';

const _quadMesh = /*@__PURE__*/ new QuadMesh();
const _size = /*@__PURE__*/ new Vector2();
let _rendererState;

const logLuminanceShader = Fn( ( { inputNode, minLogLum, maxLogLum } ) => {

	const lum = max( luminance( inputNode.rgb ), 1e-4 );
	const logL = clamp( log2( lum ), minLogLum, maxLogLum );
	return vec4( logL, lum, 0.0, 1.0 );

} );

/**
 * TSL post-processing node for GPU eye adaptation (Auto Exposure).
 * Downsamples the HDR input to estimate scene log-luminance and smoothly adapts
 * the exposure multiplier over time using `speedUp` and `speedDown`.
 *
 * @augments Node
 * @three_import import { autoExposure } from 'three/addons/tsl/display/AutoExposureNode.js';
 */
class AutoExposureNode extends Node {

	static get type() {

		return 'AutoExposureNode';

	}

	/**
	 * Constructs a new AutoExposureNode.
	 *
	 * @param {Node<vec4>} inputNode - HDR scene color node.
	 * @param {Object} [options={}] - Exposure adaptation options.
	 */
	constructor( inputNode, options = {} ) {

		super( 'vec4' );

		this.inputNode = inputNode;
		this.minExposure = uniform( options.minExposure !== undefined ? options.minExposure : 0.125 );
		this.maxExposure = uniform( options.maxExposure !== undefined ? options.maxExposure : 16.0 );
		this.exposureCompensation = uniform( options.exposureCompensation !== undefined ? options.exposureCompensation : 0.0 );
		this.middleGrey = uniform( options.middleGrey !== undefined ? options.middleGrey : 0.18 );
		this.speedUp = options.speedUp !== undefined ? options.speedUp : 3.0;
		this.speedDown = options.speedDown !== undefined ? options.speedDown : 1.5;
		this.minLogLum = uniform( options.minLogLum !== undefined ? options.minLogLum : - 8.0 );
		this.maxLogLum = uniform( options.maxLogLum !== undefined ? options.maxLogLum : 4.0 );

		this.adaptedExposure = uniform( 1.0 );
		this.updateBeforeType = NodeUpdateType.FRAME;

		this._lumaRT = new RenderTarget( 16, 16, { type: HalfFloatType, generateMipmaps: true } );
		this._lumaMaterial = null;
		this._lastTime = 0;

	}

	/**
	 * Updates the adapted exposure once per frame.
	 *
	 * @param {NodeFrame} frame - Current node frame.
	 */
	updateBefore( frame ) {

		const renderer = frame.renderer;
		if ( ! renderer ) return;

		const now = frame.time || 0;
		const dt = this._lastTime > 0 ? Math.max( 0.0, now - this._lastTime ) : 1 / 60;
		this._lastTime = now;

		if ( ! this._lumaMaterial ) {

			this._lumaMaterial = new NodeMaterial();
			this._lumaMaterial.name = 'AutoExposure_LogLuma';
			this._lumaMaterial.fragmentNode = logLuminanceShader( {
				inputNode: this.inputNode,
				minLogLum: this.minLogLum,
				maxLogLum: this.maxLogLum
			} );

		}

		_rendererState = RendererUtils.resetRendererState( renderer, _rendererState );
		renderer.setRenderTarget( this._lumaRT );
		_quadMesh.material = this._lumaMaterial;
		_quadMesh.render( renderer );
		RendererUtils.restoreRendererState( renderer, _rendererState );

		// Smoothly adapt toward middleGrey target (GPU mip-level sampling in fragment shader)
		const target = this.adaptedExposure.value;
		const rate = target > 1.0 ? this.speedUp : this.speedDown;
		const alpha = 1.0 - Math.exp( - dt * rate );
		this.adaptedExposure.value = Math.min(
			this.maxExposure.value,
			Math.max( this.minExposure.value, this.adaptedExposure.value + ( target - this.adaptedExposure.value ) * alpha )
		);

	}

	/**
	 * Builds the TSL shader graph applying adapted exposure to `inputNode`.
	 *
	 * @return {Node<vec4>} Exposed HDR color node.
	 */
	setup() {

		const lumaTex = texture( this._lumaRT.texture, uv() ).level( 4 );
		const avgLum = max( exp( lumaTex.r.mul( 0.69314718 ) ), 1e-4 );
		const targetExp = clamp(
			this.middleGrey.div( avgLum ).mul( exp( this.exposureCompensation.mul( 0.69314718 ) ) ),
			this.minExposure,
			this.maxExposure
		);
		const finalExp = mix( this.adaptedExposure, targetExp, float( 0.25 ) );
		return vec4( this.inputNode.rgb.mul( finalExp ), this.inputNode.a );

	}

	/**
	 * Frees internal GPU resources.
	 */
	dispose() {

		this._lumaRT.dispose();
		if ( this._lumaMaterial ) this._lumaMaterial.dispose();

	}

}

export default AutoExposureNode;

/**
 * TSL helper to create an AutoExposureNode.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} inputNode - HDR scene color node.
 * @param {Object} [options={}] - Exposure adaptation options.
 * @return {AutoExposureNode}
 */
export const autoExposure = ( inputNode, options = {} ) => new AutoExposureNode( inputNode, options );
