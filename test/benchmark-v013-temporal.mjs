import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { Matrix4 } from '../src/math/Matrix4.js';

/**
 * V0.13 — Temporal Stability.
 *
 * Extends the V0.11 velocity-buffer TAA with:
 *   - YCoCg 3x3 variance clipping of history (gamma)
 *   - previous-depth world-position disocclusion detection
 *   - motion-dependent history weighting (alpha grows with velocity)
 *
 * Controlled ablations disable each feature in turn and compare against the
 * full resolver on identical scenes. GPU timestamp queries measure the resolve
 * pass so the stability cost is explicit.
 */

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const device = backend.wgpuDevice;
const periodNs = device.getTimestampPeriod();
console.log( `FourJS V0.13 Temporal Stability on ${ backend.adapterInfo.name } (${ backend.adapterInfo.backend })\n` );

const outW = 256, outH = 192;
const lowW = 192, lowH = 144;
const bytesPerRow = 1024;

const colorTex = backend.createTexture( lowW, lowH, 'rgba8unorm', 0x10 | 0x04 | 0x01 );
const depthTex = backend.createTexture( lowW, lowH, 'depth24plus', 0x10 | 0x04 | 0x01 );
const prevDepthTex = backend.createTexture( lowW, lowH, 'depth24plus', 0x04 | 0x02 );
const velocityTex = backend.createTexture( lowW, lowH, 'rgba16float', 0x10 | 0x04 );
const historyTex = backend.createTexture( outW, outH, 'rgba8unorm', 0x04 | 0x02 | 0x01 );
const resolveTex = backend.createTexture( outW, outH, 'rgba8unorm', 0x10 | 0x01 );
const colorView = colorTex.createView();
const depthView = depthTex.createView();
const prevDepthView = prevDepthTex.createView();
const velocityView = velocityTex.createView();
const historyView = historyTex.createView();
const resolveView = resolveTex.createView();

// --- Scene with current/previous transforms -> color + velocity -------------
const sceneWGSL = `
struct Instance { current: vec4<f32>, previous: vec4<f32>, color: vec4<f32>, };
struct SceneData {
  viewProj: mat4x4<f32>,
  prevViewProj: mat4x4<f32>,
  lightDir: vec4<f32>,
  instances: array<Instance>,
};
@group(0) @binding(0) var<storage, read> scene: SceneData;
struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec3<f32>,
  @location(2) curClip: vec4<f32>,
  @location(3) prevClip: vec4<f32>,
};
struct FSOut { @location(0) color: vec4<f32>, @location(1) velocity: vec4<f32>, };
@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  let inst = scene.instances[idx];
  let cur = position * inst.current.w + inst.current.xyz;
  let prev = position * inst.previous.w + inst.previous.xyz;
  var out: VSOut;
  out.clip = scene.viewProj * vec4<f32>(cur, 1.0);
  out.curClip = out.clip;
  out.prevClip = scene.prevViewProj * vec4<f32>(prev, 1.0);
  out.normal = normal;
  out.color = inst.color.rgb;
  return out;
}
@fragment fn fs_main(in: VSOut) -> FSOut {
  let N = normalize(in.normal);
  let diff = max(dot(N, normalize(scene.lightDir.xyz)), 0.0);
  var out: FSOut;
  out.color = vec4<f32>(in.color * (0.12 + 0.88 * diff), 1.0);
  let c = in.curClip.xy / in.curClip.w;
  let p = in.prevClip.xy / in.prevClip.w;
  out.velocity = vec4<f32>((c.x - p.x) * 0.5, -(c.y - p.y) * 0.5, 0.0, 1.0);
  return out;
}
`;

const geo = new SphereGeometry( 1, 12, 8 );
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

