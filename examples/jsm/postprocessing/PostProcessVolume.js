import { Box3, Vector3 } from 'three';

const _closest = /*@__PURE__*/ new Vector3();

const _DEFAULT_SETTINGS = {
	autoExposureEnabled: true,
	exposureCompensation: 0.0,
	minExposure: 0.125,
	maxExposure: 16.0,
	highlightContrastScale: 0.75,
	shadowContrastScale: 0.85,
	detailStrength: 1.0,
	bloomStrength: 0.15,
	bloomThreshold: 1.0,
	vignette: 0.15,
	saturation: 1.0,
	contrast: 1.0
};

/**
 * UE5-style PostProcessVolume for Three.js / WebGPU scenes.
 * Supports `Box3` bounds, `unbound` mode, `priority`, `blendWeight`, `blendRadius`,
 * per-field `overrides`, and custom `postProcessMaterials`.
 */
class PostProcessVolume {

	/**
	 * @param {Object} [params={}] - Volume configuration.
	 */
	constructor( params = {} ) {

		this.enabled = params.enabled !== undefined ? params.enabled : true;
		this.unbound = params.unbound !== undefined ? params.unbound : false;
		this.priority = params.priority !== undefined ? params.priority : 0;
		this.blendWeight = params.blendWeight !== undefined ? params.blendWeight : 1.0;
		this.blendRadius = params.blendRadius !== undefined ? params.blendRadius : 2.0;
		this.bounds = params.bounds ? params.bounds.clone() : new Box3( new Vector3( - 5, - 5, - 5 ), new Vector3( 5, 5, 5 ) );
		this.settings = { ...( params.settings || {} ) };
		this.overrides = { ...( params.overrides || {} ) };
		this.postProcessMaterials = Array.isArray( params.postProcessMaterials ) ? params.postProcessMaterials.slice() : [];

		if ( params.settings && ! params.overrides ) {

			for ( const k of Object.keys( params.settings ) ) this.overrides[ k ] = true;

		}

	}

	/**
	 * Computes blend weight in `[0, 1]` at `cameraPosition`.
	 *
	 * @param {Vector3} cameraPosition - World camera position.
	 * @return {number} Effective blend weight.
	 */
	getWeightAt( cameraPosition ) {

		if ( ! this.enabled || this.blendWeight <= 0 ) return 0;
		if ( this.unbound ) return Math.min( 1, this.blendWeight );

		this.bounds.clampPoint( cameraPosition, _closest );
		const dist = _closest.distanceTo( cameraPosition );
		if ( dist <= 0 ) return Math.min( 1, this.blendWeight );
		if ( this.blendRadius <= 0 || dist >= this.blendRadius ) return 0;
		return Math.min( 1, ( 1.0 - dist / this.blendRadius ) * this.blendWeight );

	}

}

/**
 * Evaluates and blends active PostProcessVolumes for a camera position.
 */
class PostProcessVolumeManager {

	constructor() {

		this.volumes = [];
		this._resolved = { ..._DEFAULT_SETTINGS };
		this._activeMaterials = [];

	}

	/**
	 * @param {PostProcessVolume} volume - Volume to add.
	 * @return {PostProcessVolume} Added volume.
	 */
	addVolume( volume ) {

		this.volumes.push( volume );
		return volume;

	}

	/**
	 * @param {PostProcessVolume} volume - Volume to remove.
	 */
	removeVolume( volume ) {

		const idx = this.volumes.indexOf( volume );
		if ( idx !== - 1 ) this.volumes.splice( idx, 1 );

	}

	/**
	 * Evaluates blended settings at `cameraPosition`.
	 *
	 * @param {Vector3} cameraPosition - Camera world position.
	 * @return {Object} Blended settings object.
	 */
	evaluate( cameraPosition ) {

		const out = this._resolved;
		Object.assign( out, _DEFAULT_SETTINGS );
		this._activeMaterials.length = 0;

		const sorted = this.volumes
			.map( ( v ) => ( { volume: v, weight: v.getWeightAt( cameraPosition ) } ) )
			.filter( ( item ) => item.weight > 0 )
			.sort( ( a, b ) => a.volume.priority - b.volume.priority );

		for ( let i = 0; i < sorted.length; i ++ ) {

			const { volume, weight } = sorted[ i ];
			for ( const key of Object.keys( volume.overrides ) ) {

				if ( ! volume.overrides[ key ] || volume.settings[ key ] === undefined ) continue;
				const val = volume.settings[ key ];
				if ( typeof val === 'number' && typeof out[ key ] === 'number' ) {

					out[ key ] = out[ key ] + ( val - out[ key ] ) * weight;

				} else if ( weight >= 0.5 ) {

					out[ key ] = val;

				}

			}

			for ( let m = 0; m < volume.postProcessMaterials.length; m ++ ) {

				this._activeMaterials.push( { material: volume.postProcessMaterials[ m ], weight } );

			}

		}

		out.postProcessMaterials = this._activeMaterials;
		return out;

	}

}

export { PostProcessVolume, PostProcessVolumeManager };
export default PostProcessVolumeManager;
