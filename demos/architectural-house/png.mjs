import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const table = new Uint32Array( 256 );
for ( let n = 0; n < 256; n ++ ) {

	let c = n;
	for ( let k = 0; k < 8; k ++ ) c = ( c & 1 ) !== 0 ? 0xedb88320 ^ ( c >>> 1 ) : c >>> 1;
	table[ n ] = c >>> 0;

}

function crc32( data ) {

	let c = 0xffffffff;
	for ( let i = 0; i < data.length; i ++ ) c = table[ ( c ^ data[ i ] ) & 0xff ] ^ ( c >>> 8 );
	return ( c ^ 0xffffffff ) >>> 0;

}

function chunk( type, data ) {

	const out = Buffer.alloc( 12 + data.length );
	out.writeUInt32BE( data.length, 0 );
	out.write( type, 4, 'ascii' );
	data.copy( out, 8 );
	out.writeUInt32BE( crc32( out.subarray( 4, 8 + data.length ) ), 8 + data.length );
	return out;

}

/**
 * Writes an RGBA byte array as a PNG.
 *
 * @param {string} path - Destination file.
 * @param {number} width - Image width in pixels.
 * @param {number} height - Image height in pixels.
 * @param {Uint8Array} rgba - RGBA8 pixels, top row first.
 */
export function writePNG( path, width, height, rgba ) {

	const stride = width * 4;
	const raw = Buffer.alloc( ( stride + 1 ) * height );
	for ( let y = 0; y < height; y ++ ) {

		raw[ y * ( stride + 1 ) ] = 0;
		Buffer.from( rgba.buffer, rgba.byteOffset + y * stride, stride ).copy( raw, y * ( stride + 1 ) + 1 );

	}
	const ihdr = Buffer.alloc( 13 );
	ihdr.writeUInt32BE( width, 0 );
	ihdr.writeUInt32BE( height, 4 );
	ihdr[ 8 ] = 8;
	ihdr[ 9 ] = 6;
	writeFileSync( path, Buffer.concat( [
		Buffer.from( [ 137, 80, 78, 71, 13, 10, 26, 10 ] ),
		chunk( 'IHDR', ihdr ),
		chunk( 'IDAT', deflateSync( raw, { level: 6 } ) ),
		chunk( 'IEND', Buffer.alloc( 0 ) ),
	] ) );

}
