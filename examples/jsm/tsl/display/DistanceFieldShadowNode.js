import { Fn, float, int, Loop, max, min, vec3 } from 'three/tsl';

/**
 * Ray-marches a 3D Signed Distance Field (SDF) texture to compute soft
 * Distance Field Shadows (DFS) / penumbra attenuation.
 *
 * @tsl
 * @function
 * @param {Texture3DNode} sdfTextureNode - 3D SDF volume texture node.
 * @param {Node<vec3>} worldPos - Ray origin in SDF volume UVW `[0, 1]` space.
 * @param {Node<vec3>} lightDir - Normalized direction toward the light.
 * @param {Object} [options={}] - Ray-march options.
 * @param {number} [options.steps=16] - Maximum ray-march steps.
 * @param {number} [options.softness=8.0] - Penumbra softness factor.
 * @param {number} [options.maxDistance=0.5] - Maximum march distance in UVW space.
 * @return {Node<float>} Soft shadow factor in `[0, 1]`.
 */
export const distanceFieldShadow = Fn( ( [ sdfTextureNode, worldPos, lightDir ], options = {} ) => {

	const steps = options.steps !== undefined ? options.steps : 16;
	const softness = float( options.softness !== undefined ? options.softness : 8.0 );
	const maxDist = float( options.maxDistance !== undefined ? options.maxDistance : 0.5 );

	const res = float( 1.0 ).toVar();
	const t = float( 0.01 ).toVar();

	Loop( { start: int( 0 ), end: int( steps ), type: 'int', condition: '<' }, () => {

		const samplePos = vec3( worldPos.add( lightDir.mul( t ) ) );
		const dist = sdfTextureNode.sample( samplePos ).r;

		res.assign( min( res, softness.mul( dist ).div( t ) ) );
		t.addAssign( max( dist, float( 0.005 ) ) );

		t.greaterThan( maxDist ).break();

	} );

	return res.clamp( 0.0, 1.0 );

} );
