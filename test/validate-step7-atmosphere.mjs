import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUAtmosphere from '../src/renderers/wgpu/WGPUAtmosphere.js';
import { Matrix4 } from '../src/math/Matrix4.js';

function fillScene( backend, hdrTex ) {

	const wgsl = `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  return vec4<f32>(p[i], 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4<f32> { return vec4<f32>(0.2, 0.2, 0.2, 1.0); }
`;
	const sh = backend.createShaderModule( wgsl );
	const pipe = backend.createFullscreenPipeline( sh, 'vs', 'fs', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( hdrTex.createView(), pipe, backend.createUniformBindGroup( pipe, buf ) );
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
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const outTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
fillScene( backend, hdrTex );

const view = new Matrix4().makeTranslation( 0, 0, - 3 );
const proj = new Matrix4().makePerspective( - 1, 1, 1, - 1, 0.1, 20.0 );
const invVP = new Matrix4().multiplyMatrices( proj, view ).invert();

const atmo = new WGPUAtmosphere( backend ).init( 'rgba16float' );
const midIdx = ( 64 * W + 64 ) * 4;

// 1. SkyLight recapture + Fog / LocalFogVolume A/B
atmo.setSunAngles( 60, 10 );
assert.equal( atmo.skyLightNeedsRecapture, true );
atmo.fogDensity = 0.0;
atmo.aerialPerspectiveStrength = 0.0;
atmo.setLocalFogVolumes( [] );
{

	const enc = backend.createCommandEncoder();
	atmo.encode( enc, { hdrView: hdrTex.createView(), depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements } );
	backend.submit( enc.finish() );

}
assert.equal( atmo.skyLightNeedsRecapture, false );
const pxClear = readRgba8( backend, outTex, W, H );

// Enable LocalFogVolume around camera/near plane (z=2.9)
atmo.fogDensity = 0.35;
atmo.aerialPerspectiveStrength = 1.0;
atmo.setLocalFogVolumes( [ { center: [ 0, 0, 2.9 ], radius: 5.0, color: [ 0.5, 0.7, 1.0 ], density: 0.7 } ] );
{

	const enc = backend.createCommandEncoder();
	atmo.encode( enc, { hdrView: hdrTex.createView(), depthView: depTex.createView(), outView: outTex.createView(), invVP: invVP.elements } );
	backend.submit( enc.finish() );

}
const pxFog = readRgba8( backend, outTex, W, H );
assert.ok( pxFog[ midIdx + 2 ] > pxClear[ midIdx + 2 ] + 20, `Fog + LocalFogVolume should shift blue channel up: clear=${pxClear[ midIdx + 2 ]} -> fog=${pxFog[ midIdx + 2 ]}` );
console.log( `[PASS] GPU SkyAtmosphere + LocalFogVolume A/B: RGB [${pxClear[ midIdx ]},${pxClear[ midIdx + 1 ]},${pxClear[ midIdx + 2 ]}] -> [${pxFog[ midIdx ]},${pxFog[ midIdx + 1 ]},${pxFog[ midIdx + 2 ]}]` );
