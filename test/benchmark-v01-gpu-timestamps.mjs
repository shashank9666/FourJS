import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();

const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.1 Hardware GPU Timestamp Benchmark on ${backend.adapterInfo.name} (${backend.adapterInfo.backend})` );
console.log( `Timestamp period: ${periodNs} ns/tick\n` );

const width = 800, height = 600;
const colorView = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ).createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();

const camera = new PerspectiveCamera( 45, width / height, 0.1, 500 );
camera.position.set( 0, 5, 45 );
camera.lookAt( 0, 0, 0 );
camera.updateMatrixWorld();
camera.updateProjectionMatrix();
const viewProj = camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse );

function makeSphereBuffers( segW, segH ) {

	const geo = new SphereGeometry( 0.25, segW, segH );
	const pos = geo.getAttribute( 'position' );
	const norm = geo.getAttribute( 'normal' );
	const idx = geo.getIndex();
	const vData = new Float32Array( pos.count * 6 );
	for ( let i = 0; i < pos.count; i ++ ) {

		vData[ i * 6 + 0 ] = pos.getX( i );
		vData[ i * 6 + 1 ] = pos.getY( i );
		vData[ i * 6 + 2 ] = pos.getZ( i );
		vData[ i * 6 + 3 ] = norm.getX( i );
		vData[ i * 6 + 4 ] = norm.getY( i );
		vData[ i * 6 + 5 ] = norm.getZ( i );

	}
	const iData = new Uint32Array( idx.array );
	const vb = backend.createBuffer( vData.byteLength, 0x20 | 0x08 );
	backend.wgpuDevice.writeBuffer( vb, 0, Buffer.from( vData.buffer ) );
	const ib = backend.createBuffer( iData.byteLength, 0x10 | 0x08 );
	backend.wgpuDevice.writeBuffer( ib, 0, Buffer.from( iData.buffer ) );
	return { vb, ib, indexCount: iData.length };

}

const stdWGSL = `
struct Instance { pos: vec4<f32>, color: vec4<f32>, };
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance>, };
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

const stdPipeline = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( stdWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

function makeStorage( count ) {

	const floats = new Float32Array( 16 + count * 8 );
	floats.set( viewProj.elements, 0 );
	const side = Math.ceil( Math.cbrt( count ) );
	for ( let i = 0; i < count; i ++ ) {

		const base = 16 + i * 8;
		floats[ base + 0 ] = ( ( i % side ) - side / 2 ) * 0.8;
		floats[ base + 1 ] = ( ( Math.floor( i / side ) % side ) - side / 2 ) * 0.8;
		floats[ base + 2 ] = ( Math.floor( i / ( side * side ) ) - side / 2 ) * 0.8;
		floats[ base + 3 ] = 1.0;
		floats[ base + 4 ] = ( i % 7 ) / 7;
		floats[ base + 5 ] = ( ( i * 3 ) % 7 ) / 7;
		floats[ base + 6 ] = ( ( i * 5 ) % 7 ) / 7;
		floats[ base + 7 ] = 1.0;

	}
	const buf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
	backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( floats.buffer ) );
	return buf;

}

const querySet = backend.wgpuDevice.createTimestampQuerySet( 2 );
const queryResolveBuf = backend.createBuffer( 16, 0x200 | 0x04 ); // QUERY_RESOLVE | COPY_SRC
const queryReadBuf = backend.createBuffer( 16, 0x08 | 0x01 ); // COPY_DST | MAP_READ

function benchTimed( name, count, mesh, frames ) {

	const buf = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( stdPipeline, buf );
	const samples = [];

	for ( let f = 0; f < frames + 5; f ++ ) {

		const enc = backend.createCommandEncoder();
		enc.renderInstancedMeshTimed( colorView, depthView, stdPipeline, bg, mesh.vb, mesh.ib, mesh.indexCount, count, querySet, 0, 1 );
		enc.resolveTimestampQuery( querySet, 2, queryResolveBuf, queryReadBuf );
		backend.submit( enc.finish() );

		const raw = backend.readBuffer( queryReadBuf );
		const t0 = raw.readBigUInt64LE( 0 );
		const t1 = raw.readBigUInt64LE( 8 );
		const ms = Number( t1 - t0 ) * periodNs / 1e6;
		if ( f >= 5 ) samples.push( ms ); // skip 5 warmup frames

	}

	samples.sort( ( a, b ) => a - b );
	const median = samples[ Math.floor( samples.length * 0.5 ) ];
	const p95 = samples[ Math.floor( samples.length * 0.95 ) ];
	console.log( `${name.padEnd( 26 )} | Median: ${median.toFixed( 3 ).padStart( 7 )} ms (${Math.round( 1000 / median ).toString().padStart( 5 )} FPS) | P95: ${p95.toFixed( 3 ).padStart( 7 )} ms` );

}

const sphereMed = makeSphereBuffers( 16, 12 );
const sphereLow = makeSphereBuffers( 8, 6 );

benchTimed( '1. 1K spheres (16x12)', 1000, sphereMed, 30 );
benchTimed( '2. 10K spheres (16x12)', 10000, sphereMed, 20 );
benchTimed( '3. 100K spheres (8x6)', 100000, sphereLow, 15 );
benchTimed( '4. 1M instances (8x6)', 1000000, sphereLow, 5 );
