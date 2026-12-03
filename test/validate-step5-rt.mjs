import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPURayTracing from '../src/renderers/wgpu/WGPURayTracing.js';
import { Matrix4 } from '../src/math/Matrix4.js';

function fillSurface( backend, hdrTex, normalTex ) {

	const wgsl = `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  return vec4<f32>(p[i], 0.0, 1.0);
}
@fragment fn fs_hdr() -> @location(0) vec4<f32> { return vec4<f32>(0.5, 0.5, 0.5, 1.0); }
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
const rt = new WGPURayTracing( backend ).init( W, H, 'rgba16float' );
console.log( `Hardware RT supported: ${rt.hardwareRTSupported}, active mode: ${rt.mode}` );

// Scene: large bright emissive blocker quad in front of camera (z=3.4)
const tris = [
	{ v0: [ - 2, - 2, 3.4 ], v1: [ 2, - 2, 3.4 ], v2: [ 2, 2, 3.4 ], albedo: [ 1.0, 0.3, 0.1 ], emissive: 2.0 },
	{ v0: [ - 2, - 2, 3.4 ], v1: [ 2, 2, 3.4 ], v2: [ - 2, 2, 3.4 ], albedo: [ 1.0, 0.3, 0.1 ], emissive: 2.0 }
];
const bvhStats = rt.setSceneTriangles( tris );
assert.equal( bvhStats.triCount, 2 );
assert.ok( bvhStats.nodeCount >= 1 );

const hdrTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const nrmTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const outTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
fillSurface( backend, hdrTex, nrmTex );

const view = new Matrix4().makeTranslation( 0, 0, - 3 );
const proj = new Matrix4().makePerspective( - 1, 1, 1, - 1, 0.1, 20.0 );
const invVP = new Matrix4().multiplyMatrices( proj, view ).invert();
const midIdx = ( 64 * W + 64 ) * 4;

// 1. RT Off vs RT Shadows (mode 1)
const runMode = ( mode ) => {

	const enc = backend.createCommandEncoder();
	rt.encodeDeferredRT( enc, {
		mode, hdrView: hdrTex.createView(), normalView: nrmTex.createView(),
		depthView: depTex.createView(), outView: outTex.createView(),
		invVP: invVP.elements, lightDir: [ 0, 0, 1 ], aoRadius: 2.0, maxDist: 10.0
	} );
	backend.submit( enc.finish() );
	return readRgba8( backend, outTex, W, H );

};

const pxOff = runMode( 0 );
const pxShadow = runMode( 1 );
const pxAO = runMode( 2 );
const pxRefl = runMode( 3 );
const pxGI = runMode( 4 );

assert.ok( pxShadow[ midIdx ] < pxOff[ midIdx ] * 0.25, `RT shadow should darken occluded pixel: off=${pxOff[ midIdx ]}, shadow=${pxShadow[ midIdx ]}` );
assert.ok( pxAO[ midIdx ] < pxOff[ midIdx ], `RT AO should darken near occluder: off=${pxOff[ midIdx ]}, ao=${pxAO[ midIdx ]}` );
assert.ok( pxRefl[ midIdx ] > pxOff[ midIdx ], `RT reflection should reflect emissive quad: off=${pxOff[ midIdx ]}, refl=${pxRefl[ midIdx ]}` );
assert.ok( pxGI[ midIdx ] > pxOff[ midIdx ], `RT GI should bounce warm light from emissive quad: off=${pxOff[ midIdx ]}, gi=${pxGI[ midIdx ]}` );
console.log( `[PASS] GPU RT Shadows A/B: ${pxOff[ midIdx ]} -> ${pxShadow[ midIdx ]}` );
console.log( `[PASS] GPU RT AO A/B: ${pxOff[ midIdx ]} -> ${pxAO[ midIdx ]}` );
console.log( `[PASS] GPU RT Reflections A/B: ${pxOff[ midIdx ]} -> ${pxRefl[ midIdx ]}` );
console.log( `[PASS] GPU RT GI A/B: ${pxOff[ midIdx ]} -> ${pxGI[ midIdx ]}` );

// 2. Progressive PathTracer reference mode (4 samples)
for ( let s = 0; s < 4; s ++ ) {

	const enc = backend.createCommandEncoder();
	rt.encodePathTracer( enc, { camPos: [ 0, 0, 0 ], camForward: [ 0, 0, 1 ], camRight: [ 1, 0, 0 ], camUp: [ 0, 1, 0 ], reset: s === 0, maxBounces: 2 } );
	backend.submit( enc.finish() );

}
const rbPT = backend.createBuffer( W * H * 16, 0x08 | 0x01, false );
{

	const enc = backend.createCommandEncoder();
	enc.copyBufferToBuffer( rt.outBuf, rbPT, W * H * 16 );
	backend.submit( enc.finish() );

}
const ptPixels = new Float32Array( backend.readBuffer( rbPT ).buffer );
const ptCenter = ( 64 * W + 64 ) * 4;
assert.ok( Number.isFinite( ptPixels[ ptCenter ] ) && ptPixels[ ptCenter ] > 0.5, `PathTracer center pixel should hit emissive quad (>0.5), got ${ptPixels[ ptCenter ]}` );
console.log( `[PASS] GPU PathTracer (4 spp): center RGB=[${ptPixels[ ptCenter ].toFixed( 2 )}, ${ptPixels[ ptCenter + 1 ].toFixed( 2 )}, ${ptPixels[ ptCenter + 2 ].toFixed( 2 )}]` );
