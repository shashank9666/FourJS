import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.6 Portable Meshlet Pipeline (Compute + Indirect) on ${backend.adapterInfo.name}\n` );

const width = 800, height = 600;
const colorView = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ).createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();

// 64-triangle meshlet patch (8x8 grid patch = 64 tris)
const geo = new SphereGeometry( 0.25, 8, 4 ); // 64 triangles per meshlet cluster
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

// Meshlet cluster culling: Frustum + Normal-Cone Backface Culling
const meshletCullWGSL = `
struct Meshlet {
  pos: vec4<f32>,   // xyz = cluster center, w = bounding radius
  cone: vec4<f32>,  // xyz = normal cone axis, w = cone cutoff
};
struct SceneData { viewProj: mat4x4<f32>, meshlets: array<Meshlet>, };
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
fn cs_cull_meshlets(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&inputScene.meshlets)) { return; }
  let m = inputScene.meshlets[idx];

  // 1. Normal-cone backface cluster culling
  let viewDir = normalize(vec3<f32>(0.0, 5.0, 45.0) - m.pos.xyz);
  if (dot(m.cone.xyz, viewDir) < m.cone.w) { return; }

  // 2. Frustum culling
  let clip = inputScene.viewProj * vec4<f32>(m.pos.xyz, 1.0);
  let w = clip.w + m.pos.w;
  if (clip.x >= -w && clip.x <= w && clip.y >= -w && clip.y <= w && clip.z >= 0.0 && clip.z <= w) {
    let outIdx = atomicAdd(&indirect.instanceCount, 1u);
    visibleScene.meshlets[outIdx] = m;
  }
}
`;

const renderWGSL = `
struct Meshlet { pos: vec4<f32>, cone: vec4<f32>, };
struct SceneData { viewProj: mat4x4<f32>, meshlets: array<Meshlet>, };
@group(0) @binding(0) var<storage, read> scene: SceneData;
struct VSOut { @builtin(position) clipPos: vec4<f32>, @location(0) normal: vec3<f32>, @location(1) color: vec3<f32>, };
@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  var out: VSOut;
  let m = scene.meshlets[idx];
  out.clipPos = scene.viewProj * vec4<f32>(position + m.pos.xyz, 1.0);
  out.normal = normal;
  out.color = abs(m.cone.xyz) * 0.8 + vec3<f32>(0.2);
  return out;
}
@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let diff = max(dot(n, normalize(vec3<f32>(0.5, 0.8, 1.0))), 0.0);
  return vec4<f32>(in.color * (0.15 + 0.85 * diff), 1.0);
}
`;

const cullPipe = backend.wgpuDevice.createCullPipeline( backend.createShaderModule( meshletCullWGSL ), 'cs_cull_meshlets' );
const renderPipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( renderWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

const meshletCount = 10000; // 10,000 meshlets = 640,000 triangles
const floats = new Float32Array( 16 + meshletCount * 8 );
floats.set( viewProj, 0 );
for ( let i = 0; i < meshletCount; i ++ ) {

	const b = 16 + i * 8;
	floats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 0.7;
	floats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 0.7;
	floats[ b + 2 ] = - ( i % 30 );
	floats[ b + 3 ] = 0.5; // bounding radius
	// Normal cone: half facing camera, half facing away
	floats[ b + 4 ] = 0.0;
	floats[ b + 5 ] = 0.0;
	floats[ b + 6 ] = ( i % 2 === 0 ) ? 1.0 : - 1.0;
	floats[ b + 7 ] = 0.0; // cone cutoff

}

const inBuf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
backend.wgpuDevice.writeBuffer( inBuf, 0, Buffer.from( floats.buffer ) );
const outBuf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
backend.wgpuDevice.writeBuffer( outBuf, 0, Buffer.from( viewProj.buffer ) );

const indInit = new Uint32Array( [ iData.length, 0, 0, 0, 0 ] );
const indBuf = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );

const cullBG = backend.wgpuDevice.createCullBindGroup( cullPipe, inBuf, outBuf, indBuf );
const renderBG = backend.wgpuDevice.createStorageBindGroup( renderPipe, outBuf );

const qs = backend.wgpuDevice.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

const samples = [];
const workgroups = Math.ceil( meshletCount / 64 );
for ( let f = 0; f < 120; f ++ ) {

	backend.wgpuDevice.writeBuffer( indBuf, 0, Buffer.from( indInit.buffer ) );
	backend.wgpuDevice.renderCulledIndirectTimed( colorView, depthView, cullPipe, cullBG, renderPipe, renderBG, vb, ib, indBuf, workgroups, qs, qRes, qRead );
	const raw = backend.readBuffer( qRead );
	const ms = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
	if ( f >= 20 ) samples.push( ms );

}

samples.sort( ( a, b ) => a - b );
const med = samples[ Math.floor( samples.length * 0.5 ) ];
const p95 = samples[ Math.floor( samples.length * 0.95 ) ];
console.log( `10K Meshlets (640K tris, cone+frustum culled) | Median: ${med.toFixed( 3 )} ms (${Math.round( 1000 / med )} FPS) | P95: ${p95.toFixed( 3 )} ms` );
