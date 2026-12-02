import { performance } from 'perf_hooks';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();

const width = 800, height = 600;
const bytesPerRow = Math.ceil( ( width * 4 ) / 256 ) * 256;

const geo = new SphereGeometry( 0.48, 32, 24 );
const posAttr = geo.getAttribute( 'position' );
const normAttr = geo.getAttribute( 'normal' );
const idxAttr = geo.getIndex();

const vertexData = new Float32Array( posAttr.count * 6 );
for ( let i = 0; i < posAttr.count; i ++ ) {

	vertexData[ i * 6 + 0 ] = posAttr.getX( i );
	vertexData[ i * 6 + 1 ] = posAttr.getY( i );
	vertexData[ i * 6 + 2 ] = posAttr.getZ( i );
	vertexData[ i * 6 + 3 ] = normAttr.getX( i );
	vertexData[ i * 6 + 4 ] = normAttr.getY( i );
	vertexData[ i * 6 + 5 ] = normAttr.getZ( i );

}

const indexData = new Uint32Array( idxAttr.array );
const vertexBuffer = backend.createBuffer( vertexData.byteLength, 0x20 | 0x08 );
backend.wgpuDevice.writeBuffer( vertexBuffer, 0, Buffer.from( vertexData.buffer ) );
const indexBuffer = backend.createBuffer( indexData.byteLength, 0x10 | 0x08 );
backend.wgpuDevice.writeBuffer( indexBuffer, 0, Buffer.from( indexData.buffer ) );

const instanceCount = 20;
const storageFloats = new Float32Array( 16 + instanceCount * 8 );
for ( let i = 0; i < instanceCount; i ++ ) {

	const col = i % 5, row = Math.floor( i / 5 );
	const base = 16 + i * 8;
	storageFloats[ base + 0 ] = ( col - 2 ) * 1.35;
	storageFloats[ base + 1 ] = ( 1.5 - row ) * 1.25;
	storageFloats[ base + 2 ] = Math.sin( i * 0.7 ) * 0.8;
	storageFloats[ base + 3 ] = 1.0;
	storageFloats[ base + 4 ] = 1.0;
	storageFloats[ base + 5 ] = 0.4;
	storageFloats[ base + 6 ] = 0.2;
	storageFloats[ base + 7 ] = 1.0;

}
const storageBuffer = backend.createBuffer( storageFloats.byteLength, 0x80 | 0x08 );

const wgsl = `
struct Instance { pos: vec4<f32>, color: vec4<f32>, };
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance, 20>, };
@group(0) @binding(0) var<storage, read> scene: SceneData;
struct VSOut { @builtin(position) clipPos: vec4<f32>, @location(0) normal: vec3<f32>, @location(1) color: vec3<f32>, };
@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  var out: VSOut;
  let inst = scene.instances[idx];
  out.clipPos = scene.viewProj * vec4<f32>(position + inst.pos.xyz, 1.0);
  out.normal = normal; out.color = inst.color.rgb;
  return out;
}
@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let diff = max(dot(n, normalize(vec3<f32>(0.5, 0.8, 1.0))), 0.0);
  return vec4<f32>(in.color * (0.15 + 0.85 * diff), 1.0);
}
`;

const shader = backend.createShaderModule( wgsl );
const pipeline = backend.wgpuDevice.createMeshPipeline( shader, 'vs_main', 'fs_main', 'rgba8unorm' );
const bindGroup = backend.wgpuDevice.createStorageBindGroup( pipeline, storageBuffer );
const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 );
const colorView = colorTex.createView();
const depthTex = backend.createTexture( width, height, 'depth24plus', 0x10 );
const depthView = depthTex.createView();
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 );

const camera = new PerspectiveCamera( 45, width / height, 0.1, 100 );
camera.position.set( 0, 1.2, 8.5 );
camera.lookAt( 0, 0, 0 );
camera.updateMatrixWorld();
camera.updateProjectionMatrix();
storageFloats.set( camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse ).elements, 0 );
backend.wgpuDevice.writeBuffer( storageBuffer, 0, Buffer.from( storageFloats.buffer ) );

const FRAMES = 100;

// 1. GPU render + submit only (no CPU readback)
const t0 = performance.now();
for ( let f = 0; f < FRAMES; f ++ ) {

	const enc = backend.createCommandEncoder();
	enc.renderInstancedMesh( colorView, depthView, pipeline, bindGroup, vertexBuffer, indexBuffer, indexData.length, instanceCount );
	backend.submit( enc.finish() );

}
backend.wgpuDevice.poll( true );
const gpuMs = ( performance.now() - t0 ) / FRAMES;

// 2. Full render + CPU readback
const t1 = performance.now();
for ( let f = 0; f < FRAMES; f ++ ) {

	const enc = backend.createCommandEncoder();
	enc.renderInstancedMesh( colorView, depthView, pipeline, bindGroup, vertexBuffer, indexBuffer, indexData.length, instanceCount );
	enc.copyTextureToBuffer( colorTex, readback, bytesPerRow );
	backend.submit( enc.finish() );
	backend.readBuffer( readback );

}
const readbackMs = ( performance.now() - t1 ) / FRAMES;

console.log( `FourJS (native wgpu on ${backend.adapterInfo.name}):` );
console.log( `  GPU render+submit only : ${gpuMs.toFixed(2)} ms/frame (${( 1000 / gpuMs ).toFixed( 0 )} FPS)` );
console.log( `  Render + CPU readback  : ${readbackMs.toFixed(2)} ms/frame (${( 1000 / readbackMs ).toFixed( 0 )} FPS)` );
