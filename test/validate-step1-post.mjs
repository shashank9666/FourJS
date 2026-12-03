import assert from 'node:assert/strict';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import WGPUPhysicalCamera from '../src/renderers/wgpu/WGPUPhysicalCamera.js';
import { PostProcessVolume, PostProcessVolumeManager } from '../src/renderers/wgpu/WGPUPostProcessVolume.js';
import { WGPUPostPipeline } from '../src/renderers/wgpu/WGPUPost.js';

function writeHdrSolid( backend, tex, w, h, r, g, b ) {

	// Helper: render solid HDR color into rgba16float texture via fullscreen pass
	const wgsl = `
struct U { col: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  return vec4<f32>(p[i], 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4<f32> { return u.col; }
`;
	const sh = backend.createShaderModule( wgsl );
	const pipe = backend.createFullscreenPipeline( sh, 'vs', 'fs', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( new Float32Array( [ r, g, b, 1.0 ] ).buffer ) );
	const bg = backend.createUniformBindGroup( pipe, buf );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( tex.createView(), pipe, bg );
	backend.submit( enc.finish() );

}

function writeHdrSplitAndChecker( backend, hdrTex, depthTex ) {

	// Left half: bright (16,16,16), Right half: dark (0.04,0.04,0.04) with high-freq checker on top half
	const wgsl = `
struct U { params: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}
@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let checker = ((u32(i.uv.x * 64.0) + u32(i.uv.y * 64.0)) & 1u) == 0u;
  if (i.uv.y < 0.5) {
    let v = select(0.1, 4.0, checker);
    return vec4<f32>(v, v * 0.9, v * 0.8, 1.0);
  }
  let base = select(0.04, 16.0, i.uv.x < 0.5);
  return vec4<f32>(base, base, base, 1.0);
}
`;
	const sh = backend.createShaderModule( wgsl );
	const pipe = backend.createFullscreenPipeline( sh, 'vs', 'fs', 'rgba16float' );
	const buf = backend.createBuffer( 16, 0x40 | 0x08, false );
	const bg = backend.createUniformBindGroup( pipe, buf );

	// Render depth via simple clear + half-screen quad? Even simpler: clear depth to 0.99 (far) using renderGeometry or renderClearAndDraw.
	// Wait: depthTex is depth24plus; we can clear it to far or leave default via renderShadow if needed.
	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( hdrTex.createView(), pipe, bg );
	backend.submit( enc.finish() );

}

function readRgba8( backend, tex, w, h ) {

	const bpr = Math.ceil( ( w * 4 ) / 256 ) * 256;
	const rb = backend.createBuffer( bpr * h, 0x08 | 0x01, false );
	const enc = backend.createCommandEncoder();
	enc.copyTextureToBuffer( tex, rb, bpr );
	backend.submit( enc.finish() );
	const raw = backend.readBuffer( rb );
	const out = new Uint8Array( w * h * 4 );
	for ( let y = 0; y < h; y ++ ) {

		out.set( raw.subarray( y * bpr, y * bpr + w * 4 ), y * w * 4 );

	}

	return out;

}

// 1. PhysicalCamera unit checks
{

	const cam = new WGPUPhysicalCamera( { fStop: 16, shutterSpeed: 1 / 125, iso: 100, focalLength: 50, sensorHeight: 24 } );
	const ev = cam.getEV100();
	assert.ok( Math.abs( ev - 14.96578 ) < 0.05, `Sunny 16 EV100 expected ~14.97, got ${ev}` );
	const exp1 = cam.getExposure();
	cam.iso = 200;
	const exp2 = cam.getExposure();
	assert.ok( Math.abs( exp2 / exp1 - 2.0 ) < 1e-4, 'Doubling ISO must double exposure' );
	const fov = cam.getVerticalFOV();
	assert.ok( Math.abs( fov - 26.99 ) < 0.2, `50mm/24mm vFOV expected ~27 deg, got ${fov}` );
	const cocOn = cam.getCoCParams( 1280, 720, 0.1, 100 );
	assert.ok( cocOn[ 6 ] > 0, 'DOF enabled must report positive maxBokehRadius' );
	cam.dofEnabled = false;
	const cocOff = cam.getCoCParams( 1280, 720, 0.1, 100 );
	assert.equal( cocOff[ 6 ], 0, 'DOF disabled must report 0 maxBokehRadius' );
	console.log( '[PASS] PhysicalCamera math & CoC params' );

}

