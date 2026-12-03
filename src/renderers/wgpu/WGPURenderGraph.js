/**
 * Render graph for FourJS native wgpu deferred passes.
 * Handles resource allocation, pass ordering, lifetime tracking, resize, and enable/cull.
 */
class WGPURenderGraph {

	constructor( backend ) {

		this.backend = backend;
		this.passes = [];
		this.resources = new Map();
		this.compiled = false;
		this.width = 0;
		this.height = 0;

	}

	addResource( name, desc ) {

		this.resources.set( name, { ...desc, handle: null, refCount: 0, lastUsed: - 1 } );
		return this;

	}

	addPass( name, pass ) {

		this.passes.push( { name, enabled: () => true, inputs: [], outputs: [], ...pass } );
		return this;

	}

	compile( width, height ) {

		this.width = width; this.height = height;
		this._allocate();
		this._computeLifetimes();
		this.compiled = true;
		return this;

	}

	resize( width, height ) {

		if ( width === this.width && height === this.height ) return this;
		this.disposeResources();
		return this.compile( width, height );

	}

	_allocate() {

		for ( const [ , res ] of this.resources ) {

			if ( res.handle || res.external ) continue;
			if ( res.type === 'texture' ) {

				const w = res.scale ? Math.max( 1, Math.floor( this.width * res.scale ) ) : ( res.width || this.width );
				const h = res.scale ? Math.max( 1, Math.floor( this.height * res.scale ) ) : ( res.height || this.height );
				res.handle = this.backend.createTexture( w, h, res.format, res.usage );

			}

		}

	}

	_computeLifetimes() {

		for ( const res of this.resources.values() ) { res.refCount = 0; res.firstUsed = Infinity; res.lastUsed = - 1; }
		this.passes.forEach( ( pass, i ) => {

			for ( const n of pass.inputs || [] ) { const r = this.resources.get( n ); if ( r ) { r.refCount ++; r.firstUsed = Math.min( r.firstUsed, i ); r.lastUsed = i; } }
			for ( const n of pass.outputs || [] ) { const r = this.resources.get( n ); if ( r ) { r.refCount ++; r.firstUsed = Math.min( r.firstUsed, i ); r.lastUsed = i; } }

		} );

	}

	execute( encoder, ctx ) {

		this.passes.forEach( ( pass, i ) => {

			if ( pass.enabled && ! pass.enabled( ctx ) ) return;
			pass.execute( encoder, ctx, this.resources, i );

		} );

	}

	get( name ) {

		return this.resources.get( name )?.handle || null;

	}

	disposeResources() {

		for ( const res of this.resources.values() ) { res.handle = null; }
		this.compiled = false;

	}

	dispose() {

		this.disposeResources();
		this.passes.length = 0;
		this.resources.clear();

	}

}

export default WGPURenderGraph;
