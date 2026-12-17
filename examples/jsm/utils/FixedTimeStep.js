/**
 * Accumulator-based fixed-timestep loop helper for decoupling deterministic
 * physics and gameplay updates from variable render frame rates.
 *
 * @three_import import { FixedTimeStep } from 'three/addons/utils/FixedTimeStep.js';
 */
class FixedTimeStep {

	/**
	 * Constructs a new fixed-timestep helper.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.fixedDelta=1/60] - Fixed simulation step in seconds.
	 * @param {number} [options.maxSubSteps=5] - Maximum fixed steps per frame to avoid spiral of death.
	 * @param {number} [options.maxFrameDelta=0.25] - Maximum clamped incoming frame delta in seconds.
	 */
	constructor( options = {} ) {

		this.fixedDelta = options.fixedDelta !== undefined ? options.fixedDelta : 1 / 60;
		this.maxSubSteps = options.maxSubSteps !== undefined ? options.maxSubSteps : 5;
		this.maxFrameDelta = options.maxFrameDelta !== undefined ? options.maxFrameDelta : 0.25;

		this.accumulator = 0;
		this.alpha = 0;
		this.totalFixedSteps = 0;

	}

	/**
	 * Advances the simulation accumulator by `delta` seconds, invoking `onFixedUpdate(fixedDelta)`
	 * zero or more times and `onRender(alpha)` once if provided.
	 *
	 * @param {number} delta - Elapsed frame time in seconds.
	 * @param {Function} [onFixedUpdate] - Callback invoked for each fixed simulation step.
	 * @param {Function} [onRender] - Callback invoked with interpolation factor `alpha` in `[0, 1)`.
	 * @return {{ steps: number, alpha: number }} Number of fixed steps executed and interpolation alpha.
	 */
	step( delta, onFixedUpdate, onRender ) {

		const clampedDelta = Math.max( 0, Math.min( delta, this.maxFrameDelta ) );
		this.accumulator += clampedDelta;

		let steps = 0;

		while ( this.accumulator >= this.fixedDelta && steps < this.maxSubSteps ) {

			if ( onFixedUpdate ) onFixedUpdate( this.fixedDelta );

			this.accumulator -= this.fixedDelta;
			steps ++;
			this.totalFixedSteps ++;

		}

		// Discard excess accumulated time if we hit maxSubSteps
		if ( steps === this.maxSubSteps && this.accumulator >= this.fixedDelta ) {

			this.accumulator %= this.fixedDelta;

		}

		this.alpha = this.fixedDelta > 0 ? this.accumulator / this.fixedDelta : 0;

		if ( onRender ) onRender( this.alpha );

		return { steps, alpha: this.alpha };

	}

	/**
	 * Resets the accumulator and step counters.
	 */
	reset() {

		this.accumulator = 0;
		this.alpha = 0;
		this.totalFixedSteps = 0;

	}

}

export { FixedTimeStep };
