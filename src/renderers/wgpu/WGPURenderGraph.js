/**
 * Minimal render graph for FourJS native wgpu deferred passes.
 * Nodes declare inputs/outputs; graph resolves execution order and resource lifetimes.
 */
class WGPURenderGraph {

	constructor( backend ) {

		this.backend = backend;
		this.passes = [];
		this.resources = new Map();

	}

	addResource( name, desc ) {

		this.resources.set( name, { ...desc, handle: null } );
		return this;

	}

	addPass( name, pass ) {

		this.passes.push( { name, ...pass } );
		return this;

	}

	compile( width, height ) {

		for ( const [ name, res ] of this.resources ) {

			if ( res.handle ) continue;
			if ( res.type === 'texture' ) {

				res.handle = this.backend.createTexture( res.width || width, res.height || height, res.format, res.usage );

			}

		}

		return this;

	}

	execute( encoder, ctx ) {

		for ( const pass of this.passes ) {

			if ( pass.enabled && ! pass.enabled( ctx ) ) continue;
			pass.execute( encoder, ctx, this.resources );

		}

	}

	dispose() {

		for ( const res of this.resources.values() ) res.handle = null;
		this.passes.length = 0;

	}

}

export default WGPURenderGraph;
