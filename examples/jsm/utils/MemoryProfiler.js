/**
 * Captures CPU/GPU resource counts and estimated byte usage from a renderer
 * and scene, and checks them against configurable memory budgets.
 *
 * @three_import import { MemoryProfiler } from 'three/addons/utils/MemoryProfiler.js';
 */
class MemoryProfiler {

	/**
	 * Constructs a new memory profiler.
	 *
	 * @param {Object} [budgets={}] - Optional budget thresholds.
	 * @param {number} [budgets.maxGeometries=Infinity] - Maximum active geometries.
	 * @param {number} [budgets.maxTextures=Infinity] - Maximum active textures.
	 * @param {number} [budgets.maxEstimatedBytes=Infinity] - Maximum estimated GPU bytes.
	 */
	constructor( budgets = {} ) {

		this.budgets = {
			maxGeometries: budgets.maxGeometries !== undefined ? budgets.maxGeometries : Infinity,
			maxTextures: budgets.maxTextures !== undefined ? budgets.maxTextures : Infinity,
			maxEstimatedBytes: budgets.maxEstimatedBytes !== undefined ? budgets.maxEstimatedBytes : Infinity
		};

	}

	/**
	 * Captures a memory & draw-call snapshot from `renderer.info` and optional `scene`.
	 *
	 * @param {Object} renderer - WebGLRenderer, WebGPURenderer, or compatible renderer.
	 * @param {Object3D} [scene] - Optional scene to estimate geometry & texture byte sizes.
	 * @return {Object} Memory snapshot with counts, estimated bytes, and budget warnings.
	 */
	capture( renderer, scene = null ) {

		const info = renderer && renderer.info ? renderer.info : {};
		const mem = info.memory || {};
		const render = info.render || {};

		let estimatedGeometryBytes = 0;
		let estimatedTextureBytes = 0;

		if ( scene ) {

			const seenGeometries = new Set();
			const seenTextures = new Set();

			scene.traverse( ( obj ) => {

				if ( obj.geometry && ! seenGeometries.has( obj.geometry ) ) {

					seenGeometries.add( obj.geometry );
					estimatedGeometryBytes += this._estimateGeometryBytes( obj.geometry );

				}

				if ( obj.material ) {

					const materials = Array.isArray( obj.material ) ? obj.material : [ obj.material ];

					for ( let i = 0; i < materials.length; i ++ ) {

						const mat = materials[ i ];
						if ( ! mat ) continue;

						for ( const key in mat ) {

							const val = mat[ key ];
							if ( val && val.isTexture && ! seenTextures.has( val ) ) {

								seenTextures.add( val );
								estimatedTextureBytes += this._estimateTextureBytes( val );

							}

						}

					}

				}

			} );

		}

		const snapshot = {
			geometries: mem.geometries || 0,
			textures: mem.textures || 0,
			programs: info.programs ? info.programs.length : 0,
			calls: render.calls || 0,
			triangles: render.triangles || 0,
			points: render.points || 0,
			lines: render.lines || 0,
			estimatedGeometryBytes,
			estimatedTextureBytes,
			estimatedTotalBytes: estimatedGeometryBytes + estimatedTextureBytes,
			warnings: []
		};

		snapshot.warnings = this.checkBudgets( snapshot );

		return snapshot;

	}

	/**
	 * Evaluates a snapshot against the configured budgets.
	 *
	 * @param {Object} snapshot - Snapshot returned by `capture()`.
	 * @return {string[]} Array of warning strings (empty if within budget).
	 */
	checkBudgets( snapshot ) {

		const warnings = [];

		if ( snapshot.geometries > this.budgets.maxGeometries ) {

			warnings.push( `Geometry count (${snapshot.geometries}) exceeded budget (${this.budgets.maxGeometries}).` );

		}

		if ( snapshot.textures > this.budgets.maxTextures ) {

			warnings.push( `Texture count (${snapshot.textures}) exceeded budget (${this.budgets.maxTextures}).` );

		}

		if ( snapshot.estimatedTotalBytes > this.budgets.maxEstimatedBytes ) {

			warnings.push( `Estimated memory (${snapshot.estimatedTotalBytes} B) exceeded budget (${this.budgets.maxEstimatedBytes} B).` );

		}

		return warnings;

	}

	_estimateGeometryBytes( geometry ) {

		let bytes = 0;
		const attributes = geometry.attributes || {};

		for ( const name in attributes ) {

			const attr = attributes[ name ];
			if ( attr && attr.array && attr.array.byteLength ) {

				bytes += attr.array.byteLength;

			}

		}

		if ( geometry.index && geometry.index.array && geometry.index.array.byteLength ) {

			bytes += geometry.index.array.byteLength;

		}

		return bytes;

	}

	_estimateTextureBytes( texture ) {

		const image = texture.image;
		if ( ! image || ! image.width || ! image.height ) return 0;

		const width = image.width;
		const height = image.height;
		// Approximate 4 bytes per pixel + ~33% mipmap overhead when mipmaps are enabled
		const mipFactor = texture.generateMipmaps !== false ? 1.33 : 1.0;
		return Math.round( width * height * 4 * mipFactor );

	}

}

export { MemoryProfiler };
