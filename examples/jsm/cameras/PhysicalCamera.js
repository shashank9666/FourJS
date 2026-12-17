import { PerspectiveCamera } from 'three';

/**
 * Physical camera extending PerspectiveCamera with real-world lens & sensor controls:
 * `fStop`, `shutterSpeed`, `iso`, `focalLength`, `sensorWidth`, `sensorHeight`,
 * `focusDistance`, and `exposureCompensation`.
 *
 * @augments PerspectiveCamera
 */
class PhysicalCamera extends PerspectiveCamera {

	/**
	 * @param {number} [focalLength=35] - Lens focal length in mm.
	 * @param {number} [aspect=1] - Camera frustum aspect ratio.
	 * @param {number} [near=0.1] - Near clip plane.
	 * @param {number} [far=2000] - Far clip plane.
	 */
	constructor( focalLength = 35, aspect = 1, near = 0.1, far = 2000 ) {

		super( 37.8, aspect, near, far );

		this.isPhysicalCamera = true;
		this.fStop = 4.0;
		this.shutterSpeed = 1 / 125;
		this.iso = 100;
		this.focalLength = focalLength;
		this.sensorWidth = 36.0;
		this.sensorHeight = 24.0;
		this.focusDistance = 5.0;
		this.exposureCompensation = 0.0;

		this.updatePhysicalFOV();

	}

	/**
	 * Computes EV100 from aperture, shutter speed, ISO, and EV compensation.
	 *
	 * @return {number} Computed EV100 value.
	 */
	getEV100() {

		const n = Math.max( 0.5, this.fStop );
		const t = Math.max( 1e-6, this.shutterSpeed );
		const iso = Math.max( 1.0, this.iso );
		return Math.log2( ( n * n ) / t ) - Math.log2( iso / 100.0 ) - this.exposureCompensation;

	}

	/**
	 * Computes linear exposure multiplier `1 / (1.2 * 2^EV100)`.
	 *
	 * @return {number} Linear exposure multiplier.
	 */
	getExposure() {

		return 1.0 / ( 1.2 * Math.pow( 2.0, this.getEV100() ) );

	}

	/**
	 * Updates vertical `fov` from `sensorHeight` and `focalLength`, then updates the projection matrix.
	 */
	updatePhysicalFOV() {

		const fl = Math.max( 1.0, this.focalLength );
		this.fov = 2.0 * Math.atan( this.sensorHeight / ( 2.0 * fl ) ) * ( 180.0 / Math.PI );
		this.updateProjectionMatrix();

	}

}

export { PhysicalCamera };
export default PhysicalCamera;
