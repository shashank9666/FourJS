/**
 * Shelf-based 2D texture atlas packer that packs named rectangles into a
 * single atlas page and computes normalized UV coordinates.
 *
 * @three_import import { TextureAtlas } from 'three/addons/2d/TextureAtlas.js';
 */
class TextureAtlas {

	/**
	 * Constructs a new texture atlas packer.
	 *
	 * @param {number} [width=1024] - Atlas width in pixels.
	 * @param {number} [height=1024] - Atlas height in pixels.
	 * @param {number} [padding=1] - Pixel padding between packed regions.
	 */
	constructor( width = 1024, height = 1024, padding = 1 ) {

		this.width = width;
		this.height = height;
		this.padding = padding;
		this.regions = new Map();

	}

	/**
	 * Packs an array of `{ id, width, height }` entries into the atlas.
	 *
	 * @param {Array<{ id: string, width: number, height: number }>} entries - Regions to pack.
	 * @return {{ packed: number, overflow: string[] }} Packing summary.
	 */
	pack( entries ) {

		this.regions.clear();

		const sorted = entries.slice().sort( ( a, b ) => b.height - a.height );
		const overflow = [];

		let cursorX = this.padding;
		let cursorY = this.padding;
		let shelfHeight = 0;

		for ( let i = 0; i < sorted.length; i ++ ) {

			const entry = sorted[ i ];
			const w = entry.width;
			const h = entry.height;

			if ( w + this.padding * 2 > this.width || h + this.padding * 2 > this.height ) {

				overflow.push( entry.id );
				continue;

			}

			if ( cursorX + w + this.padding > this.width ) {

				cursorX = this.padding;
				cursorY += shelfHeight + this.padding;
				shelfHeight = 0;

			}

			if ( cursorY + h + this.padding > this.height ) {

				overflow.push( entry.id );
				continue;

			}

			const u0 = cursorX / this.width;
			const u1 = ( cursorX + w ) / this.width;
			const v1 = 1 - cursorY / this.height;
			const v0 = 1 - ( cursorY + h ) / this.height;

			this.regions.set( entry.id, {
				id: entry.id,
				x: cursorX,
				y: cursorY,
				width: w,
				height: h,
				u0,
				v0,
				u1,
				v1,
				offsetX: u0,
				offsetY: v0,
				repeatX: w / this.width,
				repeatY: h / this.height
			} );

			cursorX += w + this.padding;
			if ( h > shelfHeight ) shelfHeight = h;

		}

		return {
			packed: this.regions.size,
			overflow
		};

	}

	/**
	 * Returns the packed region metadata for `id`, or `null` if not found.
	 *
	 * @param {string} id - Region identifier.
	 * @return {Object|null}
	 */
	getRegion( id ) {

		return this.regions.get( id ) || null;

	}

	/**
	 * Remaps a quad/plane `BufferGeometry`'s `uv` attribute to the packed region.
	 *
	 * @param {BufferGeometry} geometry - Geometry whose UVs are in `[0, 1]`.
	 * @param {string} id - Region identifier.
	 * @return {boolean} True if remapped.
	 */
	applyToGeometry( geometry, id ) {

		const region = this.regions.get( id );
		if ( ! region ) return false;

		const uv = geometry.getAttribute( 'uv' );
		if ( ! uv ) return false;

		for ( let i = 0; i < uv.count; i ++ ) {

			const u = region.u0 + uv.getX( i ) * region.repeatX;
			const v = region.v0 + uv.getY( i ) * region.repeatY;
			uv.setXY( i, u, v );

		}

		uv.needsUpdate = true;
		return true;

	}

}

export { TextureAtlas };
