import {
	AdditiveBlending,
	Color,
	Frustum,
	Matrix4,
	MeshBasicMaterial
} from 'three';

const LOD_COLORS = [
	0x22c55e, // LOD 0 - green
	0x84cc16, // LOD 1 - lime
	0xeab308, // LOD 2 - yellow
	0xf97316, // LOD 3 - orange
	0xef4444, // LOD 4 - red
	0xa855f7  // LOD 5+ - purple
];

const _projScreenMatrix = new Matrix4();
const _frustum = new Frustum();

/**
 * Non-destructive debug view mode switcher for inspecting LOD levels,
 * translucent overdraw, estimated shader complexity, and frustum/occlusion state.
 *
 * @three_import import { DebugViewModes } from 'three/addons/utils/DebugViewModes.js';
 */
class DebugViewModes {

	/**
	 * Constructs a new debug view mode controller.
	 */
	constructor() {

		this.currentMode = 'none';
		this._savedMaterials = new WeakMap();
		this._savedVisibility = new WeakMap();
		this._lodMaterials = LOD_COLORS.map( ( hex ) => new MeshBasicMaterial( {
			color: hex,
			wireframe: true
		} ) );
		this._overdrawMaterial = new MeshBasicMaterial( {
			color: 0x1a0804,
			blending: AdditiveBlending,
			depthWrite: false,
			transparent: true
		} );
		this._occludedMaterial = new MeshBasicMaterial( {
			color: 0xff0055,
			wireframe: true
		} );
		this._complexityCache = new Map();

	}

	/**
	 * Applies a debug view mode (`'none'`, `'wireframe-lod'`, `'overdraw'`,
	 * `'shader-complexity'`, `'occluded'`) to a scene.
	 *
	 * @param {Object3D} scene - Root scene or object.
	 * @param {string} mode - Debug view mode name.
	 * @param {Camera} [camera] - Optional camera (used by `'occluded'` mode).
	 */
	apply( scene, mode, camera = null ) {

		if ( mode === 'none' ) {

			this.restore( scene );
			return;

		}

		this.restore( scene );
		this.currentMode = mode;

		if ( mode === 'occluded' && camera ) {

			camera.updateMatrixWorld();
			_projScreenMatrix.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse );
			_frustum.setFromProjectionMatrix( _projScreenMatrix );

		}

		scene.traverse( ( obj ) => {

			if ( ! obj.isMesh ) return;

			this._savedMaterials.set( obj, obj.material );

			if ( mode === 'wireframe-lod' ) {

				const lodLevel = this._getLodLevel( obj );
				obj.material = this._lodMaterials[ Math.min( lodLevel, this._lodMaterials.length - 1 ) ];

			} else if ( mode === 'overdraw' ) {

				obj.material = this._overdrawMaterial;

			} else if ( mode === 'shader-complexity' ) {

				const score = this._estimateShaderComplexity( obj.material );
				obj.material = this._getComplexityMaterial( score );

			} else if ( mode === 'occluded' ) {

				const isCulled = ! obj.visible || ( camera && obj.frustumCulled && ! _frustum.intersectsObject( obj ) );
				if ( isCulled ) {

					this._savedVisibility.set( obj, obj.visible );
					obj.visible = true;
					obj.material = this._occludedMaterial;

				}

			}

		} );

	}

	/**
	 * Restores original materials and visibility on all modified meshes.
	 *
	 * @param {Object3D} scene - Root scene or object.
	 */
	restore( scene ) {

		scene.traverse( ( obj ) => {

			if ( this._savedMaterials.has( obj ) ) {

				obj.material = this._savedMaterials.get( obj );
				this._savedMaterials.delete( obj );

			}

			if ( this._savedVisibility.has( obj ) ) {

				obj.visible = this._savedVisibility.get( obj );
				this._savedVisibility.delete( obj );

			}

		} );

		this.currentMode = 'none';

	}

	_getLodLevel( obj ) {

		if ( obj.parent && obj.parent.isLOD ) {

			const levels = obj.parent.levels;
			for ( let i = 0; i < levels.length; i ++ ) {

				if ( levels[ i ].object === obj ) return i;

			}

		}

		return 0;

	}

	_estimateShaderComplexity( material ) {

		const mat = Array.isArray( material ) ? material[ 0 ] : material;
		if ( ! mat ) return 0;

		let cost = 1;
		if ( mat.isMeshStandardMaterial ) cost += 2;
		if ( mat.isMeshPhysicalMaterial ) cost += 4;
		if ( mat.transparent ) cost += 2;
		if ( mat.alphaTest > 0 ) cost += 1;
		if ( mat.clearcoat > 0 ) cost += 2;
		if ( mat.transmission > 0 ) cost += 3;
		if ( mat.iridescence > 0 ) cost += 2;

		for ( const key in mat ) {

			if ( mat[ key ] && mat[ key ].isTexture ) cost += 1;

		}

		return Math.min( cost, 15 );

	}

	_getComplexityMaterial( score ) {

		if ( this._complexityCache.has( score ) ) {

			return this._complexityCache.get( score );

		}

		// Map complexity score [1..15] from green -> yellow -> red -> magenta
		const t = Math.max( 0, Math.min( 1, ( score - 1 ) / 14 ) );
		const color = new Color().setHSL( ( 1 - t ) * 0.33, 0.9, 0.5 );
		const mat = new MeshBasicMaterial( { color } );
		this._complexityCache.set( score, mat );
		return mat;

	}

	/**
	 * Disposes internal debug materials.
	 */
	dispose() {

		for ( let i = 0; i < this._lodMaterials.length; i ++ ) {

			this._lodMaterials[ i ].dispose();

		}

		this._overdrawMaterial.dispose();
		this._occludedMaterial.dispose();

		for ( const mat of this._complexityCache.values() ) {

			mat.dispose();

		}

		this._complexityCache.clear();

	}

}

export { DebugViewModes };
