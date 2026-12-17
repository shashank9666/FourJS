import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUDeferredPipeline from '../src/renderers/wgpu/WGPUDeferredPipeline.js';
import { compareImages } from '../src/renderers/wgpu/WGPUReferenceMode.js';

function fillHeightAndAlbedo( backend, heightTex, albTex ) {

	const wgsl = `
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut; o.pos = vec4<f32>(p[i], 0.0, 1.0); o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5; return o;
}
@fragment fn fs_h(i: VSOut) -> @location(0) vec4<f32> {
  let d = distance(i.uv, vec2<f32>(0.5, 0.5));
  let h = select(0.0, 1.0, d < 0.25);
  return vec4<f32>(h, h, h, 1.0);
}
@fragment fn fs_a(i: VSOut) -> @location(0) vec4<f32> {
  let stripe = (i32(floor(i.uv.x * 16.0)) & 1) == 0;
  let c = select(0.2, 0.85, stripe);
  return vec4<f32>(c, c, c, 1.0);
}
`;
	const sh = backend.createShaderModule( wgsl );
	const pH = backend.createFullscreenPipeline( sh, 'vs', 'fs_h', 'rgba16float' );
	const pA = backend.createFullscreenPipeline( sh, 'vs', 'fs_a', 'rgba8unorm' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( heightTex.createView(), pH, backend.createUniformBindGroup( pH, buf ) );
	enc.renderFullscreen( albTex.createView(), pA, backend.createUniformBindGroup( pA, buf ) );
	backend.submit( enc.finish() );

}

function readRgba8( backend, hdrTex, w, h ) {

	const wgsl = `
struct U { p: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var aux: texture_2d<f32>;
@group(0) @binding(3) var d: texture_depth_2d;
@group(0) @binding(4) var<storage, read> e: array<f32, 4>;
@group(0) @binding(5) var s: sampler;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut; o.pos = vec4<f32>(p[i], 0.0, 1.0); o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5; return o;
}
@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(clamp(textureSampleLevel(src, s, i.uv, 0.0).rgb, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;
	const sh = backend.createShaderModule( wgsl );
	const pipe = backend.createPostProcessPipeline( sh, 'vs', 'fs', 'rgba8unorm' );
	const ubuf = backend.createBuffer( 16, 0x40 | 0x08, false );
	const ebuf = backend.createBuffer( 16, 0x80 | 0x08, false );
	const aux = backend.createTexture( 1, 1, 'rgba16float', 0x04 );
	const dep = backend.createTexture( 1, 1, 'depth24plus', 0x10 | 0x04 );
	const samp = backend.createSampler( 'nearest', 'clamp-to-edge' );
	const bg = backend.createPostProcessBindGroup( pipe, ubuf, hdrTex.createView(), aux.createView(), dep.createView(), ebuf, samp );
	const out = backend.createTexture( w, h, 'rgba8unorm', 0x10 | 0x01 );
	const bpr = Math.ceil( ( w * 4 ) / 256 ) * 256;
	const rb = backend.createBuffer( bpr * h, 0x08 | 0x01, false );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( out.createView(), pipe, bg );
	enc.copyTextureToBuffer( out, rb, bpr );
	backend.submit( enc.finish() );
	const raw = backend.readBuffer( rb );
	const res = new Uint8Array( w * h * 4 );
	for ( let y = 0; y < h; y ++ ) res.set( raw.subarray( y * bpr, y * bpr + w * 4 ), y * w * 4 );
	return res;

}

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
console.log( 'GPU:', backend.adapterInfo.name, backend.adapterInfo.backend );

const W = 128, H = 128;
const pipeline = new WGPUDeferredPipeline( backend ).init( W, H );
const nanite = pipeline.nanite;

const heightTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const albTex = backend.createTexture( W, H, 'rgba8unorm', 0x10 | 0x04 );
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const outTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
fillHeightAndAlbedo( backend, heightTex, albTex );

// 1. POM A/B
nanite.rvtEnabled = false;
nanite.heightScale = 0.0;
{

	const enc = backend.createCommandEncoder();
	nanite.encodePOMRVT( enc, { heightView: heightTex.createView(), albedoView: albTex.createView(), depthView: depTex.createView(), outView: outTex.createView() } );
	backend.submit( enc.finish() );

}
const pxFlat = readRgba8( backend, outTex, W, H );

nanite.heightScale = 0.1;
{

	const enc = backend.createCommandEncoder();
	nanite.encodePOMRVT( enc, { heightView: heightTex.createView(), albedoView: albTex.createView(), depthView: depTex.createView(), outView: outTex.createView() } );
	backend.submit( enc.finish() );

}
const pxPOM = readRgba8( backend, outTex, W, H );
const pomDiff = compareImages( pxPOM, pxFlat, 255 );
assert.ok( pomDiff.mae > 1.0, `POM should displace UVs & self-shadow relative to flat: MAE=${pomDiff.mae}` );
console.log( `[PASS] GPU POM A/B: MAE=${pomDiff.mae.toFixed( 2 )}, PSNR=${pomDiff.psnr.toFixed( 2 )} dB` );

// 2. RVT Tile Streaming A/B
nanite.rvtEnabled = true;
nanite.heightScale = 0.0;
const orangeTile = new Float32Array( nanite.tileRes * nanite.tileRes * 4 );
for ( let i = 0; i < nanite.tileRes * nanite.tileRes; i ++ ) {

	orangeTile[ i * 4 ] = 1.0;
	orangeTile[ i * 4 + 1 ] = 0.4;
	orangeTile[ i * 4 + 2 ] = 0.1;
	orangeTile[ i * 4 + 3 ] = 1.0;

}

nanite.streamRVTTile( 0, 0, orangeTile );
{

	const enc = backend.createCommandEncoder();
	nanite.encodePOMRVT( enc, { heightView: heightTex.createView(), albedoView: albTex.createView(), depthView: depTex.createView(), outView: outTex.createView() } );
	backend.submit( enc.finish() );

}
const pxRVT = readRgba8( backend, outTex, W, H );
const topLeft = ( 4 * W + 4 ) * 4;
assert.ok( pxRVT[ topLeft ] > 200 && pxRVT[ topLeft + 2 ] < 50, `RVT page (0,0) should sample streamed orange tile, got ${[ pxRVT[ topLeft ], pxRVT[ topLeft + 1 ], pxRVT[ topLeft + 2 ] ]}` );
console.log( `[PASS] GPU RVT streaming tile (0,0): RGB=[${pxRVT[ topLeft ]},${pxRVT[ topLeft + 1 ]},${pxRVT[ topLeft + 2 ]}]` );

// 3. Nanite cluster streaming + error culling
nanite.maxPixelError = 2.0;
nanite.setClusters( [
	{ center: [ 0, 0, 0 ], radius: 1.0, geometricError: 0.05, resident: true },   // visible
	{ center: [ 0, 0, 2 ], radius: 1.0, geometricError: 0.05, resident: true },   // visible
	{ center: [ 0, 0, 100 ], radius: 1.0, geometricError: 0.01, resident: true }, // culled by error
	{ center: [ 0, 0, 0 ], radius: 1.0, geometricError: 0.05, resident: false }   // culled by residency
] );
{

	const enc = backend.createCommandEncoder();
	nanite.encodeClusterCull( enc, [ 0, 0, 0 ] );
	backend.submit( enc.finish() );

}
const rbCounts = backend.createBuffer( 16, 0x08 | 0x01, false );
{

	const enc = backend.createCommandEncoder();
	enc.copyBufferToBuffer( nanite.drawCountsBuf, rbCounts, 16 );
	backend.submit( enc.finish() );

}
const counts = new Uint32Array( backend.readBuffer( rbCounts ).buffer );
assert.equal( counts[ 0 ], 2, `Expected 2 visible clusters, got ${counts[ 0 ]}` );
assert.equal( counts[ 1 ], 1, `Expected 1 error-culled cluster, got ${counts[ 1 ]}` );
assert.equal( counts[ 2 ], 1, `Expected 1 non-resident cluster, got ${counts[ 2 ]}` );
console.log( `[PASS] GPU Nanite cluster cull: visible=${counts[ 0 ]}, errorCulled=${counts[ 1 ]}, nonResident=${counts[ 2 ]}` );

// 4. Reference Mode (Step 9)
pipeline.rayTracing.setSceneTriangles( [
	{ v0: [ - 2, - 2, 3.4 ], v1: [ 2, - 2, 3.4 ], v2: [ 2, 2, 3.4 ], albedo: [ 0.9, 0.5, 0.2 ], emissive: 1.5 }
] );
pipeline.referenceMode.setMode( 'pathtracer' );
const refPixels = pipeline.referenceMode.renderReference( { camPos: [ 0, 0, 0 ], camForward: [ 0, 0, 1 ], camRight: [ 1, 0, 0 ], camUp: [ 0, 1, 0 ], maxBounces: 2 }, 4 );
assert.equal( refPixels.length, W * H * 4 );
assert.ok( Number.isFinite( refPixels[ 0 ] ) );
pipeline.referenceMode.setMode( 'realtime' );
console.log( `[PASS] ReferenceMode (Step 9): mode=${pipeline.referenceMode.mode}, refCenter=[${refPixels[ ( 64 * W + 64 ) * 4 ].toFixed( 2 )}, ${refPixels[ ( 64 * W + 64 ) * 4 + 1 ].toFixed( 2 )}, ${refPixels[ ( 64 * W + 64 ) * 4 + 2 ].toFixed( 2 )}]` );
