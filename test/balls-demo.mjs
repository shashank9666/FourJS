import fs from 'fs';
import zlib from 'zlib';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

// Minimal pure-JS PNG encoder (RGBA8)
function writePNG( filename, width, height, rgba, bytesPerRow ) {

	function crc32( buf ) {

		let c = - 1;
		for ( let i = 0; i < buf.length; i ++ ) {

			c = ( c >>> 8 ) ^ crcTable[ ( c ^ buf[ i ] ) & 0xff ];

		}
		return ( c ^ - 1 ) >>> 0;

	}

	const crcTable = new Uint32Array( 256 );
	for ( let n = 0; n < 256; n ++ ) {

		let c = n;
		for ( let k = 0; k < 8; k ++ ) c = ( c & 1 ) ? ( 0xedb88320 ^ ( c >>> 1 ) ) : ( c >>> 1 );
		crcTable[ n ] = c;

	}

	function chunk( type, data ) {

		const len = Buffer.alloc( 4 );
		len.writeUInt32BE( data.length, 0 );
		const typeBuf = Buffer.from( type, 'ascii' );
		const crcBuf = Buffer.alloc( 4 );
		crcBuf.writeUInt32BE( crc32( Buffer.concat( [ typeBuf, data ] ) ), 0 );
		return Buffer.concat( [ len, typeBuf, data, crcBuf ] );

	}

	const raw = Buffer.alloc( height * ( 1 + width * 4 ) );
	for ( let y = 0; y < height; y ++ ) {

		const dstRow = y * ( 1 + width * 4 );
		raw[ dstRow ] = 0; // filter type 0
		rgba.copy( raw, dstRow + 1, y * bytesPerRow, y * bytesPerRow + width * 4 );

	}

	const ihdr = Buffer.alloc( 13 );
	ihdr.writeUInt32BE( width, 0 );
	ihdr.writeUInt32BE( height, 4 );
	ihdr[ 8 ] = 8; // bit depth
	ihdr[ 9 ] = 6; // RGBA
	ihdr[ 10 ] = 0;
	ihdr[ 11 ] = 0;
	ihdr[ 12 ] = 0;

	const png = Buffer.concat( [
		Buffer.from( [ 137, 80, 78, 71, 13, 10, 26, 10 ] ),
		chunk( 'IHDR', ihdr ),
		chunk( 'IDAT', zlib.deflateSync( raw ) ),
		chunk( 'IEND', Buffer.alloc( 0 ) )
	] );

	fs.writeFileSync( filename, png );

}

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
console.log( 'Rendering 20 colored 3D balls on:', backend.adapterInfo.name, `(${backend.adapterInfo.backend})` );

const width = 800;
const height = 600;
const bytesPerRow = Math.ceil( ( width * 4 ) / 256 ) * 256;

// 1. Build 3D SphereGeometry from Three.js
const geo = new SphereGeometry( 0.48, 32, 24 );
const posAttr = geo.getAttribute( 'position' );
const normAttr = geo.getAttribute( 'normal' );
const idxAttr = geo.getIndex();

const vertexCount = posAttr.count;
const vertexData = new Float32Array( vertexCount * 6 );
for ( let i = 0; i < vertexCount; i ++ ) {

	vertexData[ i * 6 + 0 ] = posAttr.getX( i );
	vertexData[ i * 6 + 1 ] = posAttr.getY( i );
	vertexData[ i * 6 + 2 ] = posAttr.getZ( i );
	vertexData[ i * 6 + 3 ] = normAttr.getX( i );
	vertexData[ i * 6 + 4 ] = normAttr.getY( i );
	vertexData[ i * 6 + 5 ] = normAttr.getZ( i );

}

const indexData = new Uint32Array( idxAttr.array );

const vertexBuffer = backend.createBuffer( vertexData.byteLength, 0x20 | 0x08 ); // VERTEX | COPY_DST
backend.wgpuDevice.writeBuffer( vertexBuffer, 0, Buffer.from( vertexData.buffer ) );

const indexBuffer = backend.createBuffer( indexData.byteLength, 0x10 | 0x08 ); // INDEX | COPY_DST
backend.wgpuDevice.writeBuffer( indexBuffer, 0, Buffer.from( indexData.buffer ) );

