import {
	Box3,
	DoubleSide,
	Group,
	Mesh,
	MeshBasicMaterial,
	OrthographicCamera,
	PlaneGeometry,
	Scene,
	Vector3,
	WebGLRenderTarget
} from 'three';

const _box = new Box3();
const _size = new Vector3();
const _center = new Vector3();

/**
 * Generates lightweight billboard or crossed-quad imposters from complex 3D
 * objects for distant `LOD` levels.
 *
 * @three_import import { ImposterGenerator } from 'three/addons/utils/ImposterGenerator.js';
 */
class ImposterGenerator {

	/**
	 * Creates a crossed-quad billboard imposter group sized to `object`'s
	 * world-space bounding box.
	 *
	 * @param {Object3D} object - Source 3D object or hierarchy.
	 * @param {Material} [material] - Optional material for the imposter quads.
	 * @return {Group} Group containing two orthogonal crossed planes.
	 */
	static createCrossedBillboard( object, material = null ) {

		_box.setFromObject( object );
		_box.getSize( _size );
		_box.getCenter( _center );

		const width = Math.max( _size.x, _size.z, 0.001 );
		const height = Math.max( _size.y, 0.001 );

		const geometry = new PlaneGeometry( width, height );
		const mat = material || new MeshBasicMaterial( {
			side: DoubleSide,
			transparent: true,
			alphaTest: 0.5
		} );

		const group = new Group();
		group.position.copy( _center );

		const planeA = new Mesh( geometry, mat );
		const planeB = new Mesh( geometry, mat );
		planeB.rotation.y = Math.PI * 0.5;

		group.add( planeA, planeB );
		return group;

	}

	/**
	 * Renders an orthographic snapshot of `object` into a `WebGLRenderTarget`
	 * and returns a single billboard `Mesh` using that texture.
	 *
	 * @param {Object} renderer - WebGLRenderer or WebGPURenderer.
	 * @param {Object3D} object - Source 3D object to bake.
	 * @param {number} [resolution=256] - Texture width/height in pixels.
	 * @return {{ mesh: Mesh, renderTarget: WebGLRenderTarget }}
	 */
	static bakeBillboard( renderer, object, resolution = 256 ) {

		_box.setFromObject( object );
		_box.getSize( _size );
		_box.getCenter( _center );

		const maxDim = Math.max( _size.x, _size.y, _size.z, 0.001 );
		const half = maxDim * 0.5;

		const camera = new OrthographicCamera( - half, half, half, - half, 0.01, maxDim * 4 );
		camera.position.set( _center.x, _center.y, _center.z + maxDim * 2 );
		camera.lookAt( _center );

		const tempScene = new Scene();
		const clone = object.clone();
		tempScene.add( clone );

		const renderTarget = new WebGLRenderTarget( resolution, resolution );
		const prevTarget = renderer.getRenderTarget();

		renderer.setRenderTarget( renderTarget );
		renderer.clear();
		renderer.render( tempScene, camera );
		renderer.setRenderTarget( prevTarget );

		const geometry = new PlaneGeometry( maxDim, maxDim );
		const material = new MeshBasicMaterial( {
			map: renderTarget.texture,
			transparent: true,
			alphaTest: 0.1,
			side: DoubleSide
		} );

		const mesh = new Mesh( geometry, material );
		mesh.position.copy( _center );

		return { mesh, renderTarget };

	}

}

export { ImposterGenerator };
