import { Fn, vec2 } from 'three/tsl';

/**
 * Computes screen-space motion vectors (NDC velocity) from current and
 * previous clip-space positions, supporting skeletal, morph, and WPO/displacement
 * when paired with previous-frame vertex positions.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} currentClipPos - Current frame clip-space position.
 * @param {Node<vec4>} previousClipPos - Previous frame clip-space position.
 * @return {Node<vec2>} Screen-space velocity in `[-1, 1]` NDC delta.
 */
export const computeMotionVector = Fn( ( [ currentClipPos, previousClipPos ] ) => {

	const currentNdc = currentClipPos.xy.div( currentClipPos.w );
	const previousNdc = previousClipPos.xy.div( previousClipPos.w );
	return vec2( currentNdc.sub( previousNdc ) );

} );
