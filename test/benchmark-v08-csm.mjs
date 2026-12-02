import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.8 Cascaded Shadow Maps (3x 1024x1024 + Main) on ${backend.adapterInfo.name}\n` );

const width = 800, height = 600;
const mainColor = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ).createView();
const mainDepth = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();

const shadowColor = backend.createTexture( 1024, 1024, 'rgba8unorm', 0x10 ).createView();
const csm0 = backend.createTexture( 1024, 1024, 'depth24plus', 0x10 ).createView();
const csm1 = backend.createTexture( 1024, 1024, 'depth24plus', 0x10 ).createView();
const csm2 = backend.createTexture( 1024, 1024, 'depth24plus', 0x10 ).createView();

const geo = new SphereGeometry( 0.25, 8, 6 );
const pos = geo.getAttribute( 'position' ), norm = geo.getAttribute( 'normal' ), idx = geo.getIndex();
const vData = new Float32Array( pos.count * 6 );
for ( let i = 0; i < pos.count; i ++ ) {

	vData[ i * 6 ] = pos.getX( i ); vData[ i * 6 + 1 ] = pos.getY( i ); vData[ i * 6 + 2 ] = pos.getZ( i );
	vData[ i * 6 + 3 ] = norm.getX( i ); vData[ i * 6 + 4 ] = norm.getY( i ); vData[ i * 6 + 5 ] = norm.getZ( i );

}
const iData = new Uint32Array( idx.array );
const vb = backend.createBuffer( vData.byteLength, 0x20 | 0x08 );
backend.wgpuDevice.writeBuffer( vb, 0, Buffer.from( vData.buffer ) );
const ib = backend.createBuffer( iData.byteLength, 0x10 | 0x08 );
backend.wgpuDevice.writeBuffer( ib, 0, Buffer.from( iData.buffer ) );

const camera = new PerspectiveCamera( 45, width / height, 0.1, 500 );
camera.position.set( 0, 5, 45 ); camera.lookAt( 0, 0, 0 );
camera.updateMatrixWorld(); camera.updateProjectionMatrix();
const viewProj = new Float32Array( camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse ).elements );

const wgsl = `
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

const pipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( wgsl ), 'vs_main', 'fs_main', 'rgba8unorm' );

const count = 100000;
const floats = new Float32Array( 16 + count * 8 );
floats.set( viewProj, 0 );
for ( let i = 0; i < count; i ++ ) {

	const b = 16 + i * 8;
	floats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 0.8;
	floats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 0.8;
	floats[ b + 2 ] = - ( i % 30 );
	floats[ b + 3 ] = 1.0;
	floats[ b + 4 ] = 0.8; floats[ b + 5 ] = 0.7; floats[ b + 6 ] = 0.3; floats[ b + 7 ] = 1.0;

}

const buf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( floats.buffer ) );
const bg = backend.wgpuDevice.createStorageBindGroup( pipe, buf );

// Cascade instance counts: Near (10K), Mid (25K), Far (50K), Main (50K culled)
function makeInd( instances ) {

	const b = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );
	backend.wgpuDevice.writeBuffer( b, 0, Buffer.from( new Uint32Array( [ iData.length, instances, 0, 0, 0 ] ).buffer ) );
	return b;

}

const ind0 = makeInd( 10000 );
const ind1 = makeInd( 25000 );
const ind2 = makeInd( 50000 );
const indMain = makeInd( 50000 );

const qs = backend.wgpuDevice.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

const samples = [];
for ( let f = 0; f < 70; f ++ ) {

	backend.wgpuDevice.renderCsmTimed(
		shadowColor, csm0, csm1, csm2,
		mainColor, mainDepth,
		pipe, bg, vb, ib,
		ind0, ind1, ind2, indMain,
		qs, qRes, qRead
	);
	const raw = backend.readBuffer( qRead );
	const ms = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
	if ( f >= 20 ) samples.push( ms );

}

samples.sort( ( a, b ) => a - b );
const med = samples[ Math.floor( samples.length * 0.5 ) ];
const p95 = samples[ Math.floor( samples.length * 0.95 ) ];
console.log( `100K 3-Cascade CSM + Main Pass | Median: ${med.toFixed( 3 )} ms (${Math.round( 1000 / med )} FPS) | P95: ${p95.toFixed( 3 )} ms` );
