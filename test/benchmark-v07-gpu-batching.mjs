import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.7 GPU-Driven Batching & Material Sorting (100K instances) on ${backend.adapterInfo.name}\n` );

const width = 800, height = 600;
const colorView = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ).createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();

const geo = new SphereGeometry( 0.25, 16, 12 );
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

// Compute shader: Frustum cull + GPU-side material bucket sorting (0=Matte, 1=PBR, 2=Rim)
const sortMaterialsWGSL = `
struct Instance {
  pos: vec4<f32>,   // xyz = pos, w = materialId (0, 1, 2)
  color: vec4<f32>,
};
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance>, };
struct IndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

@group(0) @binding(0) var<storage, read> inputScene: SceneData;
@group(0) @binding(1) var<storage, read_write> outMat0: SceneData;
@group(0) @binding(2) var<storage, read_write> outMat1: SceneData;
@group(0) @binding(3) var<storage, read_write> outMat2: SceneData;
@group(0) @binding(4) var<storage, read_write> ind0: IndirectArgs;
@group(0) @binding(5) var<storage, read_write> ind1: IndirectArgs;
@group(0) @binding(6) var<storage, read_write> ind2: IndirectArgs;

@compute @workgroup_size(64)
fn cs_sort_materials(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&inputScene.instances)) { return; }
  let inst = inputScene.instances[idx];
  let clip = inputScene.viewProj * vec4<f32>(inst.pos.xyz, 1.0);
  let w = clip.w + 0.5;
  if (clip.x >= -w && clip.x <= w && clip.y >= -w && clip.y <= w && clip.z >= 0.0 && clip.z <= w) {
    let matId = u32(inst.pos.w);
    if (matId == 0u) {
      let i = atomicAdd(&ind0.instanceCount, 1u);
      outMat0.instances[i] = inst;
    } else if (matId == 1u) {
      let i = atomicAdd(&ind1.instanceCount, 1u);
      outMat1.instances[i] = inst;
    } else {
      let i = atomicAdd(&ind2.instanceCount, 1u);
      outMat2.instances[i] = inst;
    }
  }
}
`;

const uberRenderWGSL = `
struct Instance { pos: vec4<f32>, color: vec4<f32>, };
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance>, };
@group(0) @binding(0) var<storage, read> scene: SceneData;
struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec3<f32>,
  @location(2) matId: f32,
};
@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  var out: VSOut;
  let inst = scene.instances[idx];
  out.clipPos = scene.viewProj * vec4<f32>(position + inst.pos.xyz, 1.0);
  out.normal = normal;
  out.color = inst.color.rgb;
  out.matId = inst.pos.w;
  return out;
}
@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let N = normalize(in.normal);
  let L = normalize(vec3<f32>(0.5, 0.8, 1.0));
  let diff = max(dot(N, L), 0.0);
  if (in.matId < 0.5) {
    return vec4<f32>(in.color * (0.15 + 0.85 * diff), 1.0);
  } else if (in.matId < 1.5) {
    let H = normalize(L + vec3<f32>(0.0, 0.0, 1.0));
    let spec = pow(max(dot(N, H), 0.0), 32.0);
    return vec4<f32>(in.color * (0.1 + 0.7 * diff) + vec3<f32>(0.6) * spec, 1.0);
  } else {
    let rim = pow(1.0 - max(N.z, 0.0), 3.0);
    return vec4<f32>(in.color * (0.2 + 0.6 * diff) + vec3<f32>(0.4, 0.8, 1.0) * rim, 1.0);
  }
}
`;

const sortPipe = backend.wgpuDevice.createLodCullPipeline( backend.createShaderModule( sortMaterialsWGSL ), 'cs_sort_materials' );
const renderPipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( uberRenderWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

const count = 100000;
const floats = new Float32Array( 16 + count * 8 );
floats.set( viewProj, 0 );
for ( let i = 0; i < count; i ++ ) {

	const b = 16 + i * 8;
	floats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 0.8;
	floats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 0.8;
	floats[ b + 2 ] = - ( i % 30 );
	floats[ b + 3 ] = i % 3; // 3 materials mixed
	floats[ b + 4 ] = 0.9; floats[ b + 5 ] = 0.5; floats[ b + 6 ] = 0.2; floats[ b + 7 ] = 1.0;

}

const inBuf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
backend.wgpuDevice.writeBuffer( inBuf, 0, Buffer.from( floats.buffer ) );

const out0 = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
const out1 = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
const out2 = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
for ( const o of [ out0, out1, out2 ] ) backend.wgpuDevice.writeBuffer( o, 0, Buffer.from( viewProj.buffer ) );

const indInit = new Uint32Array( [ iData.length, 0, 0, 0, 0 ] );
const ind0 = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );
const ind1 = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );
const ind2 = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );

const sortBG = backend.wgpuDevice.createLodCullBindGroup( sortPipe, inBuf, out0, out1, out2, ind0, ind1, ind2 );
const rbg0 = backend.wgpuDevice.createStorageBindGroup( renderPipe, out0 );
const rbg1 = backend.wgpuDevice.createStorageBindGroup( renderPipe, out1 );
const rbg2 = backend.wgpuDevice.createStorageBindGroup( renderPipe, out2 );

const qs = backend.wgpuDevice.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

const samples = [];
const workgroups = Math.ceil( count / 64 );
for ( let f = 0; f < 120; f ++ ) {

	backend.wgpuDevice.writeBuffer( ind0, 0, Buffer.from( indInit.buffer ) );
	backend.wgpuDevice.writeBuffer( ind1, 0, Buffer.from( indInit.buffer ) );
	backend.wgpuDevice.writeBuffer( ind2, 0, Buffer.from( indInit.buffer ) );

	backend.wgpuDevice.renderLodIndirectTimed(
		colorView, depthView, sortPipe, sortBG, renderPipe,
		rbg0, rbg1, rbg2,
		vb, ib, ind0,
		vb, ib, ind1,
		vb, ib, ind2,
		workgroups, qs, qRes, qRead
	);

	const raw = backend.readBuffer( qRead );
	const ms = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
	if ( f >= 20 ) samples.push( ms );

}

samples.sort( ( a, b ) => a - b );
const med = samples[ Math.floor( samples.length * 0.5 ) ];
const p95 = samples[ Math.floor( samples.length * 0.95 ) ];
console.log( `100K GPU-Sorted 3-Material Batches | Median: ${med.toFixed( 3 )} ms (${Math.round( 1000 / med )} FPS) | P95: ${p95.toFixed( 3 )} ms` );
