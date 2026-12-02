import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.3 GPU-Driven Compute Culling + Indirect Draw on ${backend.adapterInfo.name}\n` );

const width = 800, height = 600;
const colorView = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ).createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();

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
const viewProj = camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse );

const cullWGSL = `
struct Instance { pos: vec4<f32>, color: vec4<f32>, };
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance>, };
struct IndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

@group(0) @binding(0) var<storage, read> inputScene: SceneData;
@group(0) @binding(1) var<storage, read_write> visibleScene: SceneData;
@group(0) @binding(2) var<storage, read_write> indirect: IndirectArgs;

@compute @workgroup_size(64)
fn cs_cull(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&inputScene.instances)) { return; }
  let inst = inputScene.instances[idx];
  let clip = inputScene.viewProj * vec4<f32>(inst.pos.xyz, 1.0);
  // Frustum test in clip space with bounding margin
  let w = clip.w + 0.5;
  if (clip.x >= -w && clip.x <= w && clip.y >= -w && clip.y <= w && clip.z >= 0.0 && clip.z <= w) {
    let outIdx = atomicAdd(&indirect.instanceCount, 1u);
    visibleScene.instances[outIdx] = inst;
  }
}
`;

const renderWGSL = `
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

const cullPipe = backend.wgpuDevice.createCullPipeline( backend.createShaderModule( cullWGSL ), 'cs_cull' );
const renderPipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( renderWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );
const qs = backend.wgpuDevice.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

for ( const [ label, count, frames ] of [
	[ '100K instances (GPU culled)', 100000, 20 ],
	[ '1M instances (GPU culled)', 1000000, 10 ],
] ) {

	const floats = new Float32Array( 16 + count * 8 );
	floats.set( viewProj.elements, 0 );
	for ( let i = 0; i < count; i ++ ) {

		const b = 16 + i * 8;
		// Spread 50% in front of camera, 50% behind/outside frustum
		floats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 1.2;
		floats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 1.2;
		floats[ b + 2 ] = ( i % 2 === 0 ) ? 0 : 100; // half behind camera!
		floats[ b + 3 ] = 1.0;
		floats[ b + 4 ] = 1.0; floats[ b + 5 ] = 0.4; floats[ b + 6 ] = 0.2; floats[ b + 7 ] = 1.0;

	}

	const inBuf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
	backend.wgpuDevice.writeBuffer( inBuf, 0, Buffer.from( floats.buffer ) );

	const outBuf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
	backend.wgpuDevice.writeBuffer( outBuf, 0, Buffer.from( new Float32Array( viewProj.elements ).buffer ) );

	const indirectInit = new Uint32Array( [ iData.length, 0, 0, 0, 0 ] );
	const indirectBuf = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 ); // STORAGE | INDIRECT | COPY_DST

	const cullBG = backend.wgpuDevice.createCullBindGroup( cullPipe, inBuf, outBuf, indirectBuf );
	const renderBG = backend.wgpuDevice.createStorageBindGroup( renderPipe, outBuf );

	const samples = [];
	const workgroups = Math.ceil( count / 64 );
	for ( let f = 0; f < frames + 5; f ++ ) {

		indirectInit[ 1 ] = 0; // reset instanceCount
		backend.wgpuDevice.writeBuffer( indirectBuf, 0, Buffer.from( indirectInit.buffer ) );
		backend.wgpuDevice.renderCulledIndirectTimed( colorView, depthView, cullPipe, cullBG, renderPipe, renderBG, vb, ib, indirectBuf, workgroups, qs, qRes, qRead );
		const raw = backend.readBuffer( qRead );
		const ms = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
		if ( f >= 5 ) samples.push( ms );

	}
	samples.sort( ( a, b ) => a - b );
	const med = samples[ Math.floor( samples.length * 0.5 ) ];
	const p95 = samples[ Math.floor( samples.length * 0.95 ) ];
	console.log( `${label.padEnd( 30 )} | Median: ${med.toFixed( 3 ).padStart( 7 )} ms (${Math.round( 1000 / med ).toString().padStart( 5 )} FPS) | P95: ${p95.toFixed( 3 ).padStart( 7 )} ms` );

}
