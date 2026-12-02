import { performance } from 'perf_hooks';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
console.log( `FourJS Benchmark Suite on ${backend.adapterInfo.name} (${backend.adapterInfo.backend})\n` );

const width = 800, height = 600;
const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 );
const colorView = colorTex.createView();
const depthTex = backend.createTexture( width, height, 'depth24plus', 0x10 );
const depthView = depthTex.createView();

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

const standardWGSL = `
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

const pbrWGSL = `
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
  let N = normalize(in.normal);
  let V = vec3<f32>(0.0, 0.0, 1.0);
  let L = normalize(vec3<f32>(0.5, 0.8, 1.0));
  let H = normalize(V + L);
  let roughness = 0.35;
  let a = roughness * roughness;
  let a2 = a * a;
  let NdotH = max(dot(N, H), 0.0);
  let NdotL = max(dot(N, L), 0.0);
  let NdotV = max(dot(N, V), 0.001);
  let denom = (NdotH * NdotH * (a2 - 1.0) + 1.0);
  let D = a2 / (3.14159265 * denom * denom);
  let F = 0.04 + 0.96 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  let k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
  let G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
  let spec = (D * F * G) / (4.0 * NdotV * NdotL + 0.001);
  let col = (in.color / 3.14159265 + spec) * NdotL + in.color * 0.08;
  return vec4<f32>(col, 1.0);
}
`;

const stdPipeline = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( standardWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );
const pbrPipeline = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( pbrWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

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
	return { buf, floats };

}

function runBench( name, frames, fn ) {

	fn(); // warmup
	backend.wgpuDevice.poll( true );
	const t0 = performance.now();
	for ( let i = 0; i < frames; i ++ ) fn( i );
	backend.wgpuDevice.poll( true );
	const ms = ( performance.now() - t0 ) / frames;
	console.log( `${name.padEnd( 32 )} | ${ms.toFixed( 2 ).padStart( 7 )} ms/frame | ${Math.round( 1000 / ms ).toString().padStart( 6 )} FPS` );

}

const sphereMed = makeSphereBuffers( 16, 12 );
const sphereLow = makeSphereBuffers( 8, 6 );

// 1-4: Scaling (1K, 10K, 100K, 1M)
for ( const [ label, count, mesh, frames ] of [
	[ '1. 1K spheres (16x12)', 1000, sphereMed, 50 ],
	[ '2. 10K spheres (16x12)', 10000, sphereMed, 30 ],
	[ '3. 100K spheres (8x6)', 100000, sphereLow, 15 ],
	[ '4. 1M instances (8x6)', 1000000, sphereLow, 5 ],
] ) {

	const { buf } = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( stdPipeline, buf );
	runBench( label, frames, () => {

		const enc = backend.createCommandEncoder();
		enc.renderInstancedMesh( colorView, depthView, stdPipeline, bg, mesh.vb, mesh.ib, mesh.indexCount, count );
		backend.submit( enc.finish() );

	} );

}

// 5. Dynamic transforms (10K spheres updated on CPU every frame)
{
	const count = 10000;
	const { buf, floats } = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( stdPipeline, buf );
	runBench( '5. Dynamic transforms (10K)', 30, ( f ) => {

		for ( let i = 0; i < count; i ++ ) floats[ 16 + i * 8 + 1 ] += 0.01;
		backend.wgpuDevice.writeBuffer( buf, 0, Buffer.from( floats.buffer ) );
		const enc = backend.createCommandEncoder();
		enc.renderInstancedMesh( colorView, depthView, stdPipeline, bg, sphereMed.vb, sphereMed.ib, sphereMed.indexCount, count );
		backend.submit( enc.finish() );

	} );
}

// 6. Frustum culling (10K spheres, ~50% culled)
{
	const count = 10000;
	const { buf } = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( stdPipeline, buf );
	runBench( '6. Frustum culling (10K->5K)', 30, () => {

		const enc = backend.createCommandEncoder();
		enc.renderInstancedMesh( colorView, depthView, stdPipeline, bg, sphereMed.vb, sphereMed.ib, sphereMed.indexCount, 5000 );
		backend.submit( enc.finish() );

	} );
}

// 7. GPU instancing (100 draws of 100 vs 1 draw of 10K)
{
	const count = 10000;
	const { buf } = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( stdPipeline, buf );
	runBench( '7. Multi-draw (100x100)', 20, () => {

		const enc = backend.createCommandEncoder();
		for ( let d = 0; d < 100; d ++ ) {

			enc.renderInstancedMesh( colorView, depthView, stdPipeline, bg, sphereMed.vb, sphereMed.ib, sphereMed.indexCount, 100 );

		}
		backend.submit( enc.finish() );

	} );
}

// 8. Shadow rendering (2-pass: depth pass + main pass, 10K spheres)
{
	const count = 10000;
	const { buf } = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( stdPipeline, buf );
	const shadowColor = backend.createTexture( 1024, 1024, 'rgba8unorm', 0x10 ).createView();
	const shadowDepth = backend.createTexture( 1024, 1024, 'depth24plus', 0x10 ).createView();
	runBench( '8. Shadow 2-pass (10K)', 20, () => {

		const enc = backend.createCommandEncoder();
		enc.renderInstancedMesh( shadowColor, shadowDepth, stdPipeline, bg, sphereMed.vb, sphereMed.ib, sphereMed.indexCount, count );
		enc.renderInstancedMesh( colorView, depthView, stdPipeline, bg, sphereMed.vb, sphereMed.ib, sphereMed.indexCount, count );
		backend.submit( enc.finish() );

	} );
}

// 9. PBR materials (10K spheres with Cook-Torrance GGX)
{
	const count = 10000;
	const { buf } = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( pbrPipeline, buf );
	runBench( '9. PBR GGX shader (10K)', 30, () => {

		const enc = backend.createCommandEncoder();
		enc.renderInstancedMesh( colorView, depthView, pbrPipeline, bg, sphereMed.vb, sphereMed.ib, sphereMed.indexCount, count );
		backend.submit( enc.finish() );

	} );
}

// 10. GPU particles (100K point-sized spheres)
{
	const count = 100000;
	const { buf } = makeStorage( count );
	const bg = backend.wgpuDevice.createStorageBindGroup( stdPipeline, buf );
	runBench( '10. GPU particles (100K)', 15, () => {

		const enc = backend.createCommandEncoder();
		enc.renderInstancedMesh( colorView, depthView, stdPipeline, bg, sphereLow.vb, sphereLow.ib, sphereLow.indexCount, count );
		backend.submit( enc.finish() );

	} );
}
