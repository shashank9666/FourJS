/**
 * GPU-timing driven dynamic resolution controller.
 *
 * Deliberately does not react to a single noisy timing sample:
 *   - GPU, CPU and frame times are exponentially smoothed.
 *   - CPU and GPU bottlenecks are classified separately.
 *   - A hysteresis dead zone and a cooldown prevent oscillation.
 *
 * @example
 * const controller = new DynamicResolutionController( { targetFrameTime: 10 } );
 * const scale = controller.update( gpuMs, cpuMs, frameMs );
 */

class DynamicResolutionController {

	constructor( parameters = {} ) {

		this.targetFrameTime = parameters.targetFrameTime ?? 16.67;
		this.minScale = parameters.minScale ?? 0.5;
		this.maxScale = parameters.maxScale ?? 1.0;
		this.step = parameters.step ?? 0.05;
		this.hysteresis = parameters.hysteresis ?? 0.75;
		this.emaAlpha = parameters.emaAlpha ?? 0.2;
		this.cooldownFrames = parameters.cooldownFrames ?? 8;

		this.scale = parameters.initialScale ?? this.maxScale;
		this.gpuEma = 0;
		this.cpuEma = 0;
		this.frameEma = 0;
		this.cooldown = 0;
		this.bottleneck = 'balanced';
		this.frameCount = 0;

	}

	/**
	 * Advances the controller one frame and returns the resolution scale to use.
	 *
	 * @param {number} gpuMs - Smoothed-source GPU timestamp duration for this frame.
	 * @param {number} cpuMs - CPU submission / readback time for this frame.
	 * @param {number} frameMs - Total wall-clock frame time.
	 * @return {number} Resolution scale in [minScale, maxScale].
	 */
	update( gpuMs, cpuMs, frameMs ) {

		const a = this.emaAlpha;
		if ( this.frameCount === 0 ) {

			this.gpuEma = gpuMs;
			this.cpuEma = cpuMs;
			this.frameEma = frameMs;

		} else {

			this.gpuEma += ( gpuMs - this.gpuEma ) * a;
			this.cpuEma += ( cpuMs - this.cpuEma ) * a;
			this.frameEma += ( frameMs - this.frameEma ) * a;

		}

		this.frameCount ++;
		const ratio = 1.2;
		if ( this.gpuEma > this.cpuEma * ratio ) this.bottleneck = 'gpu';
		else if ( this.cpuEma > this.gpuEma * ratio ) this.bottleneck = 'cpu';
		else this.bottleneck = 'balanced';

		if ( this.cooldown > 0 ) {

			this.cooldown --;
			return this.scale;

		}

		const target = this.targetFrameTime;
		const upThreshold = target - this.hysteresis * 2;
		const downThreshold = target + this.hysteresis;
		let next = this.scale;

		if ( this.gpuEma > downThreshold && this.bottleneck === 'gpu' ) {

			// GPU-bound and over budget: reduce raster workload.
			next -= this.step;
			this.cooldown = this.cooldownFrames;

		} else if ( this.gpuEma < upThreshold ) {

			// Headroom: raise resolution, but only after a wider dead zone.
			next += this.step;
			this.cooldown = this.cooldownFrames;

		}

		this.scale = Math.min( this.maxScale, Math.max( this.minScale, next ) );
		return this.scale;

	}

	/** Resets smoothing and history for a new scenario. */
	reset() {

		this.gpuEma = 0;
		this.cpuEma = 0;
		this.frameEma = 0;
		this.cooldown = 0;
		this.bottleneck = 'balanced';
		this.frameCount = 0;
		this.scale = this.maxScale;

	}

}

export default DynamicResolutionController;