// 2. PostProcessVolume blending & priority checks
{

	const mgr = new PostProcessVolumeManager();
	mgr.addVolume( new PostProcessVolume( {
		unbound: true,
		priority: 0,
		settings: { bloomStrength: 0.05, vignette: 0.1, tonemap: 'aces' }
	} ) );
	mgr.addVolume( new PostProcessVolume( {
		unbound: false,
		priority: 10,
		blendRadius: 2.0,
		boxMin: [ - 2, - 2, - 2 ],
		boxMax: [ 2, 2, 2 ],
		settings: { bloomStrength: 0.45, vignette: 0.5, tonemap: 'agx' },
		postProcessMaterials: [ { name: 'CustomGrade' } ]
	} ) );

	const inside = mgr.evaluate( [ 0, 0, 0 ] );
	assert.ok( Math.abs( inside.bloomStrength - 0.45 ) < 1e-4 );
	assert.equal( inside.tonemap, 'agx' );
	assert.equal( inside.postProcessMaterials.length, 1 );

	const mid = mgr.evaluate( [ 3, 0, 0 ] ); // dist = 1.0 -> weight = 0.5
	assert.ok( Math.abs( mid.bloomStrength - 0.25 ) < 1e-4, `Expected 0.25 at blend 0.5, got ${mid.bloomStrength}` );

	const outside = mgr.evaluate( [ 5, 0, 0 ] );
	assert.ok( Math.abs( outside.bloomStrength - 0.05 ) < 1e-4 );
	assert.equal( outside.tonemap, 'aces' );
	assert.equal( outside.postProcessMaterials.length, 0 );
	console.log( '[PASS] PostProcessVolumeManager blending & priority' );

}

// 3. Hardware GPU verification
const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
console.log( 'GPU:', backend.adapterInfo.name, backend.adapterInfo.backend );

const W = 256, H = 256;
const post = new WGPUPostPipeline( backend ).init( W, H, 'rgba8unorm' );
const hdrTex = backend.createTexture( W, H, 'rgba16float', 0x10 | 0x04 | 0x01 );
const hdrView = hdrTex.createView();
const outTex = backend.createTexture( W, H, 'rgba8unorm', 0x10 | 0x04 | 0x01 );
const outView = outTex.createView();

// 3A. AutoExposure adaptation bright -> dark
writeHdrSolid( backend, hdrTex, W, H, 16.0, 16.0, 16.0 );
for ( let f = 0; f < 10; f ++ ) {

	const enc = backend.createCommandEncoder();
	post.encode( enc, {
		hdrView, outView, dt: 0.25, resetExposure: f === 0,
		settings: { autoExposureEnabled: true, localExposureEnabled: false, dofEnabled: false, tonemap: 'agx', minExposure: 0.01, maxExposure: 16.0 }
	} );
	backend.submit( enc.finish() );

}

function readExposureBuf( backend, expBuf ) {

	const rb = backend.createBuffer( 16, 0x08 | 0x01, false );
	const enc = backend.createCommandEncoder();
	enc.copyBufferToBuffer( expBuf, rb, 16 );
	backend.submit( enc.finish() );
	const raw = backend.readBuffer( rb );
	return new Float32Array( raw.buffer, raw.byteOffset, 4 );

}

const brightExpBuf = readExposureBuf( backend, post.exposureBuf );
const brightAdapted = brightExpBuf[ 0 ];
assert.ok( brightAdapted < 0.2, `Bright scene should adapt exposure down (<0.2), got ${brightAdapted}` );

writeHdrSolid( backend, hdrTex, W, H, 0.02, 0.02, 0.02 );
for ( let f = 0; f < 15; f ++ ) {

	const enc = backend.createCommandEncoder();
	post.encode( enc, {
		hdrView, outView, dt: 0.25, resetExposure: false,
		settings: { autoExposureEnabled: true, localExposureEnabled: false, dofEnabled: false, tonemap: 'agx', minExposure: 0.01, maxExposure: 16.0 }
	} );
	backend.submit( enc.finish() );

}

const darkExpBuf = readExposureBuf( backend, post.exposureBuf );
const darkAdapted = darkExpBuf[ 0 ];
assert.ok( darkAdapted > brightAdapted * 4.0, `Dark scene should adapt exposure up (bright=${brightAdapted}, dark=${darkAdapted})` );
console.log( `[PASS] GPU AutoExposure adaptation: bright=${brightAdapted.toFixed( 4 )} -> dark=${darkAdapted.toFixed( 4 )}` );

