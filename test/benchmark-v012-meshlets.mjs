import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

/**
 * V0.12 — GPU-driven meshlet rendering.
 *
 * One compute pass per frame classifies every meshlet with:
 *   normal-cone backface culling, frustum culling, distance LOD selection and
 *   Hi-Z occlusion culling, then appends survivors into 3 LOD lists and
 *   increments 3 indirect draw arg buffers. Three indirect draws render them.
 *
 * No hardware mesh shaders: the Quadro P1000 baseline uses compute + indirect.
 */

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const device = backend.wgpuDevice;
const periodNs = device.getTimestampPeriod();
console.log( `FourJS V0.12 GPU-Driven Meshlets (Compute + Indirect) on ${ backend.adapterInfo.name }\n` );

const width = 800, height = 600;
const colorView = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ).createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();
const hizTex = device.createHizTexture( 64, 64 );
const hizView = hizTex.createView();

// --- Three LOD geometries ----------------------------------------------------
function makeGeometry( w, h ) {

	const g = new SphereGeometry( 0.25, w, h );
	const p = g.getAttribute( 'position' ), n = g.getAttribute( 'normal' ), i = g.getIndex();
	const v = new Float32Array( p.count * 6 );
	for ( let k = 0; k < p.count; k ++ ) {

		v[ k * 6 ] = p.getX( k ); v[ k * 6 + 1 ] = p.getY( k ); v[ k * 6 + 2 ] = p.getZ( k );
		v[ k * 6 + 3 ] = n.getX( k ); v[ k * 6 + 4 ] = n.getY( k ); v[ k * 6 + 5 ] = n.getZ( k );

	}
	const vb = backend.createBuffer( v.byteLength, 0x20 | 0x08 );
	device.writeBuffer( vb, 0, Buffer.from( v.buffer ) );
	const iData = new Uint32Array( i.array );
	const ib = backend.createBuffer( iData.byteLength, 0x10 | 0x08 );
	device.writeBuffer( ib, 0, Buffer.from( iData.buffer ) );
	return { vb, ib, indexCount: iData.length };

}

const lods = [ makeGeometry( 8, 6 ), makeGeometry( 6, 4 ), makeGeometry( 4, 3 ) ];

const camera = new PerspectiveCamera( 45, width / height, 0.1, 500 );
camera.position.set( 0, 5, 45 ); camera.lookAt( 0, 0, 0 );
camera.updateMatrixWorld(); camera.updateProjectionMatrix();
const viewProj = new Float32Array( camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse ).elements );
const cameraPos = [ 0, 5, 45 ];

// --- Combined cull shader ----------------------------------------------------
const cullWGSL = `
struct Meshlet {
  pos: vec4<f32>,   // xyz = center, w = bounding radius
  cone: vec4<f32>,  // xyz = normal cone axis, w = cutoff
  color: vec4<f32>, // rgb = color, a = material id
  extra: vec4<f32>, // reserved
};
struct SceneData { viewProj: mat4x4<f32>, meshlets: array<Meshlet>, };
struct IndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};
struct CullParams {
  cameraPos: vec4<f32>,
  thresholds: vec4<f32>, // x = LOD1 dist, y = LOD2 dist, z = enable Hi-Z
};

@group(0) @binding(0) var<storage, read> input: SceneData;
@group(0) @binding(1) var<storage, read_write> out0: SceneData;
@group(0) @binding(2) var<storage, read_write> out1: SceneData;
@group(0) @binding(3) var<storage, read_write> out2: SceneData;
@group(0) @binding(4) var<storage, read_write> ind0: IndirectArgs;
@group(0) @binding(5) var<storage, read_write> ind1: IndirectArgs;
@group(0) @binding(6) var<storage, read_write> ind2: IndirectArgs;
@group(0) @binding(7) var hizTex: texture_2d<f32>;
@group(0) @binding(8) var<uniform> params: CullParams;

@compute @workgroup_size(64)
fn cs_cull_meshlets(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&input.meshlets)) { return; }
  let m = input.meshlets[idx];

  // 1. Normal-cone backface culling
  let viewDir = normalize(params.cameraPos.xyz - m.pos.xyz);
  if (dot(m.cone.xyz, viewDir) < m.cone.w) { return; }

  // 2. Frustum culling (sphere vs 6 planes via clip-space bounds)
  let clip = input.viewProj * vec4<f32>(m.pos.xyz, 1.0);
  let w = clip.w + m.pos.w;
  if (clip.x < -w || clip.x > w || clip.y < -w || clip.y > w || clip.z < 0.0 || clip.z > w) { return; }

  // 3. Distance LOD classification
  let dist = length(params.cameraPos.xyz - m.pos.xyz);
  var lod = 0u;
  if (dist > params.thresholds.x) { lod = 1u; }
  if (dist > params.thresholds.y) { lod = 2u; }

  // 4. Hi-Z occlusion culling
  if (params.thresholds.z > 0.5) {
    let ndc = clip.xyz / clip.w;
    let size = f32(textureDimensions(hizTex).x);
    let uv = vec2<i32>(clamp((ndc.xy * 0.5 + 0.5) * size, vec2<f32>(0.0), vec2<f32>(size - 1.0)));
    if (ndc.z > textureLoad(hizTex, uv, 0).r) { return; }
  }

  if (lod == 0u) {
    let o = atomicAdd(&ind0.instanceCount, 1u); out0.meshlets[o] = m;
  } else if (lod == 1u) {
    let o = atomicAdd(&ind1.instanceCount, 1u); out1.meshlets[o] = m;
  } else {
    let o = atomicAdd(&ind2.instanceCount, 1u); out2.meshlets[o] = m;
  }
}
`;

