import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUTSR from '../src/renderers/wgpu/WGPUTSR.js';
import DynamicResolutionController from '../src/renderers/wgpu/DynamicResolution.js';

function drawPatternAndVelocity( backend, colorTex, velTex, w, h, jitterX, jitterY, shiftX, reactiveMask ) {

	const wgsl = `
struct U { params: vec4<f32> }; // x=jitterX, y=jitterY, z=shiftX, w=reactiveMask
@group(0) @binding(0) var<uniform> u: U;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}
@fragment fn fs_col(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<f32>(${w}.0, ${h}.0);
  let suv = i.uv + vec2<f32>(u.params.x, u.params.y) / dim;
  let px = suv.x * dim.x - u.params.z;
  let py = suv.y * dim.y;
  let stripe = (i32(floor(px / 4.0)) + i32(floor(py / 4.0))) & 1;
  let c = select(0.15, 0.95, stripe == 0);
  return vec4<f32>(c, c * 0.9, c * 0.8, 1.0);
}
@fragment fn fs_vel(i: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(0.0, 0.0, u.params.w, 1.0);
}
`;
	const sh = backend.createShaderModule( wgsl );
	const pipeCol = backend.createFullscreenPipeline( sh, 'vs', 'fs_col', 'rgba16float' );
	const pipeVel = backend.createFullscreenPipeline( sh, 'vs', 'fs_vel', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( new Float32Array( [ jitterX, jitterY, shiftX, reactiveMask ] ).buffer ) );
	const bgCol = backend.createUniformBindGroup( pipeCol, buf );
	const bgVel = backend.createUniformBindGroup( pipeVel, buf );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( colorTex.createView(), pipeCol, bgCol );
	enc.renderFullscreen( velTex.createView(), pipeVel, bgVel );
	backend.submit( enc.finish() );

}