// --- Stable temporal resolve ------------------------------------------------
const stableWGSL = `
struct TaaParams {
  resolution: vec2<f32>,
  jitter: vec2<f32>,
  alpha: f32,
  reset: f32,
  useVelocity: f32,
  frameIndex: f32,
  currentViewProj: mat4x4<f32>,
  inverseCurrentViewProj: mat4x4<f32>,
  previousViewProj: mat4x4<f32>,
  inversePreviousViewProj: mat4x4<f32>,
  gamma: f32,
  motionScale: f32,
  disocclusionDist: f32,
};
@group(0) @binding(0) var currentTex: texture_2d<f32>;
@group(0) @binding(1) var historyTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var prevDepthTex: texture_depth_2d;
@group(0) @binding(4) var velocityTex: texture_2d<f32>;
@group(0) @binding(5) var texSampler: sampler;
@group(0) @binding(6) var<uniform> params: TaaParams;

struct VSOut { @builtin(position) position: vec4<f32>, @location(0) uv: vec2<f32>, };
@vertex fn vs_fullscreen(@builtin(vertex_index) vi: u32) -> VSOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  let xy = pts[vi];
  var out: VSOut;
  out.position = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}

fn toYCoCg(c: vec3<f32>) -> vec3<f32> {
  let y = dot(c, vec3<f32>(0.25, 0.5, 0.25));
  return vec3<f32>(y, c.r - c.b, c.g - (c.r + c.b) * 0.5);
}
fn fromYCoCg(c: vec3<f32>) -> vec3<f32> {
  let t = c.x - c.z * 0.5;
  return vec3<f32>(t + c.y * 0.5, c.x + c.z, t - c.y * 0.5);
}
fn ndcOf(uv: vec2<f32>) -> vec2<f32> { return vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0); }
fn reconstruct(uv: vec2<f32>, d: f32, inv: mat4x4<f32>) -> vec3<f32> {
  let h = inv * vec4<f32>(ndcOf(uv), d, 1.0);
  return h.xyz / h.w;
}

@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let current = textureSampleLevel(currentTex, texSampler, uv, 0.0).rgb;
  let vel = textureSampleLevel(velocityTex, texSampler, uv, 0.0).xy;
  let prevUv = uv - vel;
  let onScreen = all(prevUv >= vec2<f32>(0.0)) && all(prevUv <= vec2<f32>(1.0));

  // Previous-depth disocclusion: compare world positions reconstructed from
  // the two depth buffers with their respective view-projections.
  let size = vec2<i32>(textureDimensions(depthTex));
  let dCur = textureLoad(depthTex, clamp(vec2<i32>(uv * vec2<f32>(size)), vec2<i32>(0), size - vec2<i32>(1)), 0);
  let worldCur = reconstruct(uv, dCur, params.inverseCurrentViewProj);
  let dPrev = textureLoad(prevDepthTex, clamp(vec2<i32>(prevUv * vec2<f32>(size)), vec2<i32>(0), size - vec2<i32>(1)), 0);
  let worldPrev = reconstruct(prevUv, dPrev, params.inversePreviousViewProj);
  let disoccluded = distance(worldCur, worldPrev) > params.disocclusionDist;

  // Variance clipping in YCoCg over the 3x3 current neighborhood.
  let texel = 1.0 / vec2<f32>(textureDimensions(currentTex));
  var mean = vec3<f32>(0.0);
  var sq = vec3<f32>(0.0);
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      let s = toYCoCg(textureSampleLevel(currentTex, texSampler, uv + vec2<f32>(f32(x), f32(y)) * texel, 0.0).rgb);
      mean = mean + s;
      sq = sq + s * s;
    }
  }
  mean = mean / 9.0;
  let sigma = sqrt(max(sq / 9.0 - mean * mean, vec3<f32>(0.0))) * params.gamma;

  let historyYC = toYCoCg(textureSampleLevel(historyTex, texSampler, prevUv, 0.0).rgb);
  let clipped = fromYCoCg(clamp(historyYC, mean - sigma, mean + sigma));

  // Motion-dependent history weighting: faster pixels trust the current frame.
  let speed = length(vel);
  let a = clamp(params.alpha + speed * params.motionScale, params.alpha, 1.0);
  let lumDiff = abs(mean.x - historyYC.x);
  let reject = params.reset > 0.5 || ! onScreen || disoccluded || speed > 0.12 || lumDiff > 0.6;
  return vec4<f32>(select(mix(clipped, current, a), current, reject), 1.0);
}
`;

const scenePipe = backend.createVelocityPipeline( device.createShaderModule( sceneWGSL ), 'vs_main', 'fs_main', 'rgba8unorm', 'rgba16float' );
const stablePipe = backend.createTaaStablePipeline( device.createShaderModule( stableWGSL ), 'vs_fullscreen', 'fs_main', 'rgba8unorm' );

const objectCount = 8;
const sceneData = new Float32Array( 36 + objectCount * 12 );
const sceneBuffer = backend.createBuffer( sceneData.byteLength, 0x80 | 0x08 );
const sceneBG = device.createStorageBindGroup( scenePipe, sceneBuffer );
const sampler = backend.createSampler();
// Uniform structs are padded to 16-byte alignment: 75 floats -> 304 bytes.
const params = new Float32Array( 76 );
const paramsBuffer = backend.createBuffer( params.byteLength, 0x40 | 0x08 );
const stableBG = backend.createTaaStableBindGroup( stablePipe, colorView, historyView, depthView, prevDepthView, velocityView, sampler, paramsBuffer );

const qs = device.createTimestampQuerySet( 4 );
const qRes = backend.createBuffer( 32, 0x200 | 0x04 );
const qRead = backend.createBuffer( 32, 0x08 | 0x01 );
const readback = backend.createBuffer( bytesPerRow * outH, 0x08 | 0x01 );

