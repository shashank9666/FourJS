import { Fn, vec3, float } from 'three/tsl';

/**
 * Tiled/clustered-compatible Light Function helper that evaluates a
 * material/pattern-driven attenuation mask (`gobo` texture or procedural TSL node)
 * in light-local UV space and modulates light color.
 *
 * @tsl
 * @function
 * @param {Node<vec3>} lightColor - Base light color/radiance.
 * @param {Node<vec2>} lightUv - Light-space projected UV coordinates.
 * @param {Function|Node<float>} maskFn - TSL function `(uv) => float` or scalar/texture node.
 * @param {Node<float>} [intensity=float(1.0)] - Blend intensity in `[0, 1]`.
 * @return {Node<vec3>} Modulated light color.
 */
export const applyLightFunction = Fn( ( [ lightColor, lightUv, maskFn, intensity = float( 1.0 ) ] ) => {

	const mask = typeof maskFn === 'function' ? maskFn( lightUv ) : maskFn;
	const factor = float( 1.0 ).sub( intensity ).add( mask.mul( intensity ) );
	return vec3( lightColor.mul( factor ) );

} );
