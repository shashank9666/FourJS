const PRESETS = {
	low: {
		pixelRatioScale: 0.65,
		maxPixelRatio: 1.0,
		shadowsEnabled: false,
		shadowMapSize: 512,
		lodBias: 1.5,
		postProcessingEnabled: false,
		giQuality: 'off',
		antialiasing: 'none'
	},
	medium: {
		pixelRatioScale: 0.85,
		maxPixelRatio: 1.5,
		shadowsEnabled: true,
		shadowMapSize: 1024,
		lodBias: 1.15,
		postProcessingEnabled: true,
		giQuality: 'low',
		antialiasing: 'fxaa'
	},
	high: {
		pixelRatioScale: 1.0,
		maxPixelRatio: 2.0,
		shadowsEnabled: true,
		shadowMapSize: 2048,
		lodBias: 1.0,
		postProcessingEnabled: true,
		giQuality: 'medium',
		antialiasing: 'smaa'
	},
	epic: {
		pixelRatioScale: 1.0,
		maxPixelRatio: 2.0,
		shadowsEnabled: true,
		shadowMapSize: 4096,
		lodBias: 0.8,
		postProcessingEnabled: true,
		giQuality: 'high',
		antialiasing: 'tsr'
	}
};

/**
 * Manages unified quality scalability presets (`low`, `medium`, `high`, `epic`)
 * and applies them to renderers and scenes.
 *
 * @three_import import { ScalabilityManager } from 'three/addons/utils/ScalabilityManager.js';
 */
class ScalabilityManager {

	/**
	 * Constructs a new scalability manager.
	 *
	 * @param {string} [initialPreset='high'] - Initial quality tier.
	 * @param {Object} [customPresets={}] - Optional custom or overridden presets.
	 */
	constructor( initialPreset = 'high', customPresets = {} ) {

		this.presets = Object.assign( {}, PRESETS, customPresets );
		this.currentPreset = initialPreset;
		this.settings = Object.assign( {}, this.presets[ initialPreset ] || PRESETS.high );

	}

	/**
	 * Switches to a named preset and applies optional per-field overrides.
	 *
	 * @param {string} name - Preset name (`low`, `medium`, `high`, `epic`, or custom).
	 * @param {Object} [overrides={}] - Optional overrides merged onto the preset.
	 * @return {Object} The active settings object.
	 */
	setPreset( name, overrides = {} ) {

		const base = this.presets[ name ];

		if ( ! base ) {

			throw new Error( `ScalabilityManager: Unknown preset "${name}".` );

		}

		this.currentPreset = name;
		this.settings = Object.assign( {}, base, overrides );
		return this.settings;

	}

	/**
	 * Returns a shallow copy of the current scalability settings.
	 *
	 * @return {Object}
	 */
	getSettings() {

		return Object.assign( {}, this.settings );

	}

	/**
	 * Applies pixel ratio and shadow map settings to a FourJS/three.js renderer.
	 *
	 * @param {Object} renderer - WebGLRenderer, WebGPURenderer, or compatible renderer.
	 * @param {number} [devicePixelRatio=1] - Host device pixel ratio.
	 */
	applyToRenderer( renderer, devicePixelRatio = ( typeof window !== 'undefined' ? window.devicePixelRatio : 1 ) ) {

		const targetDpr = Math.min( devicePixelRatio * this.settings.pixelRatioScale, this.settings.maxPixelRatio );

		if ( typeof renderer.setPixelRatio === 'function' ) {

			renderer.setPixelRatio( targetDpr );

		}

		if ( renderer.shadowMap ) {

			renderer.shadowMap.enabled = this.settings.shadowsEnabled;

		}

	}

	/**
	 * Applies shadow and LOD-related scalability settings to lights in a scene.
	 *
	 * @param {Object3D} scene - Scene or root object to traverse.
	 */
	applyToScene( scene ) {

		const shadowSize = this.settings.shadowMapSize;
		const shadowsEnabled = this.settings.shadowsEnabled;

		scene.traverse( ( obj ) => {

			if ( obj.isLight && obj.shadow ) {

				obj.castShadow = shadowsEnabled && obj.castShadow !== false;

				if ( obj.shadow.mapSize ) {

					obj.shadow.mapSize.set( shadowSize, shadowSize );

				}

			}

		} );

	}

}

export { ScalabilityManager };
