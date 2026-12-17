import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUDeferredPipeline from '../src/renderers/wgpu/WGPUDeferredPipeline.js';
import { Matrix4 } from '../src/math/Matrix4.js';

function fillBase( backend, hdrTex, nrmTex ) {

	const wgsl = `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  return vec4<f32>(p[i], 0.0, 1.0);
}
@fragment fn fs_hdr() -> @location(0) vec4<f32> { return vec4<f32>(0.2, 0.2, 0.2, 1.0); }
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
const ex = pipeline.extras;

// 1. MaterialParameterCollection & PerInstanceCustomData
const mpc = ex.getParameterCollection( 'GlobalWeather' );
mpc.setScalar( 'Wetness', 0.85 );
mpc.setVector( 'WindDir', [ 1, 0, 0.5, 2.0 ] );
assert.equal( mpc.getScalar( 'Wetness' ), 0.85 );
assert.equal( mpc.getVector( 'WindDir' )[ 3 ], 2.0 );
ex.setPerInstanceCustomData( new Float32Array( [ 1, 2, 3, 4 ] ) );
console.log( '[PASS] MaterialParameterCollection & PerInstanceCustomData' );

// 2. Box-projected ReflectionCapture A/B
const hdrTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const nrmTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const outTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
fillBase( backend, hdrTex, nrmTex );

const view = new Matrix4().makeTranslation( 0, 0, - 3 );
const proj = new Matrix4().makePerspective( - 1, 1, 1, - 1, 0.1, 20.0 );
const invVP = new Matrix4().multiplyMatrices( proj, view ).invert();
const mid = ( 32 * W + 32 ) * 4;

ex.setReflectionCaptures( [] );
{

	const enc = backend.createCommandEncoder();
	ex.encodeReflectionCaptures( enc, { hdrView: hdrTex.createView(), normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements, strength: 0.8 } );
	backend.submit( enc.finish() );

}
const pxOff = readRgba8( backend, outTex, W, H );

ex.setReflectionCaptures( [ {
	position: [ 0, 0, 2.9 ], radius: 10.0, boxProjected: true,
	boxMin: [ - 4, - 4, 0 ], boxMax: [ 4, 4, 6 ],
	color: [ 0.4, 0.7, 1.0 ], brightness: 1.5, blendWeight: 1.0
} ] );
{

	const enc = backend.createCommandEncoder();
	ex.encodeReflectionCaptures( enc, { hdrView: hdrTex.createView(), normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements, strength: 0.8 } );
	backend.submit( enc.finish() );

}
const pxOn = readRgba8( backend, outTex, W, H );
assert.ok( pxOn[ mid + 2 ] > pxOff[ mid + 2 ] + 20, `ReflectionCapture should add sky-blue reflection: off=${pxOff[ mid + 2 ]} -> on=${pxOn[ mid + 2 ]}` );
console.log( `[PASS] GPU Box-Projected ReflectionCapture A/B: RGB [${pxOff[ mid ]},${pxOff[ mid + 1 ]},${pxOff[ mid + 2 ]}] -> [${pxOn[ mid ]},${pxOn[ mid + 1 ]},${pxOn[ mid + 2 ]}]` );
