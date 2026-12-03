import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';
import { Matrix4 } from '../src/math/Matrix4.js';

/**
 * V0.11 — TAA + Temporal Upscaling foundations.
 *
 * Extends the V0.10 IBL scene with a fullscreen temporal resolve:
 *   - Halton(2,3) jittered projection (subpixel sampling)
 *   - Depth-based motion vectors via current/previous view-projection
 *   - History buffer (ping-pong by resolve -> history copy)
 *   - 3x3 neighborhood clamping to reject stale history
 *   - Disocclusion / off-screen rejection
 *   - Temporal upscaling: scene at 0.75x, resolve at full resolution
 *
 * Reports GPU timestamp medians for scene-only vs scene+TAA, and a
 * static-scene flicker metric (mean consecutive-frame luma delta) with and
 * without temporal accumulation.
 */

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const device = backend.wgpuDevice;
const periodNs = device.getTimestampPeriod();
console.log( `FourJS V0.11 TAA + Temporal Upscaling on ${ backend.adapterInfo.name } (${ backend.adapterInfo.backend })\n` );

const outW = 800, outH = 600;
const renderScale = 0.75;
const lowW = 600, lowH = 450;

const colorTex = backend.createTexture( lowW, lowH, 'rgba8unorm', 0x10 | 0x04 | 0x01 );
const depthTex = backend.createTexture( lowW, lowH, 'depth24plus', 0x10 | 0x04 );
const historyTex = backend.createTexture( outW, outH, 'rgba8unorm', 0x04 | 0x02 | 0x01 );
const resolveTex = backend.createTexture( outW, outH, 'rgba8unorm', 0x10 | 0x01 );

const colorView = colorTex.createView();
const depthView = depthTex.createView();
const historyView = historyTex.createView();
const resolveView = resolveTex.createView();

// --- Scene: V0.10 split-sum IBL shader (unchanged lighting model) ------------
const sceneWGSL = `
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

fn env_brdf_approx(roughness: f32, NdotV: f32) -> vec2<f32> {
  let c0 = vec4<f32>(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4<f32>(1.0, 0.0425, 1.04, -0.04);
  let r = roughness * c0 + c1;
  let a004 = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  return vec2<f32>(-1.04, 1.04) * a004 + r.zw;
}
fn sample_irradiance(N: vec3<f32>) -> vec3<f32> {
  return mix(vec3<f32>(0.18, 0.14, 0.10), vec3<f32>(0.45, 0.65, 1.0), N.y * 0.5 + 0.5);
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
  let diffuse = sample_irradiance(N) * in.color;
  let brdf = env_brdf_approx(in.roughness, NdotV);
  let specular = sample_prefiltered_env(R, in.roughness) * (F0 * brdf.x + brdf.y);
  return vec4<f32>(kD * diffuse + specular, 1.0);
}
`;

const geo = new SphereGeometry( 0.25, 16, 12 );
const pos = geo.getAttribute( 'position' ), norm = geo.getAttribute( 'normal' ), idx = geo.getIndex();
const vData = new Float32Array( pos.count * 6 );
for ( let i = 0; i < pos.count; i ++ ) {

	vData[ i * 6 ] = pos.getX( i ); vData[ i * 6 + 1 ] = pos.getY( i ); vData[ i * 6 + 2 ] = pos.getZ( i );
	vData[ i * 6 + 3 ] = norm.getX( i ); vData[ i * 6 + 4 ] = norm.getY( i ); vData[ i * 6 + 5 ] = norm.getZ( i );

}
const iData = new Uint32Array( idx.array );
const vb = backend.createBuffer( vData.byteLength, 0x20 | 0x08 );
device.writeBuffer( vb, 0, Buffer.from( vData.buffer ) );
const ib = backend.createBuffer( iData.byteLength, 0x10 | 0x08 );
device.writeBuffer( ib, 0, Buffer.from( iData.buffer ) );

