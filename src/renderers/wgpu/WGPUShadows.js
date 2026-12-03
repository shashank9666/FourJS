/**
 * Shadow system for FourJS: sun CSM, point/spot shadow atlas, PCSS.
 */
export class WGPUShadows {

	constructor( backend ) {

		this.backend = backend;
		this.sun = { enabled: true, mapSize: 2048, cascades: 1, bias: 0.0015, pcf: 5 };
		this.pointAtlas = { enabled: false, size: 2048, slots: [] };

	}

	configureSun( opts = {} ) {

		Object.assign( this.sun, opts );
		return this;

	}

	configurePointAtlas( opts = {} ) {

		Object.assign( this.pointAtlas, opts );
		return this;

	}

}

export default WGPUShadows;
