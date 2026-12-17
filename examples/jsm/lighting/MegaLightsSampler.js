/**
 * Stochastic importance-sampled many-light selector (MegaLights-style) that
 * picks a fixed budget of `maxSamples` lights per shading point/tile weighted
 * by distance attenuation and luminance.
 *
 * @three_import import { MegaLightsSampler } from 'three/addons/lighting/MegaLightsSampler.js';
 */
class MegaLightsSampler {

	/**
	 * Constructs a new MegaLights sampler.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.maxSamples=8] - Maximum lights sampled per evaluation.
	 */
	constructor( options = {} ) {

		this.maxSamples = options.maxSamples !== undefined ? options.maxSamples : 8;

	}

	/**
	 * Selects up to `maxSamples` lights from `lights` weighted by importance
	 * at `position`, returning `{ light, weight, pdf }[]`.
	 *
	 * @param {Array<Object>} lights - Array of lights with `position`, `intensity`, and optional `color` / `distance`.
	 * @param {{ x: number, y: number, z: number }} position - Shading point in world space.
	 * @param {Function} [rng=Math.random] - Uniform `[0, 1)` random number generator.
	 * @return {Array<{ light: Object, weight: number, pdf: number }>}
	 */
	sample( lights, position, rng = Math.random ) {

		if ( ! lights || lights.length === 0 ) return [];

		const weights = new Float64Array( lights.length );
		let totalWeight = 0;

		for ( let i = 0; i < lights.length; i ++ ) {

			const light = lights[ i ];
			const intensity = light.intensity !== undefined ? light.intensity : 1;

			let distSq = 1;
			if ( light.position ) {

				const dx = light.position.x - position.x;
				const dy = light.position.y - position.y;
				const dz = light.position.z - position.z;
				distSq = Math.max( 0.01, dx * dx + dy * dy + dz * dz );

			}

			const w = intensity / distSq;
			weights[ i ] = w;
			totalWeight += w;

		}

		if ( totalWeight <= 0 ) return [];

		const count = Math.min( this.maxSamples, lights.length );
		const selected = [];

		for ( let s = 0; s < count; s ++ ) {

			let r = rng() * totalWeight;
			let chosen = lights.length - 1;

			for ( let i = 0; i < lights.length; i ++ ) {

				r -= weights[ i ];
				if ( r <= 0 ) {

					chosen = i;
					break;

				}

			}

			const pdf = weights[ chosen ] / totalWeight;
			selected.push( {
				light: lights[ chosen ],
				weight: weights[ chosen ],
				pdf
			} );

		}

		return selected;

	}

}

export { MegaLightsSampler };