// 2. Camera (Three.js PerspectiveCamera)
const camera = new PerspectiveCamera( 45, width / height, 0.1, 100 );
camera.position.set( 0, 1.2, 8.5 );
camera.lookAt( 0, 0, 0 );
camera.updateMatrixWorld();
camera.updateProjectionMatrix();

const viewProj = camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse );

// 3. Storage buffer: 16 floats (viewProj) + 20 instances * 8 floats (pos.xyz, pad, color.rgb, pad)
const instanceCount = 20;
const storageFloats = new Float32Array( 16 + instanceCount * 8 );
storageFloats.set( viewProj.elements, 0 );

for ( let i = 0; i < instanceCount; i ++ ) {

	const col = i % 5;
	const row = Math.floor( i / 5 );
	const x = ( col - 2 ) * 1.35;
	const y = ( 1.5 - row ) * 1.25;
	const z = Math.sin( i * 0.7 ) * 0.8;

	// Distinct HSV-like rainbow colors
	const hue = i / instanceCount;
	const r = Math.max( 0, Math.min( 1, Math.abs( hue * 6 - 3 ) - 1 ) );
	const g = Math.max( 0, Math.min( 1, 2 - Math.abs( hue * 6 - 2 ) ) );
	const b = Math.max( 0, Math.min( 1, 2 - Math.abs( hue * 6 - 4 ) ) );

	const base = 16 + i * 8;
	storageFloats[ base + 0 ] = x;
	storageFloats[ base + 1 ] = y;
	storageFloats[ base + 2 ] = z;
	storageFloats[ base + 3 ] = 1.0;
	storageFloats[ base + 4 ] = r;
	storageFloats[ base + 5 ] = g;
	storageFloats[ base + 6 ] = b;
	storageFloats[ base + 7 ] = 1.0;

}

const storageBuffer = backend.createBuffer( storageFloats.byteLength, 0x80 | 0x08 ); // STORAGE | COPY_DST
backend.wgpuDevice.writeBuffer( storageBuffer, 0, Buffer.from( storageFloats.buffer ) );

// 4. WGSL Shader
const wgsl = `
struct Instance {
  pos: vec4<f32>,
  color: vec4<f32>,
};

struct SceneData {
  viewProj: mat4x4<f32>,
  instances: array<Instance, 20>,
};

@group(0) @binding(0) var<storage, read> scene: SceneData;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec3<f32>,
};

@vertex
fn vs_main(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @builtin(instance_index) idx: u32
) -> VSOut {
  var out: VSOut;
  let inst = scene.instances[idx];
  let worldPos = position + inst.pos.xyz;
  out.clipPos = scene.viewProj * vec4<f32>(worldPos, 1.0);
  out.normal = normal;
  out.color = inst.color.rgb;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let lightDir = normalize(vec3<f32>(0.5, 0.8, 1.0));
  let diff = max(dot(n, lightDir), 0.0);
  let viewDir = vec3<f32>(0.0, 0.0, 1.0);
  let halfDir = normalize(lightDir + viewDir);
  let spec = pow(max(dot(n, halfDir), 0.0), 32.0);
  let lit = in.color * (0.15 + 0.85 * diff) + vec3<f32>(0.45) * spec;
  return vec4<f32>(lit, 1.0);
}
`;

const shader = backend.createShaderModule( wgsl );
const pipeline = backend.wgpuDevice.createMeshPipeline( shader, 'vs_main', 'fs_main', 'rgba8unorm' );
const bindGroup = backend.wgpuDevice.createStorageBindGroup( pipeline, storageBuffer );

const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ); // RENDER_ATTACHMENT | COPY_SRC
const depthTex = backend.createTexture( width, height, 'depth24plus', 0x10 ); // RENDER_ATTACHMENT
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 ); // COPY_DST | MAP_READ

const encoder = backend.createCommandEncoder();
encoder.renderInstancedMesh(
	colorTex.createView(),
	depthTex.createView(),
	pipeline,
	bindGroup,
	vertexBuffer,
	indexBuffer,
	indexData.length,
	instanceCount
);
encoder.copyTextureToBuffer( colorTex, readback, bytesPerRow );
const cmd = encoder.finish();

backend.submit( cmd );
const pixels = backend.readBuffer( readback );

writePNG( 'test/balls-demo.png', width, height, pixels, bytesPerRow );
console.log( 'Saved rendered image to test/balls-demo.png (800x600)' );
