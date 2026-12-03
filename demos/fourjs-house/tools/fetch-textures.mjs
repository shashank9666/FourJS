import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Downloads CC0 PBR maps from Poly Haven for the house demo.
 * 1K JPGs keep the GLB small while still giving real diffuse/normal/roughness.
 */

const here = dirname( fileURLToPath( import.meta.url ) );
const out = join( here, '..', 'assets', 'textures' );
mkdirSync( out, { recursive: true } );

const assets = [
	'laminate_floor_02', // interior floor
	'dark_wood', // furniture and doors
	'beige_wall_001', // plaster walls
	'curly_teddy_natural', // upholstery
	'brushed_concrete', // exterior walls / driveway
	'grass_ground', // lawn
];

const wanted = [ [ 'Diffuse', 'diff' ], [ 'nor_gl', 'nor' ], [ 'Rough', 'rough' ] ];

for ( const id of assets ) {

	const response = await fetch( `https://api.polyhaven.com/files/${ id }` );
	if ( ! response.ok ) throw new Error( `${ id }: ${ response.status }` );
	const files = await response.json();
	for ( const [ key, suffix ] of wanted ) {

		const entry = files[ key ] || ( key === 'nor_gl' ? files.nor_dx : null );
		const url = entry && entry[ '1k' ] && entry[ '1k' ].jpg && entry[ '1k' ].jpg.url;
		if ( ! url ) {

			console.log( `  skip ${ id } ${ suffix } (no 1k jpg)` );
			continue;

		}
		const path = join( out, `${ id }_${ suffix }.jpg` );
		if ( existsSync( path ) ) {

			console.log( `  cached ${ id }_${ suffix }.jpg` );
			continue;

		}
		const data = Buffer.from( await ( await fetch( url ) ).arrayBuffer() );
		writeFileSync( path, data );
		console.log( `  ${ id }_${ suffix }.jpg — ${ ( data.length / 1024 ).toFixed( 0 ) } KB` );

	}

}

console.log( `\nTextures in ${ out }` );
