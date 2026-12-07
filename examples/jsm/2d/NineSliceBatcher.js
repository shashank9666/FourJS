import {
	BufferGeometry,
	Float32BufferAttribute,
	Mesh,
	MeshBasicMaterial
} from 'three';

/**
 * Batches multiple resizable 9-slice UI panels into a single `Mesh` draw call.
 *
 * @three_import import { NineSliceBatcher } from 'three/addons/2d/NineSliceBatcher.js';
 */
class NineSliceBatcher extends Mesh {

	/**
	 * Constructs a new 9-slice UI batcher.
	 *
	 * @param {Material} [material] - Shared UI material.
	 */
	constructor( material = null ) {

		super( new BufferGeometry(), material || new MeshBasicMaterial( { transparent: true } ) );

		this._panels = [];

	}

	/**
	 * Clears queued panels for the next batch rebuild.
	 */
	begin() {

		this._panels.length = 0;

	}

	/**
	 * Adds a 9-slice panel to the batch.
	 *
	 * @param {Object} panel - Panel specification.
	 * @param {number} panel.x - Center or bottom-left X (bottom-left origin).
	 * @param {number} panel.y - Bottom-left Y.
	 * @param {number} panel.width - Total panel width.
	 * @param {number} panel.height - Total panel height.
	 * @param {number} [panel.border=16] - Uniform border size in world/UI units.
	 * @param {number} [panel.uvBorder=0.25] - Normalized UV border inset in `[0, 0.5)`.
	 * @param {number} [panel.z=0] - Z depth.
	 */
	push( panel ) {

		this._panels.push( panel );

	}

	/**
	 * Rebuilds the batched `BufferGeometry` from all pushed 9-slice panels.
	 */
	end() {

		const count = this._panels.length;
		const positions = new Float32Array( count * 16 * 3 );
		const uvs = new Float32Array( count * 16 * 2 );
		const indices = new Uint32Array( count * 9 * 6 );

		let pOffset = 0;
		let uOffset = 0;
		let iOffset = 0;

		for ( let p = 0; p < count; p ++ ) {

			const panel = this._panels[ p ];
			const x = panel.x;
			const y = panel.y;
			const z = panel.z !== undefined ? panel.z : 0;
			const w = panel.width;
			const h = panel.height;
			const b = Math.min( panel.border !== undefined ? panel.border : 16, w * 0.5, h * 0.5 );
			const uvb = panel.uvBorder !== undefined ? panel.uvBorder : 0.25;

			const xs = [ x, x + b, x + w - b, x + w ];
			const ys = [ y, y + b, y + h - b, y + h ];
			const us = [ 0, uvb, 1 - uvb, 1 ];
			const vs = [ 0, uvb, 1 - uvb, 1 ];

			const baseVertex = p * 16;

			for ( let row = 0; row < 4; row ++ ) {

				for ( let col = 0; col < 4; col ++ ) {

					positions[ pOffset ++ ] = xs[ col ];
					positions[ pOffset ++ ] = ys[ row ];
					positions[ pOffset ++ ] = z;

					uvs[ uOffset ++ ] = us[ col ];
					uvs[ uOffset ++ ] = vs[ row ];

				}

			}

			for ( let row = 0; row < 3; row ++ ) {

				for ( let col = 0; col < 3; col ++ ) {

					const a = baseVertex + row * 4 + col;
					const bIdx = a + 1;
					const c = a + 4;
					const d = c + 1;

					indices[ iOffset ++ ] = a;
					indices[ iOffset ++ ] = bIdx;
					indices[ iOffset ++ ] = d;
					indices[ iOffset ++ ] = a;
					indices[ iOffset ++ ] = d;
					indices[ iOffset ++ ] = c;

				}

			}

		}

		this.geometry.dispose();
		const geometry = new BufferGeometry();
		geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
		geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
		geometry.setIndex( Array.from( indices ) );
		geometry.computeBoundingSphere();

		this.geometry = geometry;

	}

	/**
	 * Disposes internal geometry and material resources.
	 */
	dispose() {

		this.geometry.dispose();
		if ( this.material && typeof this.material.dispose === 'function' ) {

			this.material.dispose();

		}

	}

}

export { NineSliceBatcher };
