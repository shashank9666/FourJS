/**
 * Cluster/meshlet LOD streaming & shadow-LOD selection helper for
 * Nanite-style virtualized geometry and VSM integration.
 *
 * @three_import import { ClusterStreamer } from 'three/addons/utils/ClusterStreamer.js';
 */
class ClusterStreamer {

	/**
	 * Constructs a new cluster streamer.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.maxResidentClusters=512] - Maximum clusters resident in memory.
	 */
	constructor( options = {} ) {

		this.maxResidentClusters = options.maxResidentClusters !== undefined ? options.maxResidentClusters : 512;
		this._resident = new Map();
		this._frame = 0;

	}

	/**
	 * Selects the appropriate cluster LOD level based on screen-space error
	 * (projected radius / distance) and marks it resident.
	 *
	 * @param {string} clusterId - Cluster identifier.
	 * @param {number} distance - Distance from camera/light to cluster center.
	 * @param {number} [maxLod=5] - Maximum LOD index.
	 * @param {number} [errorScale=10] - Distance scale per LOD step.
	 * @return {number} Selected LOD level in `[0, maxLod]`.
	 */
	selectLod( clusterId, distance, maxLod = 5, errorScale = 10 ) {

		this._frame ++;
		const lod = Math.min( maxLod, Math.max( 0, Math.floor( distance / errorScale ) ) );

		if ( this._resident.size >= this.maxResidentClusters && ! this._resident.has( clusterId ) ) {

			const oldestKey = this._resident.keys().next().value;
			this._resident.delete( oldestKey );

		}

		this._resident.set( clusterId, { lod, lastUsed: this._frame } );
		return lod;

	}

	/**
	 * Returns number of resident clusters.
	 *
	 * @return {number}
	 */
	get residentCount() {

		return this._resident.size;

	}

}

export { ClusterStreamer };
