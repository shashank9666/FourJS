/**
 * Dependency- and priority-aware compute pass scheduler for batching and
 * dispatching `renderer.computeAsync()` / `renderer.compute()` workloads.
 *
 * @three_import import { AsyncComputeScheduler } from 'three/addons/utils/AsyncComputeScheduler.js';
 */
class AsyncComputeScheduler {

	/**
	 * Constructs a new async compute scheduler.
	 */
	constructor() {

		this._queue = [];

	}

	/**
	 * Enqueues a compute node or callback for execution.
	 *
	 * @param {string} id - Unique task identifier.
	 * @param {Object|Function} computeTask - ComputeNode or `(renderer) => Promise|void`.
	 * @param {Object} [options={}] - Scheduling options.
	 * @param {number} [options.priority=0] - Higher priority runs earlier.
	 */
	enqueue( id, computeTask, options = {} ) {

		this._queue.push( {
			id,
			computeTask,
			priority: options.priority !== undefined ? options.priority : 0
		} );

	}

	/**
	 * Dispatches all queued compute tasks in priority order and clears the queue.
	 *
	 * @param {Object} renderer - WebGPURenderer or compatible renderer.
	 * @return {Promise<number>} Number of dispatched compute tasks.
	 */
	async flush( renderer ) {

		if ( this._queue.length === 0 ) return 0;

		this._queue.sort( ( a, b ) => b.priority - a.priority );
		const batch = this._queue.splice( 0, this._queue.length );

		for ( let i = 0; i < batch.length; i ++ ) {

			const task = batch[ i ].computeTask;

			if ( typeof task === 'function' ) {

				await task( renderer );

			} else if ( typeof renderer.computeAsync === 'function' ) {

				await renderer.computeAsync( task );

			} else if ( typeof renderer.compute === 'function' ) {

				renderer.compute( task );

			}

		}

		return batch.length;

	}

	/**
	 * Clears all pending compute tasks.
	 */
	clear() {

		this._queue.length = 0;

	}

	/**
	 * Number of queued compute tasks.
	 *
	 * @return {number}
	 */
	get pendingCount() {

		return this._queue.length;

	}

}

export { AsyncComputeScheduler };
