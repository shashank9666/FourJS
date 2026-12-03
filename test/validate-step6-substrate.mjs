import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUSubstrate, { SHADING_MODELS, SubstrateSlab, SubsurfaceProfile } from '../src/renderers/wgpu/WGPUSubstrate.js';
import { Matrix4 } from '../src/math/Matrix4.js';

function fillAlbedoNormal( backend, albTex, nrmTex ) {

	const wgsl = `
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut; o.pos = vec4<f32>(p[i], 0.0, 1.0); o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5; return o;
}
@fragment fn fs_alb(i: VSOut) -> @location(0) vec4<f32> {
  let edge = select(0.2, 1.0, i.uv.x < 0.5);
  return vec4<f32>(edge, 0.6, 0.5, 1.0);
}
@fragment fn fs_nrm() -> @location(0) vec4<f32> { return vec4<f32>(0.5, 0.5, 1.0, 1.0); }
`;
	const sh = backend.createShaderModule( wgsl );
	const pA = backend.createFullscreenPipeline( sh, 'vs', 'fs_alb', 'rgba8unorm' );
	const pN = backend.createFullscreenPipeline( sh, 'vs', 'fs_nrm', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( albTex.createView(), pA, backend.createUniformBindGroup( pA, buf ) );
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

const W = 128, H = 128;
const albTex = backend.createTexture( W, H, 'rgba8unorm', 0x10 | 0x04 );
const nrmTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const depTex = backend.createTexture( W, H, 'depth24plus', 0x10 | 0x04 );
const shadeTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
const ssssTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 );
fillAlbedoNormal( backend, albTex, nrmTex );

const view = new Matrix4().makeTranslation( 0, 0, - 3 );
const proj = new Matrix4().makePerspective( - 1, 1, 1, - 1, 0.1, 20.0 );
const invVP = new Matrix4().multiplyMatrices( proj, view ).invert();

const sub = new WGPUSubstrate( backend );
sub.slabs = [
	new SubstrateSlab( { baseColor: [ 0.9, 0.5, 0.4 ], roughness: 0.25, clearcoat: 0.9, sheen: 0.7, coverage: 0.65, shadingModel: SHADING_MODELS.ClearCoat } ),
	new SubstrateSlab( { baseColor: [ 0.85, 0.65, 0.55 ], roughness: 0.45, coverage: 1.0, shadingModel: SHADING_MODELS.Subsurface, sssProfileId: 0 } )
];
sub.sssProfiles = [
	new SubsurfaceProfile( { radiusRGB: [ 2.5, 0.8, 0.2 ], scatterColor: [ 1.0, 0.3, 0.15 ], strength: 1.0 } )
];
sub.init( 'rgba16float' );

// 1. Evaluate all shading models
const midIdx = ( 64 * W + 32 ) * 4;
const modelNames = [ 'DefaultLit', 'Subsurface', 'ClearCoat', 'Hair', 'Cloth', 'Eye', 'TwoSidedFoliage', 'ThinTranslucent', 'SingleLayerWater' ];
const results = {};
for ( const name of modelNames ) {

	const enc = backend.createCommandEncoder();
	sub.encodeShade( enc, {
		albedoView: albTex.createView(), normalView: nrmTex.createView(),
		depthView: depTex.createView(), outView: shadeTex.createView(),
		invVP: invVP.elements, lightDir: [ 0.3, 0.5, 0.8 ], lightIntensity: 2.0,
		shadingOverride: SHADING_MODELS[ name ]
	} );
	backend.submit( enc.finish() );
	const px = readRgba8( backend, shadeTex, W, H );
	results[ name ] = [ px[ midIdx ], px[ midIdx + 1 ], px[ midIdx + 2 ] ];
	assert.ok( results[ name ][ 0 ] > 0 || results[ name ][ 1 ] > 0 || results[ name ][ 2 ] > 0, `${name} produced black output` );

}

console.log( '[PASS] GPU Substrate all 9 shading models non-zero:', Object.entries( results ).map( ( [ k, v ] ) => `${k}=[${v}]` ).join( ', ' ) );

// 2. SSSS per-channel RGB blur A/B across sharp vertical step at x=64
{

	const enc0 = backend.createCommandEncoder();
	sub.encodeSSSS( enc0, { srcView: albTex.createView(), albedoView: albTex.createView(), depthView: depTex.createView(), outView: ssssTex.createView(), profileIndex: 0, dir: [ 1, 0 ], enabled: false } );
	backend.submit( enc0.finish() );
	const pxOff = readRgba8( backend, ssssTex, W, H );

	const enc1 = backend.createCommandEncoder();
	sub.encodeSSSS( enc1, { srcView: albTex.createView(), albedoView: albTex.createView(), depthView: depTex.createView(), outView: ssssTex.createView(), profileIndex: 0, dir: [ 1, 0 ], enabled: true } );
	backend.submit( enc1.finish() );
	const pxOn = readRgba8( backend, ssssTex, W, H );

	// Just right of the x=64 edge (x=66), red channel (radius 2.5) should bleed significantly more than off
	const edgeRight = ( 64 * W + 66 ) * 4;
	assert.ok( pxOn[ edgeRight ] > pxOff[ edgeRight ], `SSSS should bleed red channel across edge: off=${pxOff[ edgeRight ]} -> on=${pxOn[ edgeRight ]}` );
	console.log( `[PASS] GPU SSSS per-channel RGB scatter A/B: R at edge+2px ${pxOff[ edgeRight ]} -> ${pxOn[ edgeRight ]}` );

}