const renderWGSL = `
struct Meshlet { pos: vec4<f32>, cone: vec4<f32>, color: vec4<f32>, extra: vec4<f32>, };
struct SceneData { viewProj: mat4x4<f32>, meshlets: array<Meshlet>, };
@group(0) @binding(0) var<storage, read> scene: SceneData;
struct VSOut { @builtin(position) clipPos: vec4<f32>, @location(0) normal: vec3<f32>, @location(1) color: vec3<f32>, };
@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  var out: VSOut;
  let m = scene.meshlets[idx];
  out.clipPos = scene.viewProj * vec4<f32>(position + m.pos.xyz, 1.0);
  out.normal = normal;
  out.color = m.color.rgb;
  return out;
}
@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let diff = max(dot(n, normalize(vec3<f32>(0.5, 0.8, 1.0))), 0.0);
  return vec4<f32>(in.color * (0.15 + 0.85 * diff), 1.0);
}
`;

const cullPipe = device.createMeshletCullPipeline( device.createShaderModule( cullWGSL ), 'cs_cull_meshlets' );
const renderPipe = device.createMeshPipeline( device.createShaderModule( renderWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );

const meshletCount = 100000;
const inputFloats = new Float32Array( 16 + meshletCount * 16 );
inputFloats.set( viewProj, 0 );
for ( let i = 0; i < meshletCount; i ++ ) {

	const b = 16 + i * 16;
	inputFloats[ b + 0 ] = ( ( i % 100 ) - 50 ) * 0.7;
	inputFloats[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 0.7;
	inputFloats[ b + 2 ] = - 6 - ( i % 40 );
	inputFloats[ b + 3 ] = 0.5;
	inputFloats[ b + 4 ] = 0; inputFloats[ b + 5 ] = 0;
	inputFloats[ b + 6 ] = ( i % 2 === 0 ) ? 1 : - 1; // half back-facing
	inputFloats[ b + 7 ] = 0;
	const m = i % 3;
	inputFloats[ b + 8 ] = m === 0 ? 0.9 : 0.25;
	inputFloats[ b + 9 ] = m === 1 ? 0.9 : 0.55;
	inputFloats[ b + 10 ] = m === 2 ? 0.9 : 0.35;
	inputFloats[ b + 11 ] = m;

}
const inBuf = backend.createBuffer( inputFloats.byteLength, 0x80 | 0x08 );
device.writeBuffer( inBuf, 0, Buffer.from( inputFloats.buffer ) );
const outBufs = [ 0, 1, 2 ].map( () => backend.createBuffer( inputFloats.byteLength, 0x80 | 0x08 ) );
for ( const b of outBufs ) device.writeBuffer( b, 0, Buffer.from( viewProj.buffer ) );

const indInit = lods.map( ( l ) => new Uint32Array( [ l.indexCount, 0, 0, 0, 0 ] ) );
const indBufs = lods.map( ( l ) => backend.createBuffer( 20, 0x80 | 0x100 | 0x08 | 0x04 ) );
const indRead = lods.map( () => backend.createBuffer( 20, 0x08 | 0x01 ) );

const params = new Float32Array( 8 );
const paramsBuffer = backend.createBuffer( params.byteLength, 0x40 | 0x08 );
const cullBG = device.createMeshletCullBindGroup( cullPipe, inBuf, outBufs[ 0 ], outBufs[ 1 ], outBufs[ 2 ], indBufs[ 0 ], indBufs[ 1 ], indBufs[ 2 ], hizView, paramsBuffer );
const renderBGs = outBufs.map( ( b ) => device.createStorageBindGroup( renderPipe, b ) );

const qs = device.createTimestampQuerySet( 4 );
const qRes = backend.createBuffer( 32, 0x200 | 0x04 );
const qRead = backend.createBuffer( 32, 0x08 | 0x01 );

function writeHiZ( occluded ) {

	const data = new Float32Array( 64 * 64 ).fill( 1.0 );
	if ( occluded ) {

		for ( let y = 16; y < 48; y ++ ) for ( let x = 16; x < 48; x ++ ) data[ y * 64 + x ] = 0.08;

	}
	device.writeHizTexture( hizTex, Buffer.from( data.buffer ) );

}

function median( values ) {

	const s = [ ...values ].sort( ( a, b ) => a - b );
	return s[ Math.floor( s.length * 0.5 ) ];

}

function run( label, { thresholds, occluded } ) {

	writeHiZ( occluded );
	params.set( [ ...cameraPos, 0, ...thresholds ], 0 );
	device.writeBuffer( paramsBuffer, 0, Buffer.from( params.buffer ) );

	const samples = [];
	const cullSamples = [];
	const drawSamples = [];
	let counts = [ 0, 0, 0 ];
	const workgroups = Math.ceil( meshletCount / 64 );
	for ( let f = 0; f < 120; f ++ ) {

		for ( let i = 0; i < 3; i ++ ) device.writeBuffer( indBufs[ i ], 0, Buffer.from( indInit[ i ].buffer ) );
		device.renderLodIndirectTimedStages(
			colorView, depthView, cullPipe, cullBG, renderPipe,
			renderBGs[ 0 ], renderBGs[ 1 ], renderBGs[ 2 ],
			lods[ 0 ].vb, lods[ 0 ].ib, indBufs[ 0 ],
			lods[ 1 ].vb, lods[ 1 ].ib, indBufs[ 1 ],
			lods[ 2 ].vb, lods[ 2 ].ib, indBufs[ 2 ],
			workgroups, qs, qRes, qRead
		);
		const raw = backend.readBuffer( qRead );
		const t0 = raw.readBigUInt64LE( 0 );
		const cullMs = Number( raw.readBigUInt64LE( 8 ) - t0 ) * periodNs / 1e6;
		const drawMs = Number( raw.readBigUInt64LE( 24 ) - raw.readBigUInt64LE( 16 ) ) * periodNs / 1e6;
		const ms = Number( raw.readBigUInt64LE( 24 ) - t0 ) * periodNs / 1e6;
		if ( f >= 20 ) {

			samples.push( ms );
			cullSamples.push( cullMs );
			drawSamples.push( drawMs );

		}
		if ( f === 119 ) {

			const readEnc = backend.createCommandEncoder();
			for ( let i = 0; i < 3; i ++ ) readEnc.copyBufferToBuffer( indBufs[ i ], indRead[ i ], 20 );
			backend.submit( readEnc.finish() );
			const rawInd = indRead.map( ( b ) => backend.readBuffer( b ) );
			counts = rawInd.map( ( b ) => Array.from( { length: 5 }, ( _, k ) => b.readUInt32LE( k * 4 ) ) );

		}

	}
	const visible = counts.map( ( c ) => c[ 1 ] );
	const triangles = counts.map( ( c, i ) => Math.round( c[ 1 ] * lods[ i ].indexCount / 3 ) );
	const totalTriangles = triangles.reduce( ( a, b ) => a + b, 0 );
	console.log( `${ label }` );
	console.log( `    median ${ median( samples ).toFixed( 3 ) } ms (${ Math.round( 1000 / median( samples ) ) } FPS) | cull ${ median( cullSamples ).toFixed( 3 ) } ms / draw ${ median( drawSamples ).toFixed( 3 ) } ms` );
	console.log( `    visible L0/L1/L2: ${ visible.join( ' / ' ) } (${ visible.reduce( ( a, b ) => a + b, 0 ) } total) | submitted tris: ${ triangles.map( ( t ) => ( t / 1000 ).toFixed( 0 ) + 'K' ).join( ' / ' ) } (${ ( totalTriangles / 1000 ).toFixed( 0 ) }K total)` );
	return median( samples );

}

console.log( `${ ( meshletCount / 1000 ).toFixed( 0 ) }K meshlets, ${ ( meshletCount * 48 / 1000 ).toFixed( 0 ) }K triangles-ish, 3 LOD indirect draws\n` );
const baseline = run( 'Cone + frustum only (V0.6-style, LOD/Hi-Z off)', { thresholds: [ 1e9, 1e9, 0, 0 ], occluded: false } );
const combined = run( 'Cone + frustum + LOD + Hi-Z (V0.12)', { thresholds: [ 30, 60, 1, 0 ], occluded: true } );
console.log( `\nV0.12 summary | combined ${ combined.toFixed( 3 ) } ms vs baseline ${ baseline.toFixed( 3 ) } ms | occlusion+LOD delta ${ ( combined - baseline ).toFixed( 3 ) } ms` );