const pv = new Matrix4(), invPV = new Matrix4(), prevPV = new Matrix4(), invPrevPV = new Matrix4();
const projection = new Float32Array( 16 );

function halton( index, base ) {

	let f = 1, r = 0;
	while ( index > 0 ) {

		f /= base; r += f * ( index % base ); index = Math.floor( index / base );

	}
	return r;

}

function setCamera( frame ) {

	const f = 1 / Math.tan( ( 45 * Math.PI / 180 ) / 2 );
	const near = 0.1, far = 200;
	projection.fill( 0 );
	projection[ 0 ] = f / ( lowW / lowH );
	projection[ 5 ] = f;
	projection[ 10 ] = far / ( near - far );
	projection[ 11 ] = - 1;
	projection[ 14 ] = ( far * near ) / ( near - far );
	const jx = ( halton( frame + 1, 2 ) - 0.5 ) * 2 / lowW;
	const jy = ( halton( frame + 1, 3 ) - 0.5 ) * 2 / lowH;
	projection[ 8 ] = jx;
	projection[ 9 ] = jy;

	const eye = { x: 0, y: 4, z: 22 };
	const m = new Matrix4();
	m.lookAt( eye, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 } );
	m.setPosition( eye.x, eye.y, eye.z );
	m.invert();
	prevPV.copy( pv );
	invPrevPV.copy( invPV );
	pv.fromArray( projection ).multiply( m );
	invPV.copy( pv ).invert();
	return [ jx * lowW / 2, jy * lowH / 2 ];

}

function renderFrame( state, frame, config ) {

	const jitter = setCamera( frame );
	sceneData.set( pv.elements, 0 );
	sceneData.set( prevPV.elements, 16 );
	sceneData.set( [ state.light[ 0 ], state.light[ 1 ], state.light[ 2 ], 0 ], 32 );
	for ( let i = 0; i < objectCount; i ++ ) {

		const o = state.objects[ i ];
		const b = 36 + i * 12;
		sceneData.set( [ o.cur[ 0 ], o.cur[ 1 ], o.cur[ 2 ], o.scale ], b );
		sceneData.set( [ o.prev[ 0 ], o.prev[ 1 ], o.prev[ 2 ], o.scale ], b + 4 );
		sceneData.set( [ ...o.color, 1 ], b + 8 );

	}
	device.writeBuffer( sceneBuffer, 0, Buffer.from( sceneData.buffer ) );

	params.set( [ outW, outH, jitter[ 0 ], jitter[ 1 ], config.alpha, config.reset ? 1 : 0, 1, frame ], 0 );
	params.set( pv.elements, 8 );
	params.set( invPV.elements, 24 );
	params.set( prevPV.elements, 40 );
	params.set( invPrevPV.elements, 56 );
	params.set( [ config.gamma, config.motionScale, config.disocclusionDist ], 72 );
	device.writeBuffer( paramsBuffer, 0, Buffer.from( params.buffer ) );

	const enc = backend.createCommandEncoder();
	enc.renderVelocityTimed( colorView, velocityView, depthView, scenePipe, sceneBG, vb, ib, iData.length, objectCount, qs, 0, 1 );
	enc.renderTaaTimed( resolveView, stablePipe, stableBG, qs, 2, 3 );
	enc.copyTextureToTexture( resolveTex, historyTex );
	enc.copyTextureToTexture( depthTex, prevDepthTex );
	enc.resolveTimestampQuery( qs, 4, qRes, qRead );
	enc.copyTextureToBuffer( resolveTex, readback, bytesPerRow );
	backend.submit( enc.finish() );

	const raw = backend.readBuffer( qRead );
	const resolveMs = Number( raw.readBigUInt64LE( 24 ) - raw.readBigUInt64LE( 16 ) ) * periodNs / 1e6;
	return { pixels: backend.readBuffer( readback ), resolveMs };

}

const lumaAt = ( px, x, y ) => {

	const o = y * bytesPerRow + x * 4;
	return 0.2126 * px[ o ] + 0.7152 * px[ o + 1 ] + 0.0722 * px[ o + 2 ];

};

function mae( a, b ) {

	let s = 0, n = 0;
	for ( let y = 2; y < outH; y += 4 ) for ( let x = 2; x < outW; x += 4 ) {

		s += Math.abs( lumaAt( a, x, y ) - lumaAt( b, x, y ) ); n ++;

	}
	return s / n;

}

function meanLuma( a ) {

	let s = 0, n = 0;
	for ( let y = 2; y < outH; y += 4 ) for ( let x = 2; x < outW; x += 4 ) {

		s += lumaAt( a, x, y ); n ++;

	}
	return s / n;

}

