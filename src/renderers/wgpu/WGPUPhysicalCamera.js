/**
 * Physical camera model for FourJS native wgpu:
 * computes EV100, physical exposure, vertical FOV, and Depth-of-Field Circle-of-Confusion
 * parameters from real-world lens and sensor settings.
 */
class WGPUPhysicalCamera {

	/**
	 * Constructs a physical camera configuration.
	 *
	 * @param {Object} [params={}] - Initial camera parameters.
	 */
	constructor( params = {} ) {

		this.fStop = params.fStop !== undefined ? params.fStop : 4.0;
		this.shutterSpeed = params.shutterSpeed !== undefined ? params.shutterSpeed : 1 / 125;
		this.iso = params.iso !== undefined ? params.iso : 100;
		this.focalLength = params.focalLength !== undefined ? params.focalLength : 35.0; // mm
		this.sensorWidth = params.sensorWidth !== undefined ? params.sensorWidth : 36.0; // mm
		this.sensorHeight = params.sensorHeight !== undefined ? params.sensorHeight : 24.0; // mm
		this.focusDistance = params.focusDistance !== undefined ? params.focusDistance : 5.0; // meters
		this.exposureCompensation = params.exposureCompensation !== undefined ? params.exposureCompensation : 0.0; // EV stops
		this.maxBokehRadius = params.maxBokehRadius !== undefined ? params.maxBokehRadius : 8.0; // pixels
		this.bladeCount = params.bladeCount !== undefined ? params.bladeCount : 6;
		this.dofEnabled = params.dofEnabled !== undefined ? params.dofEnabled : true;

	}

	/**
	 * Computes EV100 from aperture (f-stop), shutter speed (seconds), ISO, and EV compensation.
	 *
	 * @return {number} Computed EV100 value.
	 */
	getEV100() {

		const fStop = Math.max( 0.5, this.fStop );
		const shutter = Math.max( 1e-6, this.shutterSpeed );
		const iso = Math.max( 1.0, this.iso );
		const ev100 = Math.log2( ( fStop * fStop ) / shutter ) - Math.log2( iso / 100.0 );
		return ev100 - this.exposureCompensation;

	}

	/**
	 * Converts EV100 to linear scene exposure multiplier (1 / (1.2 * 2^EV100)).
	 *
	 * @return {number} Linear exposure multiplier.
	 */
	getExposure() {

		return 1.0 / ( 1.2 * Math.pow( 2.0, this.getEV100() ) );

	}

	/**
	 * Computes vertical field of view in degrees from sensor height and focal length.
	 *
	 * @return {number} Vertical FOV in degrees.
	 */
	getVerticalFOV() {

		const fl = Math.max( 1.0, this.focalLength );
		return 2.0 * Math.atan( this.sensorHeight / ( 2.0 * fl ) ) * ( 180.0 / Math.PI );

	}

	/**
	 * Returns physical aperture diameter in meters.
	 *
	 * @return {number} Aperture diameter in meters.
	 */
	getApertureDiameter() {

		return ( this.focalLength * 0.001 ) / Math.max( 0.5, this.fStop );

	}

	/**
	 * Computes shader-ready physical DOF parameters for a given viewport and depth range.
	 *
	 * @param {number} width - Render target width in pixels.
	 * @param {number} height - Render target height in pixels.
	 * @param {number} near - Camera near clip plane in meters.
	 * @param {number} far - Camera far clip plane in meters.
	 * @param {Float32Array} [out] - Optional 8-float output array to avoid allocation.
	 * @return {Float32Array} Packed [focalLengthM, apertureM, focusDistM, sensorHeightM, near, far, maxBokehRadius, enabled].
	 */
	getCoCParams( width, height, near, far, out = null ) {

		const dst = out || new Float32Array( 8 );
		dst[ 0 ] = this.focalLength * 0.001;
		dst[ 1 ] = this.getApertureDiameter();
		dst[ 2 ] = Math.max( 0.05, this.focusDistance );
		dst[ 3 ] = this.sensorHeight * 0.001;
		dst[ 4 ] = near;
		dst[ 5 ] = far;
		dst[ 6 ] = this.dofEnabled ? this.maxBokehRadius : 0.0;
		dst[ 7 ] = height > 0 ? height : 1.0;
		return dst;

	}

	/**
	 * Synchronizes vertical FOV and aspect ratio onto a PerspectiveCamera-like object.
	 *
	 * @param {Object} camera - Camera object with `fov` and `updateProjectionMatrix`.
	 */
	syncToCamera( camera ) {

		if ( ! camera ) return;
		camera.fov = this.getVerticalFOV();
		if ( typeof camera.updateProjectionMatrix === 'function' ) {

			camera.updateProjectionMatrix();

		}

	}

}

export default WGPUPhysicalCamera;