const instanceCount = 100000;
const visibleCount = 50000;
const sceneData = new Float32Array( 16 + instanceCount * 8 );
for ( let i = 0; i < instanceCount; i ++ ) {

	const b = 16 + i * 8;
	sceneData[ b + 0 ] = ( ( i % 100 ) - 50 ) * 0.8;
	sceneData[ b + 1 ] = ( ( Math.floor( i / 100 ) % 100 ) - 50 ) * 0.8;
	sceneData[ b + 2 ] = - ( i % 30 );
	sceneData[ b + 3 ] = 0.1 + ( ( i % 5 ) * 0.2 );
	sceneData[ b + 4 ] = 0.85; sceneData[ b + 5 ] = 0.65; sceneData[ b + 6 ] = 0.35;
	sceneData[ b + 7 ] = ( i % 2 === 0 ) ? 0.95 : 0.05;

}
const sceneBuffer = backend.createBuffer( sceneData.byteLength, 0x80 | 0x08 );
device.writeBuffer( sceneBuffer, 0, Buffer.from( sceneData.buffer ) );
const scenePipe = device.createMeshPipeline( device.createShaderModule( sceneWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );
const sceneBG = device.createStorageBindGroup( scenePipe, sceneBuffer );

// --- Temporal resolve shader ------------------------------------------------
const taaWGSL = `
struct TaaParams {
  resolution: vec2<f32>,
  jitter: vec2<f32>,
  alpha: f32,
  reset: f32,
  frameIndex: f32,
  pad: f32,
  currentViewProj: mat4x4<f32>,
  inverseCurrentViewProj: mat4x4<f32>,
  previousViewProj: mat4x4<f32>,
};
@group(0) @binding(0) var currentTex: texture_2d<f32>;
@group(0) @binding(1) var historyTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var texSampler: sampler;
@group(0) @binding(4) var<uniform> params: TaaParams;

struct VSOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex fn vs_fullscreen(@builtin(vertex_index) vi: u32) -> VSOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  let xy = pts[vi];
  var out: VSOut;
  out.position = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}

@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let current = textureSampleLevel(currentTex, texSampler, uv, 0.0).rgb;

  // Motion vectors: reconstruct world position from depth, then reproject
  // using last frame's view-projection matrix.
  let depthSize = vec2<f32>(textureDimensions(depthTex));
  let dCoord = clamp(vec2<i32>(uv * depthSize), vec2<i32>(0), vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1));
  let d = textureLoad(depthTex, dCoord, 0);
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let worldH = params.inverseCurrentViewProj * vec4<f32>(ndc, d, 1.0);
  let world = worldH.xyz / worldH.w;
  let prevClip = params.previousViewProj * vec4<f32>(world, 1.0);
  let prevNdc = prevClip.xyz / prevClip.w;
  let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
  let velocity = uv - prevUv;

  // Neighborhood clamping: 3x3 min/max of the current frame.
  let texel = 1.0 / vec2<f32>(textureDimensions(currentTex));
  var lo = vec3<f32>(1.0);
  var hi = vec3<f32>(0.0);
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      let s = textureSampleLevel(currentTex, texSampler, uv + vec2<f32>(f32(x), f32(y)) * texel, 0.0).rgb;
      lo = min(lo, s);
      hi = max(hi, s);
    }
  }

  let onScreen = all(prevUv >= vec2<f32>(0.0)) && all(prevUv <= vec2<f32>(1.0));
  let reject = params.reset > 0.5 || ! onScreen || length(velocity) > 0.05;
  let history = textureSampleLevel(historyTex, texSampler, prevUv, 0.0).rgb;
  let clamped = clamp(history, lo, hi);
  let accumulated = mix(clamped, current, params.alpha);
  let result = select(accumulated, current, reject);
  return vec4<f32>(result, 1.0);
}
`;

const sampler = backend.createSampler( 'linear', 'clamp-to-edge' );
const taaPipe = backend.createTaaPipeline( device.createShaderModule( taaWGSL ), 'vs_fullscreen', 'fs_main', 'rgba8unorm' );
const taaParams = new Float32Array( 56 ); // 224 bytes
const taaParamsBuffer = backend.createBuffer( taaParams.byteLength, 0x40 | 0x08 );
const taaBG = backend.createTaaBindGroup( taaPipe, colorView, historyView, depthView, sampler, taaParamsBuffer );

const qs = device.createTimestampQuerySet( 4 );
const qRes = backend.createBuffer( 32, 0x200 | 0x04 );
const qRead = backend.createBuffer( 32, 0x08 | 0x01 );
const resolvedBytesPerRow = 3328; // 800 * 4 padded to 256
const lowBytesPerRow = 2560; // 600 * 4 padded to 256
const resolvedRead = backend.createBuffer( resolvedBytesPerRow * outH, 0x08 | 0x01 );
const lowResRead = backend.createBuffer( lowBytesPerRow * lowH, 0x08 | 0x01 );

// --- Camera / projection ----------------------------------------------------
const camera = new PerspectiveCamera( 45, lowW / lowH, 0.1, 500 );
const projection = new Float32Array( 16 );
const pv = new Matrix4();
const invPV = new Matrix4();
const prevPV = new Matrix4();

function halton( index, base ) {

	let f = 1, r = 0;
	while ( index > 0 ) {

		f /= base;
		r += f * ( index % base );
		index = Math.floor( index / base );

	}
	return r;

}

function updateCamera( frame, moving ) {

	const t = moving ? frame * 0.02 : 0;
	camera.position.set( Math.sin( t ) * 3, 5 + Math.cos( t ) * 1, 45 );
	camera.lookAt( 0, 0, 0 );
	camera.updateMatrixWorld();

	// WebGPU clip space uses z in [0, 1] (unlike Three.js's [-1, 1] default).
	const f = 1 / Math.tan( ( 45 * Math.PI / 180 ) / 2 );
	const near = 0.1, far = 500;
	projection.fill( 0 );
	projection[ 0 ] = f / ( lowW / lowH );
	projection[ 5 ] = f;
	projection[ 10 ] = far / ( near - far );
	projection[ 11 ] = - 1;
	projection[ 14 ] = ( far * near ) / ( near - far );

	const jx = moving ? 0 : ( halton( frame + 1, 2 ) - 0.5 ) * 2 / lowW;
	const jy = moving ? 0 : ( halton( frame + 1, 3 ) - 0.5 ) * 2 / lowH;
	projection[ 8 ] = jx;
	projection[ 9 ] = jy;

	prevPV.copy( pv );
	pv.fromArray( projection ).multiply( camera.matrixWorldInverse );
	invPV.copy( pv ).invert();
	return [ jx, jy ];

}

function median( values ) {

	const s = [ ...values ].sort( ( a, b ) => a - b );
	return s[ Math.floor( s.length * 0.5 ) ];

}

function renderFrame( { taa, alpha, frame, moving } ) {

	const [ jx, jy ] = updateCamera( frame, moving );

	taaParams.set( [ outW, outH, jx * lowW / 2, jy * lowH / 2, alpha, frame === 0 || ! taa ? 1 : 0, frame, 0 ], 0 );
	taaParams.set( pv.elements, 8 );
	taaParams.set( invPV.elements, 24 );
	taaParams.set( prevPV.elements, 40 );
	device.writeBuffer( taaParamsBuffer, 0, Buffer.from( taaParams.buffer ) );

	sceneData.set( pv.elements, 0 );
	device.writeBuffer( sceneBuffer, 0, Buffer.from( sceneData.buffer ) );

	const enc = backend.createCommandEncoder();
	enc.renderInstancedMeshTimed( colorView, depthView, scenePipe, sceneBG, vb, ib, iData.length, visibleCount, qs, 0, 1 );
	if ( taa ) {

		enc.renderTaaTimed( resolveView, taaPipe, taaBG, qs, 2, 3 );
		enc.copyTextureToTexture( resolveTex, historyTex );
		enc.resolveTimestampQuery( qs, 4, qRes, qRead );
		enc.copyTextureToBuffer( resolveTex, resolvedRead, resolvedBytesPerRow );

	} else {

		enc.resolveTimestampQuery( qs, 2, qRes, qRead );
		enc.copyTextureToBuffer( colorTex, lowResRead, lowBytesPerRow );

	}
	backend.submit( enc.finish() );

	const raw = backend.readBuffer( qRead );
	const t0 = raw.readBigUInt64LE( 0 );
	const sceneMs = Number( raw.readBigUInt64LE( 8 ) - t0 ) * periodNs / 1e6;
	// Queries: 0/1 = scene pass, 2/3 = temporal resolve.
	const lastEnd = taa ? raw.readBigUInt64LE( 24 ) : raw.readBigUInt64LE( 8 );
	const ms = Number( lastEnd - t0 ) * periodNs / 1e6;
	const resolveMs = taa ? Number( raw.readBigUInt64LE( 24 ) - raw.readBigUInt64LE( 16 ) ) * periodNs / 1e6 : 0;
	const pixels = backend.readBuffer( taa ? resolvedRead : lowResRead );
	return { ms, sceneMs, resolveMs, pixels, width: taa ? outW : lowW, bytesPerRow: taa ? resolvedBytesPerRow : lowBytesPerRow };

}

function meanLuma( pixels, width, bytesPerRow, height ) {

	let sum = 0, n = 0;
	for ( let y = 0; y < height; y += 8 ) {
		for ( let x = 0; x < width; x += 8 ) {

			const o = y * bytesPerRow + x * 4;
			sum += 0.2126 * pixels[ o ] + 0.7152 * pixels[ o + 1 ] + 0.0722 * pixels[ o + 2 ];
			n ++;

		}
	}
	return sum / n;

}

// --- Phase A: static scene, jittered, no temporal accumulation --------------
console.log( 'Phase A — jittered, no TAA (static camera)' );
const baselineTimes = [];
let prevLuma = null;
let flickerNoTaa = 0;
for ( let f = 0; f < 60; f ++ ) {

	const r = renderFrame( { taa: false, alpha: 1, frame: f, moving: false } );
	if ( f >= 20 ) baselineTimes.push( r.ms );
	const l = meanLuma( r.pixels, r.width, r.bytesPerRow, lowH );
	if ( f >= 20 && prevLuma !== null ) flickerNoTaa += Math.abs( l - prevLuma );
	prevLuma = l;

}
flickerNoTaa /= 39;
console.log( `  scene only: median ${ median( baselineTimes ).toFixed( 3 ) } ms | flicker ${ flickerNoTaa.toFixed( 5 ) }` );

// --- Phase B: static scene, jittered, TAA accumulation ----------------------
console.log( '\nPhase B — jittered + TAA, alpha = 0.10 (static camera)' );
const taaTimes = [];
let resolveTimes = [];
let prevLumaTaa = null;
let flickerTaa = 0;
for ( let f = 0; f < 60; f ++ ) {

	const r = renderFrame( { taa: true, alpha: 0.1, frame: f, moving: false } );
	if ( f >= 20 ) {

		taaTimes.push( r.ms );
		resolveTimes.push( r.resolveMs );

	}
	const l = meanLuma( r.pixels, r.width, r.bytesPerRow, outH );
	if ( f >= 20 && prevLumaTaa !== null ) flickerTaa += Math.abs( l - prevLumaTaa );
	prevLumaTaa = l;

}
flickerTaa /= 39;
console.log( `  scene + TAA: median ${ median( taaTimes ).toFixed( 3 ) } ms | resolve median ${ median( resolveTimes ).toFixed( 3 ) } ms | flicker ${ flickerTaa.toFixed( 5 ) }` );
console.log( `  temporal stability: ${ ( flickerNoTaa / Math.max( flickerTaa, 1e-6 ) ).toFixed( 2 ) }x less flicker with accumulation` );

// --- Phase C: moving camera, motion-vector reprojection active --------------
console.log( '\nPhase C — moving camera (depth reprojection / motion vectors active)' );
const movingTimes = [];
for ( let f = 0; f < 60; f ++ ) {

	const r = renderFrame( { taa: true, alpha: 0.1, frame: f, moving: true } );
	if ( f >= 20 ) movingTimes.push( r.ms );

}
console.log( `  scene + TAA: median ${ median( movingTimes ).toFixed( 3 ) } ms` );

const overhead = median( taaTimes ) - median( baselineTimes );
console.log( `\nV0.11 summary | TAA overhead: ${ overhead.toFixed( 3 ) } ms | ${ ( 1000 / median( taaTimes ) ).toFixed( 0 ) } FPS-equivalent | render scale ${ renderScale }` );
console.log( 'Next: variance clipping, previous-depth disocclusion test, and GPU-timing-driven dynamic resolution.' );
