import { Node } from 'three/webgpu';
import { Fn, float, uv, uniform, texture, luminance, log2, exp2, max, vec2, vec4, select } from 'three/tsl';

/**
 * TSL post-processing node for UE5-style Local Exposure.
 * Separates local base log-luminance from high-frequency detail, compresses highlights
 * and lifts shadows independently, and preserves local contrast.
 *
 * @augments Node
 * @three_import import { localExposure } from 'three/addons/tsl/display/LocalExposureNode.js';
 */
class LocalExposureNode extends Node {

	static get type() {

		return 'LocalExposureNode';

	}

	/**
	 * Constructs a new LocalExposureNode.
	 *
	 * @param {TextureNode} inputNode - HDR input texture node.
	 * @param {Object} [options={}] - Local exposure parameters.
	 */
	constructor( inputNode, options = {} ) {

		super( 'vec4' );

		this.inputNode = inputNode;
		this.highlightContrastScale = uniform( options.highlightContrastScale !== undefined ? options.highlightContrastScale : 0.75 );
		this.shadowContrastScale = uniform( options.shadowContrastScale !== undefined ? options.shadowContrastScale : 0.85 );
		this.detailStrength = uniform( options.detailStrength !== undefined ? options.detailStrength : 1.0 );
		this.middleGrey = uniform( options.middleGrey !== undefined ? options.middleGrey : 0.18 );
		this.kernelRadius = uniform( options.kernelRadius !== undefined ? options.kernelRadius : 0.02 );

	}

	/**
	 * Builds the TSL shader graph for local contrast adaptation.
	 *
	 * @return {Node<vec4>} Locally exposed HDR color node.
	 */
	setup() {

		const localExpFn = Fn( () => {

			const baseUV = uv();
			const col = this.inputNode.rgb;
			const curLum = max( luminance( col ), 1e-4 );
			const curLog = log2( curLum );

			// 5-tap local neighborhood log-luminance estimate
			const r = this.kernelRadius;
			const s0 = log2( max( luminance( this.inputNode.sample( baseUV.add( vec2( r, 0.0 ) ) ).rgb ), 1e-4 ) );
			const s1 = log2( max( luminance( this.inputNode.sample( baseUV.add( vec2( r.negate(), 0.0 ) ) ).rgb ), 1e-4 ) );
			const s2 = log2( max( luminance( this.inputNode.sample( baseUV.add( vec2( 0.0, r ) ) ).rgb ), 1e-4 ) );
			const s3 = log2( max( luminance( this.inputNode.sample( baseUV.add( vec2( 0.0, r.negate() ) ) ).rgb ), 1e-4 ) );

			const baseLog = curLog.add( s0 ).add( s1 ).add( s2 ).add( s3 ).mul( 0.2 );
			const detailLog = curLog.sub( baseLog );
			const midLog = log2( max( this.middleGrey, 1e-4 ) );
			const diff = baseLog.sub( midLog );

			const scale = select( diff.greaterThan( 0.0 ), this.highlightContrastScale, this.shadowContrastScale );
			const targetLog = midLog.add( diff.mul( scale ) ).add( detailLog.mul( this.detailStrength ) );
			const gain = exp2( targetLog.sub( curLog ) );

			return vec4( col.mul( gain ), this.inputNode.a );

		} );

		return localExpFn();

	}

}

export default LocalExposureNode;

/**
 * TSL helper to create a LocalExposureNode.
 *
 * @tsl
 * @function
 * @param {TextureNode} inputNode - HDR input texture node.
 * @param {Object} [options={}] - Local exposure parameters.
 * @return {LocalExposureNode}
 */
export const localExposure = ( inputNode, options = {} ) => new LocalExposureNode( inputNode, options );
