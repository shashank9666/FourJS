import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.4 GPU-Driven LOD Benchmark (100K instances) on ${backend.adapterInfo.name}\n` );

const width = 800, height = 600;
const colorView = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ).createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();

function makeSphereBuffers( segW, segH ) {

	const geo = new SphereGeometry( 0.25, segW, segH );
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
	return { vb, ib, indexCount: iData.length };

}

const lod0 = makeSphereBuffers( 32, 24 ); // High: 1,536 tris
const lod1 = makeSphereBuffers( 16, 12 ); // Med:    384 tris
const lod2 = makeSphereBuffers( 8, 6 );   // Low:     96 tris

const camera = new PerspectiveCamera( 45, width / height, 0.1, 500 );
camera.position.set( 0, 5, 45 ); camera.lookAt( 0, 0, 0 );
camera.updateMatrixWorld(); camera.updateProjectionMatrix();
const viewProj = new Float32Array( camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse ).elements );

const cullLodWGSL = `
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
@group(0) @binding(1) var<storage, read_write> outLod0: SceneData;
@group(0) @binding(2) var<storage, read_write> outLod1: SceneData;
@group(0) @binding(3) var<storage, read_write> outLod2: SceneData;
@group(0) @binding(4) var<storage, read_write> ind0: IndirectArgs;
@group(0) @binding(5) var<storage, read_write> ind1: IndirectArgs;
@group(0) @binding(6) var<storage, read_write> ind2: IndirectArgs;

@compute @workgroup_size(64)
fn cs_cull_lod(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&inputScene.instances)) { return; }
  let inst = inputScene.instances[idx];
  let clip = inputScene.viewProj * vec4<f32>(inst.pos.xyz, 1.0);
  let w = clip.w + 0.5;
  if (clip.x >= -w && clip.x <= w && clip.y >= -w && clip.y <= w && clip.z >= 0.0 && clip.z <= w) {
    if (clip.w < 20.0) {
      let i = atomicAdd(&ind0.instanceCount, 1u);
      outLod0.instances[i] = inst;
    } else if (clip.w < 45.0) {
      let i = atomicAdd(&ind1.instanceCount, 1u);
      outLod1.instances[i] = inst;
    } else {
      let i = atomicAdd(&ind2.instanceCount, 1u);
      outLod2.instances[i] = inst;
    }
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

const cullPipe = backend.wgpuDevice.createLodCullPipeline( backend.createShaderModule( cullLodWGSL ), 'cs_cull_lod' );
const renderPipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( renderWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

const count = 100000;
const floats = new Float32Array( 16 + count * 8 );
floats.set( viewProj, 0 );
for ( let i = 0; i < count; i ++ ) {

	const b = 16 + i * 8;
	floats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 1.1;
	floats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 1.1;
	floats[ b + 2 ] = 35 - ( i % 80 ); // spread across near/mid/far
	floats[ b + 3 ] = 1.0;
	floats[ b + 4 ] = 0.2; floats[ b + 5 ] = 0.7; floats[ b + 6 ] = 1.0; floats[ b + 7 ] = 1.0;

}

const inBuf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
backend.wgpuDevice.writeBuffer( inBuf, 0, Buffer.from( floats.buffer ) );

const out0 = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
const out1 = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
const out2 = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
for ( const o of [ out0, out1, out2 ] ) backend.wgpuDevice.writeBuffer( o, 0, Buffer.from( viewProj.buffer ) );

const ind0Init = new Uint32Array( [ lod0.indexCount, 0, 0, 0, 0 ] );
const ind1Init = new Uint32Array( [ lod1.indexCount, 0, 0, 0, 0 ] );
const ind2Init = new Uint32Array( [ lod2.indexCount, 0, 0, 0, 0 ] );
const ind0 = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );
const ind1 = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );
const ind2 = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );

const cullBG = backend.wgpuDevice.createLodCullBindGroup( cullPipe, inBuf, out0, out1, out2, ind0, ind1, ind2 );
const rbg0 = backend.wgpuDevice.createStorageBindGroup( renderPipe, out0 );
const rbg1 = backend.wgpuDevice.createStorageBindGroup( renderPipe, out1 );
const rbg2 = backend.wgpuDevice.createStorageBindGroup( renderPipe, out2 );

const qs = backend.wgpuDevice.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

const samples = [];
const workgroups = Math.ceil( count / 64 );
for ( let f = 0; f < 70; f ++ ) {

	backend.wgpuDevice.writeBuffer( ind0, 0, Buffer.from( ind0Init.buffer ) );
	backend.wgpuDevice.writeBuffer( ind1, 0, Buffer.from( ind1Init.buffer ) );
	backend.wgpuDevice.writeBuffer( ind2, 0, Buffer.from( ind2Init.buffer ) );

	backend.wgpuDevice.renderLodIndirectTimed(
		colorView, depthView, cullPipe, cullBG, renderPipe,
		rbg0, rbg1, rbg2,
		lod0.vb, lod0.ib, ind0,
		lod1.vb, lod1.ib, ind1,
		lod2.vb, lod2.ib, ind2,
		workgroups, qs, qRes, qRead
	);

	const raw = backend.readBuffer( qRead );
	const ms = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
	if ( f >= 20 ) samples.push( ms );

}

samples.sort( ( a, b ) => a - b );
const med = samples[ Math.floor( samples.length * 0.5 ) ];
const p95 = samples[ Math.floor( samples.length * 0.95 ) ];
console.log( `100K GPU-LOD (3 levels) | Median: ${med.toFixed( 3 )} ms (${Math.round( 1000 / med )} FPS) | P95: ${p95.toFixed( 3 )} ms` );
