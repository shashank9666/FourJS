import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUVSM from '../src/renderers/wgpu/WGPUVSM.js';
import WGPUMegaLights from '../src/renderers/wgpu/WGPUMegaLights.js';
import { Matrix4 } from '../src/math/Matrix4.js';

function fillSurface( backend, hdrTex, normalTex ) {

	const wgsl = `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  return vec4<f32>(p[i], 0.0, 1.0);
}
@fragment fn fs_hdr() -> @location(0) vec4<f32> { return vec4<f32>(1.0, 1.0, 1.0, 1.0); }
@fragment fn fs_nrm() -> @location(0) vec4<f32> { return vec4<f32>(0.5, 0.5, 1.0, 1.0); }
`;
	const sh = backend.createShaderModule( wgsl );
	const pHdr = backend.createFullscreenPipeline( sh, 'vs', 'fs_hdr', 'rgba16float' );
	const pNrm = backend.createFullscreenPipeline( sh, 'vs', 'fs_nrm', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( hdrTex.createView(), pHdr, backend.createUniformBindGroup( pHdr, buf ) );
	enc.renderFullscreen( normalTex.createView(), pNrm, backend.createUniformBindGroup( pNrm, buf ) );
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
const hdrTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const nrmTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const outTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const prevTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );

fillSurface( backend, hdrTex, nrmTex );

const view = new Matrix4().makeTranslation( 0, 0, - 3 );
const lightView = new Matrix4().makeTranslation( 0, 0, - 3.5 );
const proj = new Matrix4().makePerspective( - 1, 1, 1, - 1, 0.1, 20.0 );
const vp = new Matrix4().multiplyMatrices( proj, view );
const lightVP = new Matrix4().multiplyMatrices( proj, lightView );
const invVP = vp.clone().invert();

// 1. VSM page marking, caching, invalidation, and shadow A/B
const vsm = new WGPUVSM( backend ).init( 'rgba16float' );
{

	const enc = backend.createCommandEncoder();
	vsm.encode( enc, {
		width: W, height: H, hdrView: hdrTex.createView(), normalView: nrmTex.createView(),
		depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements, lightVP: lightVP.elements
	} );
	backend.submit( enc.finish() );

}
const rbStats = backend.createBuffer( 16, 0x08 | 0x01, false );
{

	const enc = backend.createCommandEncoder();
	enc.copyBufferToBuffer( vsm.statsBuf, rbStats, 16 );
	backend.submit( enc.finish() );

}
const stats = new Uint32Array( backend.readBuffer( rbStats ).buffer );
assert.ok( stats[ 0 ] > 0, `VSM should mark requested pages > 0, got ${stats[ 0 ]}` );
const pxLit = readRgba8( backend, outTex, W, H );

// Populate all virtual pages with closer occluder depth (0.1) -> shadowed
const occlTile = new Float32Array( vsm.tilePoolRes * vsm.tilePoolRes );
occlTile.fill( 0.1 );
for ( let p = 0; p < vsm.virtualPagesX * vsm.virtualPagesY; p ++ ) vsm.updatePageDepth( p, occlTile );
{

	const enc = backend.createCommandEncoder();
	vsm.encode( enc, {
		width: W, height: H, hdrView: hdrTex.createView(), normalView: nrmTex.createView(),
		depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements, lightVP: lightVP.elements
	} );
	backend.submit( enc.finish() );

}
const pxShadowed = readRgba8( backend, outTex, W, H );
const midIdx = ( 64 * W + 64 ) * 4;
assert.ok( pxShadowed[ midIdx ] < pxLit[ midIdx ] * 0.5, `VSM occluded page should shadow pixel: lit=${pxLit[ midIdx ]}, shadowed=${pxShadowed[ midIdx ]}` );
vsm.invalidatePages();
console.log( `[PASS] GPU VSM page marking (${stats[ 0 ]} pages) & shadow A/B: lit=${pxLit[ midIdx ]} -> shadowed=${pxShadowed[ midIdx ]}` );

// 2. MegaLights: 1,024 dynamic lights + area shadow occluder A/B
const ml = new WGPUMegaLights( backend ).init( 2048, 'rgba16float' );
const lights = [];
for ( let i = 0; i < 1024; i ++ ) {

	const angle = ( i / 1024 ) * Math.PI * 2;
	lights.push( {
		position: [ Math.cos( angle ) * 1.5, Math.sin( angle ) * 1.5, 3.8 ],
		color: [ 1.0, 0.85, 0.7 ],
		intensity: 2.5,
		range: 8.0,
		areaRadius: 0.15
	} );

}

ml.setLights( lights );
ml.setOccluders( [] );
for ( let f = 0; f < 4; f ++ ) {

	const enc = backend.createCommandEncoder();
	ml.encode( enc, {
		prevAccumView: prevTex.createView(), normalView: nrmTex.createView(),
		depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements, reset: f === 0
	} );
	backend.submit( enc.finish() );

}
const pxMLLit = readRgba8( backend, outTex, W, H );

// Place large occluder box in front of lights (z=3.0..3.6) -> shadows surface
ml.setOccluders( [ { min: [ - 10, - 10, 2.95 ], max: [ 10, 10, 3.6 ] } ] );
for ( let f = 0; f < 4; f ++ ) {

	const enc = backend.createCommandEncoder();
	ml.encode( enc, {
		prevAccumView: prevTex.createView(), normalView: nrmTex.createView(),
		depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements, reset: f === 0
	} );
	backend.submit( enc.finish() );

}
const pxMLShadow = readRgba8( backend, outTex, W, H );
assert.ok( pxMLLit[ midIdx ] > 20, `MegaLights 1024 lights should illuminate surface, got ${pxMLLit[ midIdx ]}` );
assert.ok( pxMLShadow[ midIdx ] < pxMLLit[ midIdx ] * 0.25, `MegaLights occluder should shadow surface: lit=${pxMLLit[ midIdx ]}, shadowed=${pxMLShadow[ midIdx ]}` );
console.log( `[PASS] GPU MegaLights (1,024 lights) + area shadow A/B: lit=${pxMLLit[ midIdx ]} -> shadowed=${pxMLShadow[ midIdx ]}` );
