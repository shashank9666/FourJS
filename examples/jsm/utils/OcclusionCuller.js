import {
	Box3,
	Frustum,
	Matrix4,
	Vector3
} from 'three';

const _box = new Box3();
const _projScreenMatrix = new Matrix4();
const _frustum = new Frustum();
const _corner = new Vector3();

/**
 * Software coarse depth-buffer occlusion culler with visibility blockers
 * for WebGL and WebGPU scenes without GPU readback stalls.
 *
 * @three_import import { OcclusionCuller } from 'three/addons/utils/OcclusionCuller.js';
 */
class OcclusionCuller {

	/**
	 * Constructs a new occlusion culler.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.gridWidth=64] - Coarse depth buffer width in cells.
	 * @param {number} [options.gridHeight=32] - Coarse depth buffer height in cells.
	 */
	constructor( options = {} ) {

		this.gridWidth = options.gridWidth !== undefined ? options.gridWidth : 64;
		this.gridHeight = options.gridHeight !== undefined ? options.gridHeight : 32;

		this._depthGrid = new Float32Array( this.gridWidth * this.gridHeight );
		this._blockers = new Set();
		this._culledObjects = new WeakSet();

	}

	/**
	 * Registers an opaque object as an occlusion blocker.
	 *
	 * @param {Object3D} object - Blocker mesh or group.
	 */
	addBlocker( object ) {

		this._blockers.add( object );

	}

	/**
	 * Unregisters an occlusion blocker.
	 *
	 * @param {Object3D} object - Blocker mesh or group.
	 */
	removeBlocker( object ) {

		this._blockers.delete( object );

	}

	/**
	 * Rasterizes registered blockers into the coarse depth grid and culls
	 * occluded meshes in `scene` for `camera`.
	 *
	 * @param {Object3D} scene - Scene or root object to cull.
	 * @param {Camera} camera - Active camera.
	 * @return {{ total: number, visible: number, culled: number }} Culling stats.
	 */
	cull( scene, camera ) {

		camera.updateMatrixWorld();
		_projScreenMatrix.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse );
		_frustum.setFromProjectionMatrix( _projScreenMatrix );

		this._depthGrid.fill( 1.0 );

		for ( const blocker of this._blockers ) {

			if ( ! blocker.visible ) continue;
			this._rasterizeBlocker( blocker );

		}

		let total = 0;
		let visible = 0;
		let culled = 0;

		scene.traverse( ( obj ) => {

			if ( ! obj.isMesh ) return;
			if ( this._blockers.has( obj ) ) {

				total ++;
				visible ++;
				return;

			}

			total ++;

			// Restore previously culled objects before re-testing
			if ( this._culledObjects.has( obj ) ) {

				obj.visible = true;
				this._culledObjects.delete( obj );

			}

			if ( ! obj.visible ) return;

			if ( ! _frustum.intersectsObject( obj ) ) {

				obj.visible = false;
				this._culledObjects.add( obj );
				culled ++;
				return;

			}

			if ( this._isOccluded( obj ) ) {

				obj.visible = false;
				this._culledObjects.add( obj );
				culled ++;

			} else {

				visible ++;

			}

		} );

		return { total, visible, culled };

	}

	_projectBox( obj ) {

		_box.setFromObject( obj );
		if ( _box.isEmpty() ) return null;

		let minX = Infinity;
		let maxX = - Infinity;
		let minY = Infinity;
		let maxY = - Infinity;
		let minZ = Infinity;
		let maxZ = - Infinity;

		const min = _box.min;
		const max = _box.max;

		for ( let i = 0; i < 8; i ++ ) {

			_corner.set(
				( i & 1 ) ? max.x : min.x,
				( i & 2 ) ? max.y : min.y,
				( i & 4 ) ? max.z : min.z
			).applyMatrix4( _projScreenMatrix );

			if ( _corner.x < minX ) minX = _corner.x;
			if ( _corner.x > maxX ) maxX = _corner.x;
			if ( _corner.y < minY ) minY = _corner.y;
			if ( _corner.y > maxY ) maxY = _corner.y;
			if ( _corner.z < minZ ) minZ = _corner.z;
			if ( _corner.z > maxZ ) maxZ = _corner.z;

		}

		// Clamp to NDC [-1, 1]
		const x0 = Math.max( 0, Math.floor( ( minX * 0.5 + 0.5 ) * this.gridWidth ) );
		const x1 = Math.min( this.gridWidth - 1, Math.floor( ( maxX * 0.5 + 0.5 ) * this.gridWidth ) );
		const y0 = Math.max( 0, Math.floor( ( minY * 0.5 + 0.5 ) * this.gridHeight ) );
		const y1 = Math.min( this.gridHeight - 1, Math.floor( ( maxY * 0.5 + 0.5 ) * this.gridHeight ) );

		if ( x0 > x1 || y0 > y1 || maxZ < - 1 || minZ > 1 ) return null;

		return { x0, x1, y0, y1, minZ, maxZ };

	}

	_rasterizeBlocker( blocker ) {

		const rect = this._projectBox( blocker );
		if ( ! rect ) return;

		// Conservative blocker depth = farthest face of the blocker's projected AABB
		const depth = Math.max( 0, Math.min( 1, rect.maxZ * 0.5 + 0.5 ) );

		for ( let y = rect.y0; y <= rect.y1; y ++ ) {

			const row = y * this.gridWidth;
			for ( let x = rect.x0; x <= rect.x1; x ++ ) {

				if ( depth < this._depthGrid[ row + x ] ) {

					this._depthGrid[ row + x ] = depth;

				}

			}

		}

	}

	_isOccluded( obj ) {

		const rect = this._projectBox( obj );
		if ( ! rect ) return false;

		const nearestDepth = Math.max( 0, Math.min( 1, rect.minZ * 0.5 + 0.5 ) );

		for ( let y = rect.y0; y <= rect.y1; y ++ ) {

			const row = y * this.gridWidth;
			for ( let x = rect.x0; x <= rect.x1; x ++ ) {

				if ( nearestDepth <= this._depthGrid[ row + x ] ) {

					return false;

				}

			}

		}

		return true;

	}

}

export { OcclusionCuller };