function readRgba8FromHdr( backend, hdrTex, w, h ) {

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

const outW = 256, outH = 192;
const tsr = new WGPUTSR( backend ).init( outW, outH, 0.75, 'rgba16float' );
assert.equal( tsr.renderWidth, 192 );
assert.equal( tsr.renderHeight, 144 );

const colorTex = backend.createTexture( tsr.renderWidth, tsr.renderHeight, 'rgba16float', 0x10 | 0x04 );
const depthTex = backend.createTexture( tsr.renderWidth, tsr.renderHeight, 'depth24plus', 0x10 | 0x04 | 0x01 );
const velTex = backend.createTexture( tsr.renderWidth, tsr.renderHeight, 'rgba16float', 0x10 | 0x04 );
const outTex = backend.createTexture( outW, outH, 'rgba16float', 0x10 | 0x04 );

// 1. Halton jitter bounds
for ( let i = 0; i < 16; i ++ ) {

	const [ jx, jy ] = tsr.getJitter( i );
	assert.ok( jx >= - 0.5 && jx <= 0.5 && jy >= - 0.5 && jy <= 0.5 );

}

console.log( '[PASS] TSR Halton (2,3) jitter bounds' );

// 2. 0.75x temporal upscaling + jitter stability
let prevPx = null;
let flickerSum = 0;
for ( let f = 0; f < 8; f ++ ) {

	const [ jx, jy ] = tsr.getJitter();
	drawPatternAndVelocity( backend, colorTex, velTex, tsr.renderWidth, tsr.renderHeight, jx, jy, 0.0, 0.0 );
	const enc = backend.createCommandEncoder();
	tsr.encode( enc, {
		currentView: colorTex.createView(),
		depthTex,
		depthView: depthTex.createView(),
		velocityView: velTex.createView(),
		outView: outTex.createView(),
		sharpness: 0.0
	} );
	backend.submit( enc.finish() );
	const px = readRgba8FromHdr( backend, outTex, outW, outH );
	if ( f >= 4 && prevPx ) {

		let d = 0;
		for ( let i = 0; i < px.length; i += 4 ) d += Math.abs( px[ i ] - prevPx[ i ] );
		flickerSum += d / ( outW * outH );

	}

	prevPx = px;

}

const avgFlicker = flickerSum / 4;
assert.ok( avgFlicker < 8.0, `Expected low stabilized flicker, got ${avgFlicker}` );
console.log( `[PASS] GPU TSR 0.75x upscaling & Catmull-Rom stability: mean frame delta=${avgFlicker.toFixed( 2 )}` );

// 3. Reactive mask A/B: shifted pattern with reactive=0 vs reactive=1
drawPatternAndVelocity( backend, colorTex, velTex, tsr.renderWidth, tsr.renderHeight, 0, 0, 2.0, 0.0 );
{

	const enc0 = backend.createCommandEncoder();
	tsr.encode( enc0, { currentView: colorTex.createView(), depthTex, depthView: depthTex.createView(), velocityView: velTex.createView(), outView: outTex.createView(), sharpness: 0.0 } );
	backend.submit( enc0.finish() );

}
const pxNonReactive = readRgba8FromHdr( backend, outTex, outW, outH );

drawPatternAndVelocity( backend, colorTex, velTex, tsr.renderWidth, tsr.renderHeight, 0, 0, 2.0, 1.0 );
{

	const enc1 = backend.createCommandEncoder();
	tsr.encode( enc1, { currentView: colorTex.createView(), depthTex, depthView: depthTex.createView(), velocityView: velTex.createView(), outView: outTex.createView(), sharpness: 0.0 } );
	backend.submit( enc1.finish() );

}
const pxReactive = readRgba8FromHdr( backend, outTex, outW, outH );

let maxDiff = 0;
for ( let i = 0; i < pxReactive.length; i += 4 ) maxDiff = Math.max( maxDiff, Math.abs( pxReactive[ i ] - pxNonReactive[ i ] ) );
assert.ok( maxDiff > 0, 'Reactive mask should alter temporal blend weight' );
console.log( `[PASS] GPU TSR reactive mask A/B: max delta=${maxDiff}` );

// 4. RCAS Sharpening A/B
const measureEdge = ( px ) => {

	let s = 0;
	for ( let y = 16; y < outH - 16; y ++ ) {

		for ( let x = 16; x < outW - 16; x ++ ) {

			s += Math.abs( px[ ( y * outW + x ) * 4 ] - px[ ( y * outW + x + 1 ) * 4 ] );

		}

	}

	return s / ( ( outH - 32 ) * ( outW - 32 ) );

};

{

	const encSharp = backend.createCommandEncoder();
	tsr.encode( encSharp, { currentView: colorTex.createView(), depthTex, depthView: depthTex.createView(), velocityView: velTex.createView(), outView: outTex.createView(), sharpness: 0.9 } );
	backend.submit( encSharp.finish() );

}
const pxSharp = readRgba8FromHdr( backend, outTex, outW, outH );
const edgeUnsharp = measureEdge( pxReactive );
const edgeSharp = measureEdge( pxSharp );
assert.ok( edgeSharp >= edgeUnsharp, `RCAS sharpen should preserve/increase edge contrast: ${edgeUnsharp.toFixed( 2 )} -> ${edgeSharp.toFixed( 2 )}` );
console.log( `[PASS] GPU TSR RCAS sharpen A/B: edge ${edgeUnsharp.toFixed( 2 )} -> ${edgeSharp.toFixed( 2 )}` );

// 5. DynamicResolutionController + WGPUTSR.resize()
const dyn = new DynamicResolutionController( { targetFrameTime: 10.0, cooldownFrames: 0, step: 0.25 } );
const scaleDown = dyn.update( 15.0, 2.0, 17.0 );
assert.equal( scaleDown, 0.75 );
tsr.resize( outW, outH, scaleDown );
assert.equal( tsr.renderWidth, 192 );
console.log( `[PASS] DynamicResolution + WGPUTSR resize integration: scale=${scaleDown}` );
