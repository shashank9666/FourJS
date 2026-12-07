/**
 * Frame-time-driven dynamic resolution scaling controller for WebGL and WebGPU
 * renderers, mirroring native `DynamicResolutionController` behavior.
 *
 * @three_import import { DynamicResolution } from 'three/addons/utils/DynamicResolution.js';
 */
class DynamicResolution {

	/**
	 * Constructs a new dynamic resolution controller.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.targetFps=60] - Target frame rate.
	 * @param {number} [options.minScale=0.5] - Minimum resolution scale factor.
	 * @param {number} [options.maxScale=1.0] - Maximum resolution scale factor.
	 * @param {number} [options.stepDown=0.05] - Scale decrement when over frame budget.
	 * @param {number} [options.stepUp=0.025] - Scale increment when comfortably under budget.
	 * @param {number} [options.historySize=15] - Rolling frame-time window size.
	 * @param {number} [options.basePixelRatio=1] - Host device pixel ratio baseline.
	 */
	constructor( options = {} ) {

		this.targetFps = options.targetFps !== undefined ? options.targetFps : 60;
		this.minScale = options.minScale !== undefined ? options.minScale : 0.5;
		this.maxScale = options.maxScale !== undefined ? options.maxScale : 1.0;
		this.stepDown = options.stepDown !== undefined ? options.stepDown : 0.05;
		this.stepUp = options.stepUp !== undefined ? options.stepUp : 0.025;
		this.historySize = options.historySize !== undefined ? options.historySize : 15;
		this.basePixelRatio = options.basePixelRatio !== undefined
			? options.basePixelRatio
			: ( typeof window !== 'undefined' ? window.devicePixelRatio : 1 );

		this.currentScale = this.maxScale;
		this._samples = [];
		this._cooldown = 0;

	}

	/**
	 * Records a frame duration in milliseconds and updates `currentScale`.
	 * If `renderer` is provided, applies `renderer.setPixelRatio(basePixelRatio * currentScale)`
	 * whenever the scale changes.
	 *
	 * @param {number} frameTimeMs - Elapsed frame time in milliseconds.
	 * @param {Object} [renderer=null] - Optional renderer with `setPixelRatio()`.
	 * @return {number} Updated resolution scale in `[minScale, maxScale]`.
	 */
	update( frameTimeMs, renderer = null ) {

		this._samples.push( frameTimeMs );
		if ( this._samples.length > this.historySize ) {

			this._samples.shift();

		}

		if ( this._cooldown > 0 ) {

			this._cooldown --;
			return this.currentScale;

		}

		if ( this._samples.length < Math.min( 5, this.historySize ) ) {

			return this.currentScale;

		}

		let sum = 0;
		for ( let i = 0; i < this._samples.length; i ++ ) {

			sum += this._samples[ i ];

		}

		const avgMs = sum / this._samples.length;
		const budgetMs = 1000 / this.targetFps;
		const prevScale = this.currentScale;

		// Hysteresis band: >105% of budget scales down, <85% scales up
		if ( avgMs > budgetMs * 1.05 ) {

			this.currentScale = Math.max( this.minScale, this.currentScale - this.stepDown );
			this._cooldown = 5;

		} else if ( avgMs < budgetMs * 0.85 ) {

			this.currentScale = Math.min( this.maxScale, this.currentScale + this.stepUp );
			this._cooldown = 10;

		}

		if ( renderer && prevScale !== this.currentScale && typeof renderer.setPixelRatio === 'function' ) {

			renderer.setPixelRatio( this.basePixelRatio * this.currentScale );

		}

		return this.currentScale;

	}

	/**
	 * Resets sample history and restores `currentScale` to `maxScale`.
	 *
	 * @param {Object} [renderer=null] - Optional renderer to reset pixel ratio on.
	 */
	reset( renderer = null ) {

		this._samples.length = 0;
		this._cooldown = 0;
		this.currentScale = this.maxScale;

		if ( renderer && typeof renderer.setPixelRatio === 'function' ) {

			renderer.setPixelRatio( this.basePixelRatio * this.currentScale );

		}

	}

}

export { DynamicResolution };