// 3B. LocalExposure A/B: shadow lift + highlight compression
writeHdrSplitAndChecker( backend, hdrTex, post.dummyDepthTex );
{

	const encA = backend.createCommandEncoder();
	post.encode( encA, {
		hdrView, outView,
		settings: { autoExposureEnabled: false, exposure: 0.5, localExposureEnabled: false, dofEnabled: false, tonemap: 'aces' }
	} );
	backend.submit( encA.finish() );
	const pxA = readRgba8( backend, outTex, W, H );

	const encB = backend.createCommandEncoder();
	post.encode( encB, {
		hdrView, outView,
		settings: {
			autoExposureEnabled: false, exposure: 0.5, localExposureEnabled: true,
			highlightContrastScale: 0.45, shadowContrastScale: 0.45, detailStrength: 1.0,
			dofEnabled: false, tonemap: 'aces'
		}
	} );
	backend.submit( encB.finish() );
	const pxB = readRgba8( backend, outTex, W, H );

	// Sample dark bottom-right (x=192, y=192) and bright bottom-left (x=64, y=192)
	const darkIdx = ( 192 * W + 192 ) * 4;
	const brightIdx = ( 192 * W + 64 ) * 4;
	assert.ok( pxB[ darkIdx ] > pxA[ darkIdx ], `LocalExposure should lift shadows: A=${pxA[ darkIdx ]} vs B=${pxB[ darkIdx ]}` );
	assert.ok( pxB[ brightIdx ] < pxA[ brightIdx ], `LocalExposure should compress highlights: A=${pxA[ brightIdx ]} vs B=${pxB[ brightIdx ]}` );
	console.log( `[PASS] GPU LocalExposure A/B: shadow ${pxA[ darkIdx ]}->${pxB[ darkIdx ]}, highlight ${pxA[ brightIdx ]}->${pxB[ brightIdx ]}` );

}

// 3C. ToneMapping A/B (ACES vs AgX on saturated HDR red-orange)
writeHdrSolid( backend, hdrTex, W, H, 8.0, 2.0, 0.2 );
{

	const encA = backend.createCommandEncoder();
	post.encode( encA, { hdrView, outView, settings: { autoExposureEnabled: false, exposure: 1.0, localExposureEnabled: false, tonemap: 'aces' } } );
	backend.submit( encA.finish() );
	const pxAces = readRgba8( backend, outTex, W, H );

	const encB = backend.createCommandEncoder();
	post.encode( encB, { hdrView, outView, settings: { autoExposureEnabled: false, exposure: 1.0, localExposureEnabled: false, tonemap: 'agx' } } );
	backend.submit( encB.finish() );
	const pxAgx = readRgba8( backend, outTex, W, H );

	assert.ok( pxAces[ 0 ] !== pxAgx[ 0 ] || pxAces[ 1 ] !== pxAgx[ 1 ], 'ACES and AgX should produce distinct tone curves' );
	console.log( `[PASS] GPU ToneMapping A/B: ACES=${[ pxAces[ 0 ], pxAces[ 1 ], pxAces[ 2 ] ]} vs AgX=${[ pxAgx[ 0 ], pxAgx[ 1 ], pxAgx[ 2 ] ]}` );

}

// 3D. Physical DOF A/B (in-focus vs out-of-focus on checkerboard top half)
writeHdrSplitAndChecker( backend, hdrTex, post.dummyDepthTex );
{

	const measureContrast = ( px ) => {

		let diffSum = 0;
		for ( let y = 16; y < 96; y ++ ) {

			for ( let x = 16; x < W - 16; x ++ ) {

				const i0 = ( y * W + x ) * 4;
				const i1 = ( y * W + x + 1 ) * 4;
				diffSum += Math.abs( px[ i0 ] - px[ i1 ] );

			}

		}

		return diffSum / ( 80 * ( W - 32 ) );

	};

	const physCam = new WGPUPhysicalCamera( { fStop: 1.4, focalLength: 50.0, focusDistance: 0.1, maxBokehRadius: 8.0, dofEnabled: true } );
	const encInFocus = backend.createCommandEncoder();
	post.encode( encInFocus, {
		hdrView, outView, physicalCamera: physCam, near: 0.1, far: 100.0,
		settings: { autoExposureEnabled: false, exposure: 0.5, localExposureEnabled: false, dofEnabled: true, tonemap: 'aces' }
	} );
	backend.submit( encInFocus.finish() );
	const cIn = measureContrast( readRgba8( backend, outTex, W, H ) );

	physCam.focusDistance = 10.0;
	const encOutFocus = backend.createCommandEncoder();
	post.encode( encOutFocus, {
		hdrView, outView, physicalCamera: physCam, near: 0.1, far: 100.0,
		settings: { autoExposureEnabled: false, exposure: 0.5, localExposureEnabled: false, dofEnabled: true, tonemap: 'aces' }
	} );
	backend.submit( encOutFocus.finish() );
	const cOut = measureContrast( readRgba8( backend, outTex, W, H ) );

	assert.ok( cOut < cIn * 0.5, `Out-of-focus DOF should blur checkerboard contrast: in=${cIn.toFixed( 2 )}, out=${cOut.toFixed( 2 )}` );
	console.log( `[PASS] GPU Physical DOF A/B: in-focus contrast=${cIn.toFixed( 2 )} -> out-of-focus=${cOut.toFixed( 2 )}` );

}
