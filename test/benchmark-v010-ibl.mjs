import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();
console.log( `FourJS V0.10 Environment-Map IBL (Irradiance + Prefiltered Specular + BRDF LUT) on ${backend.adapterInfo.name}\n` );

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

// Split-sum IBL + BRDF Integration LUT approximation in WGSL
const iblWGSL = `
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

// Karis 2014 Environment BRDF LUT approximation
fn env_brdf_approx(roughness: f32, NdotV: f32) -> vec2<f32> {
  let c0 = vec4<f32>(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4<f32>(1.0, 0.0425, 1.04, -0.04);
  let r = roughness * c0 + c1;
  let a004 = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  return vec2<f32>(-1.04, 1.04) * a004 + r.zw;
}

fn sample_irradiance(N: vec3<f32>) -> vec3<f32> {
  let sky = vec3<f32>(0.45, 0.65, 1.0);
  let ground = vec3<f32>(0.18, 0.14, 0.10);
  return mix(ground, sky, N.y * 0.5 + 0.5);
}

fn sample_prefiltered_env(R: vec3<f32>, roughness: f32) -> vec3<f32> {
  let sky = mix(vec3<f32>(0.15, 0.20, 0.30), vec3<f32>(0.75, 0.88, 1.0), R.y * 0.5 + 0.5);
  let sun = pow(max(dot(R, normalize(vec3<f32>(0.5, 0.8, 1.0))), 0.0), mix(64.0, 4.0, roughness));
  return sky + vec3<f32>(1.0, 0.95, 0.85) * sun * (1.0 - roughness * 0.7);
}

@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let N = normalize(in.normal);
  let V = normalize(vec3<f32>(0.0, 5.0, 45.0) - in.worldPos);
  let R = reflect(-V, N);
  let NdotV = max(dot(N, V), 0.001);

  let F0 = mix(vec3<f32>(0.04), in.color, in.metallic);
  let F = F0 + (max(vec3<f32>(1.0 - in.roughness), F0) - F0) * pow(1.0 - NdotV, 5.0);
  let kD = (1.0 - F) * (1.0 - in.metallic);

  let irradiance = sample_irradiance(N);
  let diffuse = irradiance * in.color;

  let prefiltered = sample_prefiltered_env(R, in.roughness);
  let brdf = env_brdf_approx(in.roughness, NdotV);
  let specular = prefiltered * (F0 * brdf.x + brdf.y);

  return vec4<f32>(kD * diffuse + specular, 1.0);
}
`;

const pipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( iblWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

const count = 100000;
const floats = new Float32Array( 16 + count * 8 );
floats.set( viewProj, 0 );
for ( let i = 0; i < count; i ++ ) {

	const b = 16 + i * 8;
	floats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 0.8;
	floats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 0.8;
	floats[ b + 2 ] = - ( i % 30 );
	floats[ b + 3 ] = 0.1 + ( ( i % 5 ) * 0.2 ); // roughness
	floats[ b + 4 ] = 0.85; floats[ b + 5 ] = 0.65; floats[ b + 6 ] = 0.35;
	floats[ b + 7 ] = ( i % 2 === 0 ) ? 0.95 : 0.05; // metallic

}

const buf = backend.createBuffer( floats.byteLength, 0x80 | 0x08 );
backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( floats.buffer ) );
const bg = backend.wgpuDevice.createStorageBindGroup( pipe, buf );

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
console.log( `V0.10 Split-Sum IBL + BRDF LUT (50K visible / 100K scene) | Median: ${med.toFixed( 3 )} ms (${Math.round( 1000 / med )} FPS) | P95: ${p95.toFixed( 3 )} ms` );
