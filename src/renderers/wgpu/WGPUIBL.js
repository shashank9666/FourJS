/**
 * Image-Based Lighting (IBL) for FourJS.
 * Planned: HDR/equirect loading, PMREM prefilter, irradiance/specular probes.
 */
export class WGPUIBL {

	constructor( backend ) {

		this.backend = backend;
		this.envMap = null;
		this.irradiance = null;
		this.prefiltered = null;
		this.intensity = 1.0;

	}

	async loadEquirectHDR( url ) {

		// TODO: fetch/decode HDR/RGBE, upload to GPU texture, generate mip chain
		this.sourceUrl = url;
		return this;

	}

	generatePMREM() {

		// TODO: prefilter GGX specular mip chain and diffuse irradiance convolution
		return this;

	}

	dispose() {

		this.envMap = this.irradiance = this.prefiltered = null;

	}

}

export default WGPUIBL;
