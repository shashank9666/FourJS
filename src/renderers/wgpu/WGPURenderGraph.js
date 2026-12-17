/**
 * Render graph for FourJS native wgpu deferred passes.
 * Handles resource allocation, pass ordering, lifetime tracking, aliasing, resize, and enable/cull.
 */
class WGPURenderGraph {

	constructor( backend ) {

		this.backend = backend;
		this.passes = [];
		this.resources = new Map();
		this.compiled = false;
		this.width = 0;
		this.height = 0;
		this.frameIndex = 0;

	}

	addResource( name, desc ) {

		this.resources.set( name, { ...desc, handle: null, view: null, refCount: 0, firstUsed: Infinity, lastUsed: - 1, aliasOf: null } );
		return this;

	}

	addPass( name, pass ) {

		this.passes.push( { name, enabled: () => true, inputs: [], outputs: [], compute: false, async: false, ...pass } );
		return this;

	}

	compile( width, height ) {

		this.width = width; this.height = height;
		this._computeLifetimes();
		this._assignAliases();
		this._allocate();
		this.compiled = true;
		return this;

	}

	resize( width, height ) {

		if ( width === this.width && height === this.height ) return this;
		this.disposeResources();
		return this.compile( width, height );

	}

	_computeLifetimes() {

		for ( const res of this.resources.values() ) { res.refCount = 0; res.firstUsed = Infinity; res.lastUsed = - 1; }
		const active = this.passes.map( ( p, i ) => ( { p, i } ) ).filter( ( { p } ) => ! p.disabled );
		active.forEach( ( { p, i } ) => {

			for ( const n of [ ...( p.inputs || [] ), ...( p.reads || [] ) ] ) { const r = this.resources.get( n ); if ( r ) { r.refCount ++; r.firstUsed = Math.min( r.firstUsed, i ); r.lastUsed = i; } }
			for ( const n of [ ...( p.outputs || [] ), ...( p.writes || [] ) ] ) { const r = this.resources.get( n ); if ( r ) { r.refCount ++; r.firstUsed = Math.min( r.firstUsed, i ); r.lastUsed = Math.max( r.lastUsed, i ); } }

		} );

	}

	_assignAliases() {

		// Simple aliasing: non-external, same-format, non-overlapping lifetime textures can share handle.
		const pool = [];
		for ( const [ name, res ] of this.resources ) {

			if ( res.external || res.handle || res.type !== 'texture' || res.persistent ) continue;
			const key = this._resKey( res );
			const match = pool.find( ( p ) => p.key === key && p.res.lastUsed < res.firstUsed && ! p.res.persistent );
			if ( match ) { res.aliasOf = match.name; } else { pool.push( { name, key, res } ); }

		}

	}

	_resKey( res ) {

		const w = res.scale ? Math.max( 1, Math.floor( this.width * ( res.scale || 1 ) ) ) : ( res.width || this.width );
		const h = res.scale ? Math.max( 1, Math.floor( this.height * ( res.scale || 1 ) ) ) : ( res.height || this.height );
		return [ w, h, res.format, res.usage, res.type ].join( ':' );

	}

	_allocate() {

		for ( const [ , res ] of this.resources ) {

			if ( res.handle || res.external ) continue;
			if ( res.aliasOf ) continue;
			if ( res.type === 'texture' ) {

				const w = res.scale ? Math.max( 1, Math.floor( this.width * ( res.scale || 1 ) ) ) : ( res.width || this.width );
				const h = res.scale ? Math.max( 1, Math.floor( this.height * ( res.scale || 1 ) ) ) : ( res.height || this.height );
				res.handle = this.backend.createTexture( w, h, res.format, res.usage );
				res.view = res.handle.createView ? res.handle.createView() : res.handle;

			}

		}
		for ( const [ , res ] of this.resources ) {

			if ( res.aliasOf ) { const src = this.resources.get( res.aliasOf ); if ( src ) { res.handle = src.handle; res.view = src.view; } }

		}

	}

	execute( encoder, ctx ) {

		ctx.frameIndex = this.frameIndex ++;
		this.passes.forEach( ( pass, i ) => {

			if ( pass.enabled && ! pass.enabled( ctx, this.resources ) ) return;
			pass.execute( encoder, ctx, this.resources, i );

		} );

	}

	get( name ) { return this.resources.get( name )?.handle || null; }
	getView( name ) { const r = this.resources.get( name ); return r?.view || r?.handle || null; }

	disposeResources() {

		for ( const res of this.resources.values() ) { res.handle = null; res.view = null; res.aliasOf = null; }
		this.compiled = false;

	}

	dispose() {

		this.disposeResources();
		this.passes.length = 0;
		this.resources.clear();

	}

}

export default WGPURenderGraph;
