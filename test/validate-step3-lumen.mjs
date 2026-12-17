import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPULumen from '../src/renderers/wgpu/WGPULumen.js';
import { Matrix4 } from '../src/math/Matrix4.js';

function fillGBuffer( backend, hdrTex, emissiveTex, albedoTex, normalTex, emissiveScale, roughness ) {

	const wgsl = `
struct U { params: vec4<f32> }; // x=emissiveScale, y=roughness
@group(0) @binding(0) var<uniform> u: U;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}
@fragment fn fs_hdr(i: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(0.02, 0.02, 0.02, 1.0);
}
@fragment fn fs_emissive(i: VSOut) -> @location(0) vec4<f32> {
  let e = select(vec3<f32>(0.0), vec3<f32>(12.0, 3.0, 0.5) * u.params.x, i.uv.x < 0.55);
  return vec4<f32>(e, 1.0);
}
@fragment fn fs_albedo(i: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(0.8, 0.8, 0.8, u.params.y);
}
@fragment fn fs_normal(i: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(0.5, 0.5, 1.0, 1.0);
}
`;
	const sh = backend.createShaderModule( wgsl );
	const pHdr = backend.createFullscreenPipeline( sh, 'vs', 'fs_hdr', 'rgba16float' );
	const pEmi = backend.createFullscreenPipeline( sh, 'vs', 'fs_emissive', 'rgba16float' );
	const pAlb = backend.createFullscreenPipeline( sh, 'vs', 'fs_albedo', 'rgba8unorm' );
	const pNrm = backend.createFullscreenPipeline( sh, 'vs', 'fs_normal', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( new Float32Array( [ emissiveScale, roughness, 0, 0 ] ).buffer ) );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( hdrTex.createView(), pHdr, backend.createUniformBindGroup( pHdr, buf ) );
	enc.renderFullscreen( emissiveTex.createView(), pEmi, backend.createUniformBindGroup( pEmi, buf ) );
	enc.renderFullscreen( albedoTex.createView(), pAlb, backend.createUniformBindGroup( pAlb, buf ) );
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
const lumen = new WGPULumen( backend );
lumen.setQuality( 'high' );
assert.equal( lumen.quality, 'high' );
lumen.gridMin = [ - 4, - 2, - 4 ];
lumen.cellSize = 0.5;
lumen.init( 'rgba16float' );

const hdrTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const emiTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const albTex = backend.createTexture( W, H, 'rgba8unorm', 0x10 | 0x04 );
const nrmTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const outTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );

// Camera looking at z=0 from z=3: depth=0 maps to z~2.9 inside grid
const view = new Matrix4().makeTranslation( 0, 0, - 3 );
const proj = new Matrix4().makePerspective( - 1, 1, 1, - 1, 0.1, 20.0 );
const viewProj = new Matrix4().multiplyMatrices( proj, view );
const invVP = viewProj.clone().invert();

// 1. Baseline A: Lumen OFF
fillGBuffer( backend, hdrTex, emiTex, albTex, nrmTex, 1.0, 0.6 );
lumen.dynamicGIMethod = 'none';
lumen.reflectionMethod = 'none';
{

	const enc = backend.createCommandEncoder();
	lumen.encode( enc, {
		hdrView: hdrTex.createView(), emissiveView: emiTex.createView(), albedoView: albTex.createView(),
		normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(),
		invVP: invVP.elements, viewProj: viewProj.elements, reset: true
	} );
	backend.submit( enc.finish() );

}
const pxOff = readRgba8( backend, outTex, W, H );
const rightIdx = ( 64 * W + 96 ) * 4;

// 2. Lumen ON: emissive injection + multi-bounce propagation
lumen.dynamicGIMethod = 'lumen';
lumen.reflectionMethod = 'lumen';
for ( let f = 0; f < 6; f ++ ) {

	const enc = backend.createCommandEncoder();
	lumen.encode( enc, {
		hdrView: hdrTex.createView(), emissiveView: emiTex.createView(), albedoView: albTex.createView(),
		normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(),
		invVP: invVP.elements, viewProj: viewProj.elements, reset: f === 0
	} );
	backend.submit( enc.finish() );

}
const pxOn = readRgba8( backend, outTex, W, H );
assert.ok( pxOn[ rightIdx ] > pxOff[ rightIdx ] + 10, `Lumen emissive+propagation should light right side: off=${pxOff[ rightIdx ]}, on=${pxOn[ rightIdx ]}` );
assert.ok( pxOn[ rightIdx ] > pxOn[ rightIdx + 2 ], 'Warm emissive GI should tint right side warmer (R > B)' );
console.log( `[PASS] GPU Lumen emissive injection + multi-bounce A/B: R ${pxOff[ rightIdx ]} -> ${pxOn[ rightIdx ]}, B ${pxOn[ rightIdx + 2 ]}` );

// 3. Persistent radiance cache (emissive turned off, cache retains energy)
fillGBuffer( backend, hdrTex, emiTex, albTex, nrmTex, 0.0, 0.6 );
{

	const enc = backend.createCommandEncoder();
	lumen.encode( enc, {
		hdrView: hdrTex.createView(), emissiveView: emiTex.createView(), albedoView: albTex.createView(),
		normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(),
		invVP: invVP.elements, viewProj: viewProj.elements, reset: false
	} );
	backend.submit( enc.finish() );

}
const pxPersist = readRgba8( backend, outTex, W, H );
assert.ok( pxPersist[ rightIdx ] > pxOff[ rightIdx ] + 5, `Persistent radiance cache should retain GI: off=${pxOff[ rightIdx ]}, persist=${pxPersist[ rightIdx ]}` );
console.log( `[PASS] GPU Lumen persistent radiance cache: R=${pxPersist[ rightIdx ]} (baseline ${pxOff[ rightIdx ]})` );

// 4. Rough reflections A/B
lumen.dynamicGIMethod = 'none';
lumen.reflectionMethod = 'lumen';
{

	const enc = backend.createCommandEncoder();
	lumen.encode( enc, {
		hdrView: hdrTex.createView(), emissiveView: emiTex.createView(), albedoView: albTex.createView(),
		normalView: nrmTex.createView(), depthView: depTex.createView(), outView: outTex.createView(),
		invVP: invVP.elements, viewProj: viewProj.elements, reset: false
	} );
	backend.submit( enc.finish() );

}
const pxRefl = readRgba8( backend, outTex, W, H );
assert.ok( pxRefl[ rightIdx ] > pxOff[ rightIdx ], `Lumen rough reflections should add energy: off=${pxOff[ rightIdx ]}, refl=${pxRefl[ rightIdx ]}` );
console.log( `[PASS] GPU Lumen rough reflections A/B: R ${pxOff[ rightIdx ]} -> ${pxRefl[ rightIdx ]}` );