function median( a ) {

	const s = [ ...a ].sort( ( x, y ) => x - y );
	return s[ Math.floor( s.length * 0.5 ) ];

}

const full = { alpha: 0.1, gamma: 1.0, motionScale: 20.0, disocclusionDist: 2.0 };
const configs = {
	full,
	noVarianceClip: { ...full, gamma: 100 }, // sigma so large the clamp is a no-op
	noMotionWeight: { ...full, motionScale: 0 },
	noDisocclusion: { ...full, disocclusionDist: 1000 },
};

function makeState( kind, f ) {

	const objects = Array.from( { length: objectCount }, ( _, i ) => {

		const x = ( i % 4 - 1.5 ) * 2.8;
		const y = ( Math.floor( i / 4 ) - 1 ) * 2.8;
		const c = i % 3;
		return {
			cur: [ x, y, -8 ], prev: [ x, y, -8 ], scale: 0.9,
			color: c === 0 ? [ 1, 0.95, 0.85 ] : c === 1 ? [ 0.05, 0.05, 0.08 ] : [ 0.9, 0.2, 0.1 ],
		};

	} );
	if ( kind === 'fast' || kind === 'disocclusion' ) {

		const speed = kind === 'fast' ? 0.32 : 0.55;
		for ( const o of objects ) {

			o.prev[ 0 ] = o.cur[ 0 ];
			o.cur[ 0 ] = o.prev[ 0 ] + ( f + 1 ) * speed;
			o.cur[ 1 ] = o.prev[ 1 ] + Math.sin( f * 0.4 ) * 0.3;

		}

	}
	return { objects, light: [ 0.5, 0.8, 1 ] };

}

let failures = 0;
function check( ok, label, detail ) {

	console.log( `  ${ ok ? 'PASS' : 'FAIL' }  ${ label }${ detail ? ' — ' + detail : '' }` );
	if ( ! ok ) failures ++;

}

function run( kind, config, frames = 26 ) {

	let last = null, flicker = 0, prevMean = 0;
	const times = [];
	for ( let f = 0; f < frames; f ++ ) {

		const r = renderFrame( makeState( kind, f ), f, { ...config, reset: false } );
		last = r;
		if ( f >= 6 ) {

			times.push( r.resolveMs );
			flicker += Math.abs( meanLuma( r.pixels ) - prevMean );

		}
		prevMean = meanLuma( r.pixels );

	}
	return { pixels: last.pixels, flicker: flicker / ( frames - 6 ), resolveMs: median( times ) };

}

function groundTruth( kind, frame ) {

	return renderFrame( makeState( kind, frame ), frame, { ...full, alpha: 1, reset: true } ).pixels;

}

for ( const kind of [ 'fast', 'disocclusion', 'static' ] ) {

	console.log( `${ kind === 'fast' ? 'Fast-moving high-contrast objects' : kind === 'disocclusion' ? 'Disocclusion behind sliding objects' : 'Static scene, jitter only' }` );
	const gt = groundTruth( kind, 25 );
	const results = {};
	for ( const [ name, config ] of Object.entries( configs ) ) results[ name ] = run( kind, config );
	for ( const [ name, r ] of Object.entries( results ) ) {

		console.log( `    ${ name.padEnd( 15 ) } MAE ${ mae( r.pixels, gt ).toFixed( 4 ) } | flicker ${ r.flicker.toFixed( 4 ) } | resolve ${ r.resolveMs.toFixed( 3 ) } ms` );

	}
	const base = mae( results.full.pixels, gt );
	check( base <= mae( results.noVarianceClip.pixels, gt ) + 0.005, 'variance clipping helps', `${ base.toFixed( 4 ) } vs ${ mae( results.noVarianceClip.pixels, gt ).toFixed( 4 ) }` );
	check( base <= mae( results.noMotionWeight.pixels, gt ) + 0.005, 'motion-dependent weighting helps', `${ base.toFixed( 4 ) } vs ${ mae( results.noMotionWeight.pixels, gt ).toFixed( 4 ) }` );
	check( base <= mae( results.noDisocclusion.pixels, gt ) + 0.005, 'previous-depth disocclusion helps', `${ base.toFixed( 4 ) } vs ${ mae( results.noDisocclusion.pixels, gt ).toFixed( 4 ) }` );
	if ( kind === 'static' ) check( results.full.flicker <= results.noVarianceClip.flicker, 'variance clipping reduces static flicker', `${ results.full.flicker.toFixed( 4 ) } vs ${ results.noVarianceClip.flicker.toFixed( 4 ) }` );
	console.log( '' );

}

console.log( `${ failures === 0 ? 'ALL V0.13 TEMPORAL CHECKS PASSED' : failures + ' V0.13 TEMPORAL CHECK(S) FAILED' }` );
process.exitCode = failures === 0 ? 0 : 1;
