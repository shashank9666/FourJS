/**
 * Generic object pool for reusing frequently spawned and destroyed objects
 * (projectiles, particles, entities) to minimize allocations and GC pressure.
 *
 * @three_import import { ObjectPool } from 'three/addons/utils/ObjectPool.js';
 */
class ObjectPool {

	/**
	 * Constructs a new object pool.
	 *
	 * @param {Function} factory - Function returning a new object instance.
	 * @param {Object} [options={}] - Configuration options.
	 * @param {Function} [options.reset] - Optional callback `(obj) => void` called on release.
	 * @param {number} [options.initialSize=0] - Number of objects to pre-allocate immediately.
	 * @param {number} [options.maxSize=Infinity] - Maximum number of idle objects retained in the pool.
	 */
	constructor( factory, options = {} ) {

		this._factory = factory;
		this._reset = options.reset || null;
		this._maxSize = options.maxSize !== undefined ? options.maxSize : Infinity;

		this._free = [];
		this._active = new Set();

		if ( options.initialSize > 0 ) {

			this.prewarm( options.initialSize );

		}

	}

	/**
	 * Pre-allocates `count` idle instances into the pool.
	 *
	 * @param {number} count - Target number of idle instances to ensure.
	 */
	prewarm( count ) {

		while ( this._free.length < count && this.totalCount < this._maxSize ) {

			this._free.push( this._factory() );

		}

	}

	/**
	 * Acquires an instance from the pool, or creates one if the pool is empty.
	 *
	 * @return {*} An object instance.
	 */
	acquire() {

		const obj = this._free.length > 0 ? this._free.pop() : this._factory();
		this._active.add( obj );
		return obj;

	}

	/**
	 * Returns an active instance back to the pool.
	 *
	 * @param {*} obj - The object to release.
	 * @return {boolean} True if the object was active and released.
	 */
	release( obj ) {

		if ( ! this._active.has( obj ) ) return false;

		this._active.delete( obj );

		if ( this._reset ) this._reset( obj );

		if ( this._free.length < this._maxSize ) {

			this._free.push( obj );

		}

		return true;

	}

	/**
	 * Releases all currently active instances back into the pool.
	 */
	releaseAll() {

		for ( const obj of this._active ) {

			if ( this._reset ) this._reset( obj );

			if ( this._free.length < this._maxSize ) {

				this._free.push( obj );

			}

		}

		this._active.clear();

	}

	/**
	 * Clears both active and idle references from the pool.
	 */
	clear() {

		this._free.length = 0;
		this._active.clear();

	}

	/**
	 * Number of idle objects available in the pool.
	 *
	 * @return {number}
	 */
	get available() {

		return this._free.length;

	}

	/**
	 * Number of currently active (acquired) objects.
	 *
	 * @return {number}
	 */
	get activeCount() {

		return this._active.size;

	}

	/**
	 * Total number of tracked objects (active + available).
	 *
	 * @return {number}
	 */
	get totalCount() {

		return this._free.length + this._active.size;

	}

}

export { ObjectPool };
