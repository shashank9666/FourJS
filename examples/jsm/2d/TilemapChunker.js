import {
	BufferGeometry,
	Float32BufferAttribute,
	Group,
	Mesh,
	MeshBasicMaterial
} from 'three';

/**
 * Splits a 2D tilemap into fixed-size mesh chunks and supports fast
 * viewport/camera-bounds culling.
 *
 * @three_import import { TilemapChunker } from 'three/addons/2d/TilemapChunker.js';
 */
class TilemapChunker extends Group {

	/**
	 * Constructs a new tilemap chunker.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.tileSize=1] - World size of a single square tile.
	 * @param {number} [options.chunkSize=16] - Number of tiles per chunk edge.
	 * @param {Material} [options.material] - Shared material for all tilemap chunks.
	 */
	constructor( options = {} ) {

		super();

		this.tileSize = options.tileSize !== undefined ? options.tileSize : 1;
		this.chunkSize = options.chunkSize !== undefined ? options.chunkSize : 16;
		this.material = options.material || new MeshBasicMaterial();
		this.chunks = [];

	}

	/**
	 * Builds chunk meshes from a 2D tile grid (row-major `tiles[y * cols + x]`).
	 * Values `<= 0` or `null`/`undefined` are treated as empty tiles.
	 *
	 * @param {Array<number>|Int32Array} tiles - Flat row-major tile IDs.
	 * @param {number} cols - Grid width in tiles.
	 * @param {number} rows - Grid height in tiles.
	 * @param {Function} [getUvRect] - Optional `(tileId) => { u0, v0, u1, v1 }`.
	 * @return {Mesh[]} Generated chunk meshes.
	 */
	build( tiles, cols, rows, getUvRect = null ) {

		this.clearChunks();

		const chunkSize = this.chunkSize;
		const tileSize = this.tileSize;
		const chunksX = Math.ceil( cols / chunkSize );
		const chunksY = Math.ceil( rows / chunkSize );

		for ( let cy = 0; cy < chunksY; cy ++ ) {

			for ( let cx = 0; cx < chunksX; cx ++ ) {

				const startX = cx * chunkSize;
				const startY = cy * chunkSize;
				const endX = Math.min( startX + chunkSize, cols );
				const endY = Math.min( startY + chunkSize, rows );

				const positions = [];
				const uvs = [];
				const indices = [];
				let vertOffset = 0;

				for ( let ty = startY; ty < endY; ty ++ ) {

					for ( let tx = startX; tx < endX; tx ++ ) {

						const tileId = tiles[ ty * cols + tx ];
						if ( tileId === undefined || tileId === null || tileId <= 0 ) continue;

						const x0 = tx * tileSize;
						const y0 = ty * tileSize;
						const x1 = x0 + tileSize;
						const y1 = y0 + tileSize;

						positions.push(
							x0, y0, 0,
							x1, y0, 0,
							x1, y1, 0,
							x0, y1, 0
						);

						const uv = getUvRect ? getUvRect( tileId ) : { u0: 0, v0: 0, u1: 1, v1: 1 };
						uvs.push(
							uv.u0, uv.v0,
							uv.u1, uv.v0,
							uv.u1, uv.v1,
							uv.u0, uv.v1
						);

						indices.push(
							vertOffset, vertOffset + 1, vertOffset + 2,
							vertOffset, vertOffset + 2, vertOffset + 3
						);

						vertOffset += 4;

					}

				}

				if ( vertOffset === 0 ) continue;

				const geometry = new BufferGeometry();
				geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
				geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
				geometry.setIndex( indices );
				geometry.computeBoundingSphere();

				const mesh = new Mesh( geometry, this.material );
				mesh.userData.bounds = {
					minX: startX * tileSize,
					minY: startY * tileSize,
					maxX: endX * tileSize,
					maxY: endY * tileSize
				};

				this.chunks.push( mesh );
				this.add( mesh );

			}

		}

		return this.chunks;

	}

	/**
	 * Toggles chunk visibility against a 2D world-space viewport rectangle.
	 *
	 * @param {number} minX - Minimum visible X.
	 * @param {number} minY - Minimum visible Y.
	 * @param {number} maxX - Maximum visible X.
	 * @param {number} maxY - Maximum visible Y.
	 * @return {number} Number of visible chunks.
	 */
	cullToBounds( minX, minY, maxX, maxY ) {

		let visibleCount = 0;

		for ( let i = 0; i < this.chunks.length; i ++ ) {

			const chunk = this.chunks[ i ];
			const b = chunk.userData.bounds;
			const intersects = b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY;

			chunk.visible = intersects;
			if ( intersects ) visibleCount ++;

		}

		return visibleCount;

	}

	/**
	 * Disposes all chunk geometries and removes them from the group.
	 */
	clearChunks() {

		for ( let i = 0; i < this.chunks.length; i ++ ) {

			this.chunks[ i ].geometry.dispose();
			this.remove( this.chunks[ i ] );

		}

		this.chunks.length = 0;

	}

}

export { TilemapChunker };
