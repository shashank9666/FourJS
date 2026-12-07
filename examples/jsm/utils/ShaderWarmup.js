/**
 * Precompiles shaders and pipelines for a scene (including optional hidden
 * objects and `LOD` levels) to avoid runtime hitching on first sight.
 *
 * @three_import import { ShaderWarmup } from 'three/addons/utils/ShaderWarmup.js';
 */
class ShaderWarmup {

	/**
	 * Compiles all materials/shaders in `scene` for `camera`.
	 *
	 * @param {Object} renderer - WebGLRenderer or WebGPURenderer.
	 * @param {Object3D} scene - Scene or root object to warm up.
	 * @param {Camera} camera - Camera used for compilation.
	 * @param {Object} [options={}] - Warm-up options.
	 * @param {boolean} [options.includeHidden=true] - Temporarily reveal hidden objects during compilation.
	 * @return {Promise<void>}
	 */
	static async warmup( renderer, scene, camera, options = {} ) {

		const includeHidden = options.includeHidden !== undefined ? options.includeHidden : true;
		const hiddenObjects = [];

		if ( includeHidden ) {

			scene.traverse( ( obj ) => {

				if ( obj.visible === false ) {

					hiddenObjects.push( obj );
					obj.visible = true;

				}

			} );

		}

		try {

			if ( typeof renderer.compileAsync === 'function' ) {

				await renderer.compileAsync( scene, camera );

			} else if ( typeof renderer.compile === 'function' ) {

				renderer.compile( scene, camera );

			}

		} finally {

			for ( let i = 0; i < hiddenObjects.length; i ++ ) {

				hiddenObjects[ i ].visible = false;

			}

		}

	}

}

export { ShaderWarmup };
