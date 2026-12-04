import assert from 'node:assert/strict';
import { Box3, Vector3 } from 'three';
import { texture } from 'three/tsl';
import { DataTexture, RGBAFormat, HalfFloatType } from 'three/webgpu';
import AutoExposureNode, { autoExposure } from '../examples/jsm/tsl/display/AutoExposureNode.js';
import LocalExposureNode, { localExposure } from '../examples/jsm/tsl/display/LocalExposureNode.js';
import PhysicalCamera from '../examples/jsm/cameras/PhysicalCamera.js';
import { PostProcessVolume, PostProcessVolumeManager } from '../examples/jsm/postprocessing/PostProcessVolume.js';

// 1. PhysicalCamera
const cam = new PhysicalCamera( 50, 16 / 9, 0.1, 1000 );
assert.equal( cam.isPhysicalCamera, true );
assert.ok( Math.abs( cam.fov - 26.99 ) < 0.2, `Expected ~27 deg vFOV, got ${cam.fov}` );
cam.fStop = 16;
cam.shutterSpeed = 1 / 125;
cam.iso = 100;
assert.ok( Math.abs( cam.getEV100() - 14.96578 ) < 0.05 );
assert.ok( cam.getExposure() > 0 );
console.log( '[PASS] WebGPU/TSL PhysicalCamera' );

// 2. PostProcessVolumeManager with Box3
const mgr = new PostProcessVolumeManager();
mgr.addVolume( new PostProcessVolume( { unbound: true, priority: 0, settings: { bloomStrength: 0.1, vignette: 0.1 } } ) );
mgr.addVolume( new PostProcessVolume( {
	unbound: false,
	priority: 5,
	blendRadius: 2.0,
	bounds: new Box3( new Vector3( - 1, - 1, - 1 ), new Vector3( 1, 1, 1 ) ),
	settings: { bloomStrength: 0.5, vignette: 0.3 }
} ) );
assert.ok( Math.abs( mgr.evaluate( new Vector3( 0, 0, 0 ) ).bloomStrength - 0.5 ) < 1e-4 );
assert.ok( Math.abs( mgr.evaluate( new Vector3( 2, 0, 0 ) ).bloomStrength - 0.3 ) < 1e-4 );
assert.ok( Math.abs( mgr.evaluate( new Vector3( 4, 0, 0 ) ).bloomStrength - 0.1 ) < 1e-4 );
console.log( '[PASS] WebGPU/TSL PostProcessVolumeManager' );

// 3. AutoExposureNode & LocalExposureNode construction + TSL setup()
const dummyTex = new DataTexture( new Uint16Array( 4 ), 1, 1, RGBAFormat, HalfFloatType );
const texNode = texture( dummyTex );

const ae = autoExposure( texNode, { minExposure: 0.25, maxExposure: 8.0 } );
assert.equal( ae.type || AutoExposureNode.type, 'AutoExposureNode' );
const aeOut = ae.setup();
assert.ok( aeOut && aeOut.isNode, 'AutoExposureNode.setup() must return a TSL Node' );
ae.dispose();

const le = localExposure( texNode, { highlightContrastScale: 0.6, shadowContrastScale: 0.8 } );
assert.equal( le.type || LocalExposureNode.type, 'LocalExposureNode' );
const leOut = le.setup();
assert.ok( leOut && leOut.isNode, 'LocalExposureNode.setup() must return a TSL Node' );
console.log( '[PASS] TSL AutoExposureNode & LocalExposureNode setup()' );
