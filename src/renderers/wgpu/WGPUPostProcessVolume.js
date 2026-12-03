/**
 * UE5-style PostProcessVolume and blend manager for FourJS native wgpu.
 * Supports unbound/bounded volumes, blend radius falloff, priority sorting,
 * per-field override flags, and custom post-process material hooks.
 */

const _DEFAULT_SETTINGS = {
	// Exposure & Eye Adaptation
	autoExposureEnabled: true,
	exposureCompensation: 0.0,
	minExposure: 0.125,
	maxExposure: 16.0,
	speedUp: 3.0,
	speedDown: 1.5,
	histogramLogMin: - 8.0,
	histogramLogMax: 4.0,
	lowPercent: 0.1,
	highPercent: 0.9,
	centerWeight: 0.5,

	// Local Exposure
	localExposureEnabled: true,
	highlightContrastScale: 0.75,
	shadowContrastScale: 0.85,
	detailStrength: 1.0,
	middleGrey: 0.18,

	// Physical Camera / DOF
	dofEnabled: false,
	fStop: 4.0,
	focalLength: 35.0,
	focusDistance: 5.0,
	maxBokehRadius: 8.0,

	// Bloom & Color Grading & Tone Mapping
	bloomThreshold: 1.2,
	bloomStrength: 0.08,
	tonemap: 'agx',
	saturation: 1.0,
	contrast: 1.0,
	vignette: 0.2
};

function lerp( a, b, t ) {

	return a + ( b - a ) * t;

}

function clamp01( v ) {

	return v < 0 ? 0 : ( v > 1 ? 1 : v );

}

/**
 * Represents a post-process volume with spatial bounds, priority, blend radius,
 * override flags, and optional custom post-process material hooks.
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
		this.boxMin = params.boxMin ? [ params.boxMin[ 0 ], params.boxMin[ 1 ], params.boxMin[ 2 ] ] : [ - 5, - 5, - 5 ];
		this.boxMax = params.boxMax ? [ params.boxMax[ 0 ], params.boxMax[ 1 ], params.boxMax[ 2 ] ] : [ 5, 5, 5 ];
		this.settings = { ...( params.settings || {} ) };
		this.overrides = { ...( params.overrides || {} ) };
		this.postProcessMaterials = Array.isArray( params.postProcessMaterials ) ? params.postProcessMaterials.slice() : [];

		// Convenience: any key explicitly passed in `params.settings` without explicit `overrides` entry is treated as overridden.
		if ( params.settings && ! params.overrides ) {

			for ( const k of Object.keys( params.settings ) ) {

				this.overrides[ k ] = true;

			}

		}

	}

	/**
	 * Computes signed distance from a point to the volume's axis-aligned box (0 when inside).
	 *
	 * @param {Array<number>} pos - Camera world position `[x, y, z]`.
	 * @return {number} Distance to volume bounds in meters.
	 */
	distanceToPoint( pos ) {

		if ( this.unbound ) return 0;
		let d2 = 0;
		for ( let i = 0; i < 3; i ++ ) {

			const v = pos[ i ];
			if ( v < this.boxMin[ i ] ) {

				const diff = this.boxMin[ i ] - v;
				d2 += diff * diff;

			} else if ( v > this.boxMax[ i ] ) {

				const diff = v - this.boxMax[ i ];
				d2 += diff * diff;

			}

		}

		return Math.sqrt( d2 );

	}

	/**
	 * Computes the effective blend factor in `[0, 1]` at `pos`.
	 *
	 * @param {Array<number>} pos - Camera world position `[x, y, z]`.
	 * @return {number} Blend factor in `[0, 1]`.
	 */
	getWeightAt( pos ) {

		if ( ! this.enabled || this.blendWeight <= 0 ) return 0;
		if ( this.unbound ) return clamp01( this.blendWeight );
		const dist = this.distanceToPoint( pos );
		if ( dist <= 0 ) return clamp01( this.blendWeight );
		if ( this.blendRadius <= 0 || dist >= this.blendRadius ) return 0;
		return clamp01( ( 1.0 - dist / this.blendRadius ) * this.blendWeight );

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
	 * Registers a PostProcessVolume.
	 *
	 * @param {PostProcessVolume} volume - Volume to add.
	 * @return {PostProcessVolume} The added volume.
	 */
	addVolume( volume ) {

		this.volumes.push( volume );
		return volume;

	}

	/**
	 * Removes a PostProcessVolume.
	 *
	 * @param {PostProcessVolume} volume - Volume to remove.
	 */
	removeVolume( volume ) {

		const idx = this.volumes.indexOf( volume );
		if ( idx !== - 1 ) this.volumes.splice( idx, 1 );

	}

	/**
	 * Resolves blended post-process settings and active custom post-process materials at `cameraPos`.
	 *
	 * @param {Array<number>} [cameraPos=[0,0,0]] - Camera world position `[x, y, z]`.
	 * @param {Object} [baseSettings=null] - Optional baseline settings override.
	 * @return {Object} Resolved settings object (reused across calls).
	 */
	evaluate( cameraPos = [ 0, 0, 0 ], baseSettings = null ) {

		const out = this._resolved;
		Object.assign( out, _DEFAULT_SETTINGS );
		if ( baseSettings ) Object.assign( out, baseSettings );

		this._activeMaterials.length = 0;

		// Sort by ascending priority so higher priority overrides/blends last.
		const sorted = this.volumes
			.map( ( v ) => ( { volume: v, weight: v.getWeightAt( cameraPos ) } ) )
			.filter( ( item ) => item.weight > 0 )
			.sort( ( a, b ) => a.volume.priority - b.volume.priority );

		for ( let i = 0; i < sorted.length; i ++ ) {

			const { volume, weight } = sorted[ i ];
			const ov = volume.overrides;
			const src = volume.settings;

			for ( const key of Object.keys( ov ) ) {

				if ( ! ov[ key ] || src[ key ] === undefined ) continue;
				const val = src[ key ];
				if ( typeof val === 'number' && typeof out[ key ] === 'number' ) {

					out[ key ] = lerp( out[ key ], val, weight );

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

export { PostProcessVolume, PostProcessVolumeManager, _DEFAULT_SETTINGS as DEFAULT_POST_PROCESS_SETTINGS };
export default PostProcessVolumeManager;
