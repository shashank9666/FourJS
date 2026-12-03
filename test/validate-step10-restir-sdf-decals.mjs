import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUDeferredPipeline from '../src/renderers/wgpu/WGPUDeferredPipeline.js';
import { Matrix4 } from '../src/math/Matrix4.js';

function fillNoisyAndNormal( backend, hdrTex, nrmTex ) {

	const wgsl = `
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut; o.pos = vec4<f32>(p[i], 0.0, 1.0); o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5; return o;
}
@fragment fn fs_hdr(i: VSOut) -> @location(0) vec4<f32> {
  let checker = ((u32(i.uv.x * 64.0) + u32(i.uv.y * 64.0)) & 1u) == 0u;
  let v = select(0.2, 0.9, checker);
  return vec4<f32>(v, v, v, 1.0);
}
@fragment fn fs_nrm() -> @location(0) vec4<f32> { return vec4<f32>(0.5, 0.5, 1.0, 1.0); }
`;
	const sh = backend.createShaderModule( wgsl );
	const pH = backend.createFullscreenPipeline( sh, 'vs', 'fs_hdr', 'rgba16float' );
	const pN = backend.createFullscreenPipeline( sh, 'vs', 'fs_nrm', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( hdrTex.createView(), pH, backend.createUniformBindGroup( pH, buf ) );
	enc.renderFullscreen( nrmTex.createView(), pN, backend.createUniformBindGroup( pN, buf ) );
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

const W = 64, H = 64;
const pipeline = new WGPUDeferredPipeline( backend ).init( W, H );
const hdrTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const nrmTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const outTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
fillNoisyAndNormal( backend, hdrTex, nrmTex );

const view = new Matrix4().makeTranslation( 0, 0, - 3 );
const proj = new Matrix4().makePerspective( - 1, 1, 1, - 1, 0.1, 20.0 );
const invVP = new Matrix4().multiplyMatrices( proj, view ).invert();

// 1. ReSTIR GI + NFOR Denoiser
const rn = pipeline.restirNfor;
const candPos = new Float32Array( W * H * 4 );
const candRad = new Float32Array( W * H * 4 );
for ( let i = 0; i < W * H; i ++ ) {

	candPos[ i * 4 + 2 ] = 2.0;
	candRad[ i * 4 ] = ( i % 2 === 0 ) ? 2.0 : 0.1;
	candRad[ i * 4 + 1 ] = 0.5;
	candRad[ i * 4 + 2 ] = 0.2;

}

rn.setCandidates( candPos, candRad );
for ( let f = 0; f < 4; f ++ ) {

	const enc = backend.createCommandEncoder();
	rn.encodeResample( enc, f === 0 );
	backend.submit( enc.finish() );

}
const rbRes = backend.createBuffer( W * H * 32, 0x08 | 0x01, false );
{

	const enc = backend.createCommandEncoder();
	enc.copyBufferToBuffer( rn.resB, rbRes, W * H * 32 );
	backend.submit( enc.finish() );

}
const resData = new Float32Array( backend.readBuffer( rbRes ).buffer );
assert.ok( resData[ 3 ] > 1.0, `ReSTIR reservoir sample count M should grow > 1, got ${resData[ 3 ]}` );

{

	const enc = backend.createCommandEncoder();
	rn.encodeNFOR( enc, { noisyView: hdrTex.createView(), normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(), enabled: true } );
	backend.submit( enc.finish() );

}
const pxNFOR = readRgba8( backend, outTex, W, H );
const pxRaw = readRgba8( backend, hdrTex, W, H );
const diff01 = Math.abs( pxRaw[ 0 ] - pxRaw[ 4 ] );
const diffNfor = Math.abs( pxNFOR[ 0 ] - pxNFOR[ 4 ] );
assert.ok( diffNfor < diff01, `NFOR should reduce high-freq pixel noise: rawDiff=${diff01} -> nforDiff=${diffNfor}` );
console.log( `[PASS] GPU ReSTIR GI (M=${resData[ 3 ].toFixed( 1 )}) & NFOR A/B: noise delta ${diff01} -> ${diffNfor}` );

// 2. Scene SDF + DFAO + DF Shadows + DFGI
const sdf = pipeline.sdf;
sdf.gridMin = [ - 2, - 2, 0 ];
sdf.cellSize = 0.25;
sdf.setPrimitives( [ { type: 'sphere', center: [ 0, 0, 3.2 ], radius: 0.8 } ] );
{

	const enc = backend.createCommandEncoder();
	sdf.encodeBuild( enc );
	backend.submit( enc.finish() );

}
const runSDF = ( mode ) => {

	const enc = backend.createCommandEncoder();
	sdf.encodeTrace( enc, { mode, hdrView: hdrTex.createView(), normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements, lightDir: [ 0, 0, 1 ] } );
	backend.submit( enc.finish() );
	return readRgba8( backend, outTex, W, H );

};
const pxSdfOff = runSDF( 0 );
const pxDFAO = runSDF( 1 );
const pxDFShadow = runSDF( 2 );
const pxDFGI = runSDF( 3 );
const mid = ( 32 * W + 32 ) * 4;
assert.ok( pxDFAO[ mid ] < pxSdfOff[ mid ], `DFAO should darken near SDF sphere: off=${pxSdfOff[ mid ]} -> dfao=${pxDFAO[ mid ]}` );
assert.ok( pxDFShadow[ mid ] < pxSdfOff[ mid ], `DFShadow should shadow behind SDF sphere: off=${pxSdfOff[ mid ]} -> dfshadow=${pxDFShadow[ mid ]}` );
assert.ok( pxDFGI[ mid + 2 ] > pxSdfOff[ mid + 2 ], `DFGI should add sky bounce: offB=${pxSdfOff[ mid + 2 ]} -> dfgiB=${pxDFGI[ mid + 2 ]}` );
console.log( `[PASS] GPU SDF (DFAO=${pxDFAO[ mid ]}, DFShadow=${pxDFShadow[ mid ]}, DFGI_B=${pxDFGI[ mid + 2 ]} vs base=${pxSdfOff[ mid ]})` );

// 3. Deferred Decals
const decals = pipeline.decals;
const invBox = new Matrix4().makeTranslation( 0, 0, 2.9 ).invert(); // covers wp.z=2.9 at center
decals.setDecals( [ { invBox: invBox.elements, color: [ 1.0, 0.1, 0.1 ], opacity: 0.9 } ] );
{

	const enc = backend.createCommandEncoder();
	decals.encode( enc, { hdrView: hdrTex.createView(), normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements } );
	backend.submit( enc.finish() );

}
const pxDecal = readRgba8( backend, outTex, W, H );
assert.ok( pxDecal[ mid ] > 200 && pxDecal[ mid + 2 ] < 60, `Deferred decal should project red onto center: RGB=${[ pxDecal[ mid ], pxDecal[ mid + 1 ], pxDecal[ mid + 2 ] ]}` );
console.log( `[PASS] GPU Deferred Decal projection: RGB=[${pxDecal[ mid ]},${pxDecal[ mid + 1 ]},${pxDecal[ mid + 2 ]}]` );
