/**
 * Reference Mode orchestrator for FourJS native wgpu (Step 9):
 * - Switches between real-time (Lumen + VSM/MegaLights + TSR) and ground-truth PathTracer
 * - Computes numerical A/B image metrics (MAE, RMSE, PSNR) between real-time and reference outputs
 */

/**
 * Computes MAE, RMSE, and PSNR between two RGBA8 or Float32 image buffers.
 *
 * @param {Uint8Array|Float32Array} a - Test image buffer.
 * @param {Uint8Array|Float32Array} b - Reference image buffer.
 * @param {number} [maxVal=255] - Peak signal value (`255` for RGBA8, `1.0` for normalized float).
 * @return {Object} `{ mae, rmse, psnr }`.
 */
export function compareImages( a, b, maxVal = 255 ) {

	const len = Math.min( a.length, b.length );
	let absSum = 0;
	let sqSum = 0;
	let count = 0;

	for ( let i = 0; i < len; i += 4 ) {

		for ( let c = 0; c < 3; c ++ ) {

			const diff = a[ i + c ] - b[ i + c ];
			absSum += Math.abs( diff );
			sqSum += diff * diff;
			count ++;

		}

	}

	const mae = count > 0 ? absSum / count : 0;
	const mse = count > 0 ? sqSum / count : 0;
	const rmse = Math.sqrt( mse );
	const psnr = mse > 1e-12 ? 10.0 * Math.log10( ( maxVal * maxVal ) / mse ) : Infinity;
	return { mae, rmse, psnr };

}

/**
 * Manages switching between real-time rendering and progressive PathTracer reference mode.
 */
class WGPUReferenceMode {

	/**
	 * @param {WGPUDeferredPipeline} pipeline - Parent deferred pipeline.
	 */
	constructor( pipeline ) {

		this.pipeline = pipeline;
		this.mode = 'realtime'; // 'realtime' | 'pathtracer'
		this.referenceSamples = 16;

	}

	/**
	 * Sets active rendering mode (`'realtime'` or `'pathtracer'`).
	 *
	 * @param {string} mode - Mode identifier.
	 */
	setMode( mode ) {

		if ( mode !== 'realtime' && mode !== 'pathtracer' ) {

			throw new Error( `WGPUReferenceMode: unsupported mode "${mode}"` );

		}

		this.mode = mode;

	}

	/**
	 * Runs progressive PathTracer samples on `pipeline.rayTracing` and returns the float RGBA output.
	 *
	 * @param {Object} cameraParams - Camera & scene parameters for `encodePathTracer`.
	 * @param {number} [samples=this.referenceSamples] - Number of progressive SPP to accumulate.
	 * @return {Float32Array} Accumulated HDR reference pixels.
	 */
	renderReference( cameraParams, samples = this.referenceSamples ) {

		const rt = this.pipeline.rayTracing;
		const b = this.pipeline.backend;
		for ( let s = 0; s < samples; s ++ ) {

			const enc = b.createCommandEncoder();
			rt.encodePathTracer( enc, { ...cameraParams, reset: s === 0 } );
			b.submit( enc.finish() );

		}

		const byteLen = rt.width * rt.height * 16;
		const rb = b.createBuffer( byteLen, 0x08 | 0x01, false );
		const enc = b.createCommandEncoder();
		enc.copyBufferToBuffer( rt.outBuf, rb, byteLen );
		b.submit( enc.finish() );
		const raw = b.readBuffer( rb );
		return new Float32Array( raw.buffer, raw.byteOffset, rt.width * rt.height * 4 );

	}

}

export default WGPUReferenceMode;
