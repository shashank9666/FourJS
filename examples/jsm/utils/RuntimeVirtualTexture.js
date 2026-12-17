/**
 * Page-table and LRU physical tile-cache manager for Runtime Virtual Texturing (RVT),
 * streaming terrain and decal textures into a fixed physical page pool.
 *
 * @three_import import { RuntimeVirtualTexture } from 'three/addons/utils/RuntimeVirtualTexture.js';
 */
class RuntimeVirtualTexture {

	/**
	 * Constructs a new RVT page-table & tile cache.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.virtualSize=4096] - Virtual texture dimension in texels.
	 * @param {number} [options.pageSize=128] - Single page dimension in texels.
	 * @param {number} [options.physicalPages=64] - Maximum resident physical pages.
	 */
	constructor( options = {} ) {

		this.virtualSize = options.virtualSize !== undefined ? options.virtualSize : 4096;
		this.pageSize = options.pageSize !== undefined ? options.pageSize : 128;
		this.physicalPages = options.physicalPages !== undefined ? options.physicalPages : 64;

		this.pagesPerAxis = Math.max( 1, Math.floor( this.virtualSize / this.pageSize ) );
		this._resident = new Map(); // key -> { key, pageX, pageY, mip, slot, lastUsed }
		this._freeSlots = [];
		for ( let i = this.physicalPages - 1; i >= 0; i -- ) {

			this._freeSlots.push( i );

		}

		this._frame = 0;
		this.hits = 0;
		this.misses = 0;
		this.evictions = 0;

	}

	/**
	 * Advances the internal frame counter for LRU tracking.
	 */
	beginFrame() {

		this._frame ++;

	}

	/**
	 * Requests a virtual page `(pageX, pageY, mip)` and returns its physical
	 * cache slot, evicting the least-recently-used page if the pool is full.
	 *
	 * @param {number} pageX - Page X coordinate.
	 * @param {number} pageY - Page Y coordinate.
	 * @param {number} [mip=0] - Mip level.
	 * @return {{ key: string, slot: number, hit: boolean }}
	 */
	requestPage( pageX, pageY, mip = 0 ) {

		const key = `${mip}:${pageX}:${pageY}`;
		const existing = this._resident.get( key );

		if ( existing ) {

			existing.lastUsed = this._frame;
			this.hits ++;
			return { key, slot: existing.slot, hit: true };

		}

		this.misses ++;

		let slot;
		if ( this._freeSlots.length > 0 ) {

			slot = this._freeSlots.pop();

		} else {

			slot = this._evictLRU();

		}

		this._resident.set( key, {
			key,
			pageX,
			pageY,
			mip,
			slot,
			lastUsed: this._frame
		} );

		return { key, slot, hit: false };

	}

	_evictLRU() {

		let oldestKey = null;
		let oldestFrame = Infinity;

		for ( const entry of this._resident.values() ) {

			if ( entry.lastUsed < oldestFrame ) {

				oldestFrame = entry.lastUsed;
				oldestKey = entry.key;

			}

		}

		const evicted = this._resident.get( oldestKey );
		this._resident.delete( oldestKey );
		this.evictions ++;
		return evicted.slot;

	}

	/**
	 * Invalidates all resident pages and resets the free-slot pool.
	 */
	invalidateAll() {

		this._resident.clear();
		this._freeSlots.length = 0;
		for ( let i = this.physicalPages - 1; i >= 0; i -- ) {

			this._freeSlots.push( i );

		}

	}

	/**
	 * Returns cache residency and hit/miss statistics.
	 *
	 * @return {{ resident: number, capacity: number, hits: number, misses: number, evictions: number }}
	 */
	getStats() {

		return {
			resident: this._resident.size,
			capacity: this.physicalPages,
			hits: this.hits,
			misses: this.misses,
			evictions: this.evictions
		};

	}

}

export { RuntimeVirtualTexture };
