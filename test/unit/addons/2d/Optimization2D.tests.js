import { PlaneGeometry } from 'three';
import { TextureAtlas } from '../../../../examples/jsm/2d/TextureAtlas.js';
import { SpriteBatcher } from '../../../../examples/jsm/2d/SpriteBatcher.js';
import { TilemapChunker } from '../../../../examples/jsm/2d/TilemapChunker.js';
import { NineSliceBatcher } from '../../../../examples/jsm/2d/NineSliceBatcher.js';

export default QUnit.module( 'Addons', () => {

	QUnit.module( '2D', () => {

		QUnit.test( 'TextureAtlas', ( assert ) => {

			const atlas = new TextureAtlas( 128, 128, 2 );
			const res = atlas.pack( [
				{ id: 'hero', width: 32, height: 32 },
				{ id: 'coin', width: 16, height: 16 },
				{ id: 'tooBig', width: 256, height: 256 }
			] );

			assert.strictEqual( res.packed, 2, 'Packed 2 valid regions' );
			assert.deepEqual( res.overflow, [ 'tooBig' ], 'Reported oversized region in overflow' );

			const hero = atlas.getRegion( 'hero' );
			assert.ok( hero && hero.u1 > hero.u0 && hero.v1 > hero.v0, 'Valid UV rect computed' );

			const geom = new PlaneGeometry( 1, 1 );
			assert.ok( atlas.applyToGeometry( geom, 'hero' ), 'Remapped plane geometry UVs' );
			geom.dispose();

		} );

		QUnit.test( 'SpriteBatcher', ( assert ) => {

			const batcher = new SpriteBatcher( 16 );
			batcher.begin();
			const idx0 = batcher.push( 1, 2, 4, 4, 0, 0xff0000 );
			const idx1 = batcher.push( 3, 4, 2, 2 );
			batcher.end();

			assert.strictEqual( idx0, 0, 'First sprite at index 0' );
			assert.strictEqual( idx1, 1, 'Second sprite at index 1' );
			assert.strictEqual( batcher.count, 2, 'Batch count is 2' );

			batcher.dispose();

		} );

		QUnit.test( 'TilemapChunker', ( assert ) => {

			const chunker = new TilemapChunker( { tileSize: 1, chunkSize: 2 } );
			const tiles = [
				1, 0, 0, 1,
				0, 0, 0, 0,
				0, 0, 1, 0,
				0, 0, 0, 0
			];

			const chunks = chunker.build( tiles, 4, 4 );
			assert.strictEqual( chunks.length, 3, 'Built 3 non-empty chunks' );

			const visible = chunker.cullToBounds( 0, 0, 1.5, 1.5 );
			assert.strictEqual( visible, 1, 'Culled to 1 visible chunk in top-left bounds' );

			chunker.clearChunks();
			assert.strictEqual( chunker.chunks.length, 0, 'Cleared chunks' );

		} );

		QUnit.test( 'NineSliceBatcher', ( assert ) => {

			const batcher = new NineSliceBatcher();
			batcher.begin();
			batcher.push( { x: 0, y: 0, width: 100, height: 60, border: 10 } );
			batcher.push( { x: 120, y: 0, width: 80, height: 40, border: 8 } );
			batcher.end();

			assert.strictEqual( batcher.geometry.getAttribute( 'position' ).count, 32, '2 panels * 16 vertices = 32' );
			assert.strictEqual( batcher.geometry.index.count, 108, '2 panels * 54 indices = 108' );

			batcher.dispose();

		} );

	} );

} );
