import {
	Color,
	DynamicDrawUsage,
	InstancedMesh,
	Matrix4,
	MeshBasicMaterial,
	PlaneGeometry,
	Quaternion,
	Vector3
} from 'three';

const _pos = new Vector3();
const _quat = new Quaternion();
const _scale = new Vector3();
const _axisZ = new Vector3( 0, 0, 1 );
const _mat = new Matrix4();
const _color = new Color();

/**
 * High-throughput 2D sprite batcher backed by `InstancedMesh` so thousands
 * of 2D sprites sharing a material/atlas render in a single draw call.
 *
 * @three_import import { SpriteBatcher } from 'three/addons/2d/SpriteBatcher.js';
 */
class SpriteBatcher extends InstancedMesh {

	/**
	 * Constructs a new 2D sprite batcher.
	 *
	 * @param {number} [maxSprites=1024] - Maximum sprites per batch.
	 * @param {Material} [material] - Optional material (defaults to `MeshBasicMaterial`).
	 */
	constructor( maxSprites = 1024, material = null ) {

		const geometry = new PlaneGeometry( 1, 1 );
		const mat = material || new MeshBasicMaterial( { transparent: true } );

		super( geometry, mat, maxSprites );

		this.maxSprites = maxSprites;
		this.count = 0;
		this.frustumCulled = false;
		this.instanceMatrix.setUsage( DynamicDrawUsage );

	}

	/**
	 * Begins a new batch frame, resetting the active sprite count to zero.
	 */
	begin() {

		this.count = 0;

	}

	/**
	 * Appends a 2D sprite to the batch.
	 *
	 * @param {number} x - World X position.
	 * @param {number} y - World Y position.
	 * @param {number} [width=1] - Sprite width.
	 * @param {number} [height=1] - Sprite height.
	 * @param {number} [rotation=0] - Z-axis rotation in radians.
	 * @param {number|Color} [color=0xffffff] - Optional tint color.
	 * @param {number} [z=0] - Optional Z depth.
	 * @return {number} Sprite index in the batch, or `-1` if full.
	 */
	push( x, y, width = 1, height = 1, rotation = 0, color = 0xffffff, z = 0 ) {

		if ( this.count >= this.maxSprites ) return - 1;

		const idx = this.count ++;

		_pos.set( x, y, z );
		_quat.setFromAxisAngle( _axisZ, rotation );
		_scale.set( width, height, 1 );
		_mat.compose( _pos, _quat, _scale );

		this.setMatrixAt( idx, _mat );

		if ( color !== undefined ) {

			_color.set( color );
			this.setColorAt( idx, _color );

		}

		return idx;

	}

	/**
	 * Commits all pushed sprite transforms and colors to GPU buffers.
	 */
	end() {

		this.instanceMatrix.needsUpdate = true;
		if ( this.instanceColor ) this.instanceColor.needsUpdate = true;

	}

	/**
	 * Disposes internal geometry and material resources.
	 */
	dispose() {

		this.geometry.dispose();
		if ( this.material && typeof this.material.dispose === 'function' ) {

			this.material.dispose();

		}

		super.dispose();

	}

}

export { SpriteBatcher };
