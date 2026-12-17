/**
 * Priority- and distance-sorted asynchronous asset streaming queue with
 * concurrency limits and cancellation support.
 *
 * @three_import import { AssetStreamer } from 'three/addons/utils/AssetStreamer.js';
 */
class AssetStreamer {

	/**
	 * Constructs a new asset streamer.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.maxConcurrent=4] - Maximum simultaneous loads.
	 */
	constructor( options = {} ) {

		this.maxConcurrent = options.maxConcurrent !== undefined ? options.maxConcurrent : 4;

		this._pending = [];
		this._active = new Map();
		this._completed = new Set();

	}

	/**
	 * Enqueues an asset load task.
	 *
	 * @param {string} id - Unique asset identifier.
	 * @param {Function} loaderFn - Async function `(signal) => Promise<*>` that loads the asset.
	 * @param {Object} [options={}] - Streaming options.
	 * @param {number} [options.priority=0] - Base priority (higher loads first).
	 * @param {Object} [options.position] - Optional `{ x, y, z }` world position for distance sorting.
	 * @param {number} [options.maxDistance=Infinity] - Optional max distance from camera to stream.
	 * @param {Function} [options.onLoad] - Callback invoked with loaded asset.
	 * @param {Function} [options.onError] - Callback invoked if loading fails.
	 * @return {boolean} False if already queued, active, or completed.
	 */
	enqueue( id, loaderFn, options = {} ) {

		if ( this._completed.has( id ) || this._active.has( id ) ) return false;
		if ( this._pending.some( ( item ) => item.id === id ) ) return false;

		this._pending.push( {
			id,
			loaderFn,
			priority: options.priority !== undefined ? options.priority : 0,
			position: options.position || null,
			maxDistance: options.maxDistance !== undefined ? options.maxDistance : Infinity,
			onLoad: options.onLoad || null,
			onError: options.onError || null,
			score: options.priority !== undefined ? options.priority : 0
		} );

		return true;

	}

	/**
	 * Re-prioritizes pending tasks based on `cameraPosition` and starts loads
	 * up to `maxConcurrent`.
	 *
	 * @param {Object} [cameraPosition] - Optional `{ x, y, z }` camera coordinates.
	 */
	update( cameraPosition = null ) {

		if ( this._pending.length === 0 ) return;

		for ( let i = 0; i < this._pending.length; i ++ ) {

			const item = this._pending[ i ];
			let distancePenalty = 0;

			if ( cameraPosition && item.position ) {

				const dx = item.position.x - cameraPosition.x;
				const dy = item.position.y - cameraPosition.y;
				const dz = item.position.z - cameraPosition.z;
				const dist = Math.sqrt( dx * dx + dy * dy + dz * dz );

				if ( dist > item.maxDistance ) {

					item.score = - Infinity;
					continue;

				}

				distancePenalty = dist * 0.01;

			}

			item.score = item.priority - distancePenalty;

		}

		// Highest score at the end so pop() is O(1)
		this._pending.sort( ( a, b ) => a.score - b.score );

		while ( this._active.size < this.maxConcurrent && this._pending.length > 0 ) {

			const top = this._pending[ this._pending.length - 1 ];
			if ( top.score === - Infinity ) break;

			this._pending.pop();
			this._startItem( top );

		}

	}

	_startItem( item ) {

		const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
		this._active.set( item.id, { item, controller } );

		Promise.resolve()
			.then( () => item.loaderFn( controller ? controller.signal : undefined ) )
			.then( ( result ) => {

				if ( ! this._active.has( item.id ) ) return;

				this._active.delete( item.id );
				this._completed.add( item.id );
				if ( item.onLoad ) item.onLoad( result );

			} )
			.catch( ( err ) => {

				if ( ! this._active.has( item.id ) ) return;

				this._active.delete( item.id );
				if ( item.onError ) item.onError( err );

			} );

	}

	/**
	 * Cancels a pending or active load task.
	 *
	 * @param {string} id - Asset identifier.
	 * @return {boolean} True if found and cancelled.
	 */
	cancel( id ) {

		const idx = this._pending.findIndex( ( item ) => item.id === id );
		if ( idx !== - 1 ) {

			this._pending.splice( idx, 1 );
			return true;

		}

		const active = this._active.get( id );
		if ( active ) {

			if ( active.controller ) active.controller.abort();
			this._active.delete( id );
			return true;

		}

		return false;

	}

	/**
	 * Cancels all pending and active tasks and resets completed tracking.
	 */
	clear() {

		this._pending.length = 0;

		for ( const active of this._active.values() ) {

			if ( active.controller ) active.controller.abort();

		}

		this._active.clear();
		this._completed.clear();

	}

	/**
	 * Returns current queue statistics.
	 *
	 * @return {{ pending: number, active: number, completed: number }}
	 */
	getStats() {

		return {
			pending: this._pending.length,
			active: this._active.size,
			completed: this._completed.size
		};

	}

}

export { AssetStreamer };
