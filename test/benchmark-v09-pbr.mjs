import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.9 Advanced PBR (GGX + Clearcoat + IBL, 100K instances) on ${backend.adapterInfo.name}\n` );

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

const pbrAdvancedWGSL = `
struct Instance {
  pos: vec4<f32>,   // xyz = pos, w = roughness
  color: vec4<f32>, // rgb = albedo, a = metallic
};
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance>, };
@group(0) @binding(0) var<storage, read> scene: SceneData;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) roughness: f32,
  @location(4) metallic: f32,
};

@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  var out: VSOut;
  let inst = scene.instances[idx];
  let wp = position + inst.pos.xyz;
  out.clipPos = scene.viewProj * vec4<f32>(wp, 1.0);
  out.normal = normal;
  out.worldPos = wp;
  out.color = inst.color.rgb;
  out.roughness = inst.pos.w;
  out.metallic = inst.color.a;
  return out;
}

fn d_ggx(NdotH: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = (NdotH * NdotH * (a2 - 1.0) + 1.0);
  return a2 / (3.14159265 * d * d);
}

fn f_schlick(cosTheta: f32, F0: vec3<f32>) -> vec3<f32> {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  // Procedural normal perturbation
  let nPerturb = vec3<f32>(sin(in.worldPos.x * 12.0), cos(in.worldPos.y * 12.0), 0.0) * 0.08;
  let N = normalize(in.normal + nPerturb);
  let V = normalize(vec3<f32>(0.0, 5.0, 45.0) - in.worldPos);
  let L = normalize(vec3<f32>(0.5, 0.8, 1.0));
  let H = normalize(V + L);

  let NdotL = max(dot(N, L), 0.0);
  let NdotV = max(dot(N, V), 0.001);
  let NdotH = max(dot(N, H), 0.0);

  let F0 = mix(vec3<f32>(0.04), in.color, in.metallic);
  let F = f_schlick(max(dot(H, V), 0.0), F0);
  let D = d_ggx(NdotH, in.roughness * in.roughness);
  let k = (in.roughness + 1.0) * (in.roughness + 1.0) / 8.0;
  let G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
  let spec = (D * F * G) / (4.0 * NdotV * NdotL + 0.001);

  // Clearcoat layer (roughness 0.1)
  let ccD = d_ggx(NdotH, 0.01);
  let ccF = 0.04 + 0.96 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  let clearcoat = ccD * ccF * 0.25;

  // Analytic IBL environment reflection
  let R = reflect(-V, N);
  let envColor = mix(vec3<f32>(0.15, 0.18, 0.25), vec3<f32>(0.55, 0.75, 1.0), R.y * 0.5 + 0.5);
  let kD = (1.0 - F) * (1.0 - in.metallic);
  let direct = (kD * in.color / 3.14159265 + spec + clearcoat) * NdotL;
  let ambient = envColor * in.color * 0.15 + envColor * F * 0.35;

  return vec4<f32>(direct + ambient, 1.0);
}
`;

const pipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( pbrAdvancedWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

const count = 100000;
const floats = new Float32Array( 16 + count * 8 );
floats.set( viewProj, 0 );
for ( let i = 0; i < count; i ++ ) {

	const b = 16 + i * 8;
	floats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 0.8;
	floats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 0.8;
	floats[ b + 2 ] = - ( i % 30 );
	floats[ b + 3 ] = 0.15 + ( ( i % 5 ) * 0.18 ); // roughness
	floats[ b + 4 ] = 0.9; floats[ b + 5 ] = 0.35; floats[ b + 6 ] = 0.2;
	floats[ b + 7 ] = ( i % 2 === 0 ) ? 0.9 : 0.1; // metallic

}

const buf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( floats.buffer ) );
const bg = backend.wgpuDevice.createStorageBindGroup( pipe, buf );

const indBuf = backend.createBuffer( 20, 0x80 | 0x100 | 0x08 );
backend.wgpuDevice.writeBuffer( indBuf, 0, Buffer.from( new Uint32Array( [ iData.length, 50000, 0, 0, 0 ] ).buffer ) );

const qs = backend.wgpuDevice.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

const samples = [];
for ( let f = 0; f < 120; f ++ ) {

	const enc = backend.createCommandEncoder();
	enc.renderInstancedMeshTimed( colorView, depthView, pipe, bg, vb, ib, iData.length, 50000, qs, 0, 1 );
	enc.resolveTimestampQuery( qs, 2, qRes, qRead );
	backend.submit( enc.finish() );
	const raw = backend.readBuffer( qRead );
	const ms = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
	if ( f >= 20 ) samples.push( ms );

}

samples.sort( ( a, b ) => a - b );
const med = samples[ Math.floor( samples.length * 0.5 ) ];
const p95 = samples[ Math.floor( samples.length * 0.95 ) ];
console.log( `V0.9 Advanced PBR (50K visible / 100K scene) | Median: ${med.toFixed( 3 )} ms (${Math.round( 1000 / med )} FPS) | P95: ${p95.toFixed( 3 )} ms` );
