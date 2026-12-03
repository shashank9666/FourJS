import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import DynamicResolutionController from '../src/renderers/wgpu/DynamicResolution.js';

/**
 * V0.14 — Dynamic Resolution.
 *
 * A fill-rate-bound fullscreen pass acts as controllable GPU load. The
 * controller smooths GPU/CPU timings, splits bottlenecks, and applies
 * hysteresis + cooldown before changing resolution. Results are compared
 * against a fixed 1.0x scale.
 */

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const device = backend.wgpuDevice;
const periodNs = device.getTimestampPeriod();
console.log( `FourJS V0.14 Dynamic Resolution on ${ backend.adapterInfo.name } (${ backend.adapterInfo.backend })\n` );

const baseW = 800, baseH = 600;
const targetFrameTime = 10;

const fillWGSL = `
struct Params { iterations: u32, pad0: u32, pad1: u32, pad2: u32, };
@group(0) @binding(0) var<uniform> p: Params;
struct VSOut { @builtin(position) position: vec4<f32>, @location(0) uv: vec2<f32>, };
@vertex fn vs_fullscreen(@builtin(vertex_index) vi: u32) -> VSOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  let xy = pts[vi];
  var out: VSOut;
  out.position = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}
@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  var acc = 0.0;
  for (var i = 0u; i < p.iterations; i = i + 1u) {
    acc = acc + sin(f32(i) * 0.17 + in.uv.x * 3.0) * cos(f32(i) * 0.11 + in.uv.y * 2.0) * 0.0007;
  }
  return vec4<f32>(acc, acc * 0.8, abs(acc) * 0.6, 1.0);
}
`;

const shader = device.createShaderModule( fillWGSL );
const pipe = device.createFullscreenPipeline( shader, 'vs_fullscreen', 'fs_main', 'rgba8unorm' );
const uniform = new Uint32Array( 4 );
const uniformBuffer = backend.createBuffer( uniform.byteLength, 0x40 | 0x08 );
const bg = device.createUniformBindGroup( pipe, uniformBuffer );
const qs = device.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

function makeTarget( scale ) {

	const w = Math.max( 64, Math.round( baseW * scale ) );
	const h = Math.max( 64, Math.round( baseH * scale ) );
	const texture = backend.createTexture( w, h, 'rgba8unorm', 0x10 );
	return { texture, view: texture.createView(), w, h };

}

function renderFrame( view, iterations, cpuBusyMs ) {

	const cpuStart = performance.now();
	if ( cpuBusyMs > 0 ) {

		const until = cpuStart + cpuBusyMs;
		while ( performance.now() < until ) {}

	}
	uniform[ 0 ] = iterations;
	device.writeBuffer( uniformBuffer, 0, Buffer.from( uniform.buffer ) );
	const enc = backend.createCommandEncoder();
	enc.renderFullscreenTimed( view, pipe, bg, qs, 0, 1 );
	enc.resolveTimestampQuery( qs, 2, qRes, qRead );
	backend.submit( enc.finish() );
	// CPU cost must exclude the blocking readback: that wait IS GPU time.
	const submitMs = performance.now() - cpuStart;
	const raw = backend.readBuffer( qRead );
	const syncMs = performance.now() - cpuStart - submitMs;
	const gpuMs = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
	return { gpuMs, cpuMs: submitMs, syncMs };

}

const phases = [
	{ label: 'light load', iterations: 100, frames: 60, cpuBusyMs: 0 },
	{ label: 'heavy fill load', iterations: 2000, frames: 90, cpuBusyMs: 0 },
	{ label: 'recovery', iterations: 100, frames: 60, cpuBusyMs: 0 },
	{ label: 'CPU-bound (GPU idle)', iterations: 100, frames: 40, cpuBusyMs: 6 },
];

function median( a ) {

	const s = [ ...a ].sort( ( x, y ) => x - y );
	return s[ Math.floor( s.length * 0.5 ) ];

}

function p95( a ) {

	const s = [ ...a ].sort( ( x, y ) => x - y );
	return s[ Math.floor( s.length * 0.95 ) ];

}

function run( useDynamic ) {

	const controller = new DynamicResolutionController( {
		targetFrameTime,
		minScale: 0.5,
		maxScale: 1.0,
		step: 0.05,
		hysteresis: 0.75,
		cooldownFrames: 8,
	} );
	let lastScale = - 1;
	let target = null;
	const allGpu = [];
	const allCpu = [];
	let overshoot = 0;
	let total = 0;
	const trace = [];

	for ( const phase of phases ) {

		const gpu = [], cpu = [], scales = [];
		for ( let f = 0; f < phase.frames; f ++ ) {

			const wallStart = performance.now();
			const prev = controller.pending;
			const scale = useDynamic && prev ? controller.update( prev.gpuMs, prev.cpuMs, prev.gpuMs + prev.cpuMs ) : 1;
			if ( scale !== lastScale ) {

				target = makeTarget( scale );
				lastScale = scale;

			}
			const r = renderFrame( target.view, phase.iterations, phase.cpuBusyMs );
			const frameMs = performance.now() - wallStart;
			// The controller consumes last frame's timing on the NEXT frame,
			// so it never reacts to a same-frame measurement.
			controller.pending = r;

			gpu.push( r.gpuMs );
			cpu.push( r.cpuMs );
			scales.push( scale );
			allGpu.push( r.gpuMs );
			allCpu.push( r.cpuMs );
			if ( r.gpuMs > targetFrameTime + 2 ) overshoot ++;
			total ++;
			if ( f % 20 === 0 ) trace.push( `${ phase.label }@${ f }: ${ scale.toFixed( 2 ) }x/${ r.gpuMs.toFixed( 1 ) }ms (ema ${ controller.gpuEma.toFixed( 1 ) }/${ controller.cpuEma.toFixed( 1 ) }, ${ controller.bottleneck })` );

		}
		console.log( `  ${ phase.label.padEnd( 22 ) } gpu median ${ median( gpu ).toFixed( 2 ) } ms | scale ${ Math.min( ...scales ).toFixed( 2 ) }..${ Math.max( ...scales ).toFixed( 2 ) } (${ scales[ scales.length - 1 ].toFixed( 2 ) })` );

	}

	console.log( `  overall gpu median ${ median( allGpu ).toFixed( 2 ) } ms | p95 ${ p95( allGpu ).toFixed( 2 ) } ms | cpu median ${ median( allCpu ).toFixed( 2 ) } ms | over budget ${ ( 100 * overshoot / total ).toFixed( 1 ) }%` );
	if ( useDynamic ) console.log( `  trace: ${ trace.join( '  ' ) }` );
	return { controller, allGpu, overshoot, total, trace };

}

console.log( 'Fixed 1.0x scale:' );
const fixed = run( false );
console.log( '\nDynamic controller:' );
const dynamic = run( true );

console.log( `\nV0.14 summary | overshoot ${ ( 100 * fixed.overshoot / fixed.total ).toFixed( 1 ) }% -> ${ ( 100 * dynamic.overshoot / dynamic.total ).toFixed( 1 ) }% | final scale ${ dynamic.controller.scale.toFixed( 2 ) }x | bottleneck ${ dynamic.controller.bottleneck }` );
console.log( 'Controller uses EMA smoothing, separate CPU/GPU classification, a 1.5ms up / 0.75ms down dead zone and an 8-frame cooldown.' );
