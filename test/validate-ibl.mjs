import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';

/**
 * V0.10 IBL validation harness.
 *
 * Three controlled A/B checks against the split-sum shader used by
 * benchmark-v010-ibl.mjs:
 *   1. direct lighting only vs. direct + IBL (with env intensity = 0 as control)
 *   2. metallic / dielectric across roughness 0 -> 1
 *   3. HDR environments (bright light source, dark region) across exposures
 *
 * Each probe renders a uniform-driven fullscreen triangle, reads back RGBA8,
 * and checks the sampled pixel. Values are clamped to [0, 1] by the render
 * target, so NaN/unorm pathological cases are reported as clamped output.
 */

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const device = backend.wgpuDevice;

console.log( `FourJS V0.10 IBL validation on ${ backend.adapterInfo.name } (${ backend.adapterInfo.backend })\n` );

// --- Params (64 bytes): 8 scalars, then two vec4s ---------------------------
// mode, metallic, roughness, envIntensity, exposure, envBrightness, normalY,
// directScale, viewDir.xyz, color.xyz. directScale lets the probes isolate IBL.
const iblWGSL = `
struct Params {
  mode: f32,
  metallic: f32,
  roughness: f32,
  envIntensity: f32,
  exposure: f32,
  envBrightness: f32,
  normalY: f32,
  directScale: f32,
  viewDir: vec4<f32>,
  color: vec4<f32>,
};
@group(0) @binding(0) var<uniform> p: Params;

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

fn env_brdf_approx(roughness: f32, NdotV: f32) -> vec2<f32> {
  let c0 = vec4<f32>(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4<f32>(1.0, 0.0425, 1.04, -0.04);
  let r = roughness * c0 + c1;
  let a004 = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  return vec2<f32>(-1.04, 1.04) * a004 + r.zw;
}

fn sample_irradiance(N: vec3<f32>, brightness: f32) -> vec3<f32> {
  let sky = vec3<f32>(0.45, 0.65, 1.0) * brightness;
  let ground = vec3<f32>(0.18, 0.14, 0.10);
  return mix(ground, sky, N.y * 0.5 + 0.5);
}

fn sample_prefiltered_env(R: vec3<f32>, roughness: f32, brightness: f32) -> vec3<f32> {
  let dark = vec3<f32>(0.015, 0.02, 0.03);
  let sky = mix(dark, vec3<f32>(0.75, 0.88, 1.0), R.y * 0.5 + 0.5);
  let sun = pow(max(dot(R, normalize(vec3<f32>(0.5, 0.8, 1.0))), 0.0), mix(128.0, 4.0, roughness));
  return sky + vec3<f32>(1.0, 0.95, 0.85) * sun * brightness * (1.0 - roughness * 0.7);
}

@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let ny = clamp(p.normalY, -1.0, 1.0);
  let N = vec3<f32>(0.0, ny, sqrt(max(0.0, 1.0 - ny * ny)));
  let V = normalize(p.viewDir.xyz);
  let R = reflect(-V, N);
  let NdotV = max(dot(N, V), 0.001);

  let F0 = mix(vec3<f32>(0.04), p.color.rgb, p.metallic);
  let F = F0 + (max(vec3<f32>(1.0 - p.roughness), F0) - F0) * pow(1.0 - NdotV, 5.0);
  let kD = (1.0 - F) * (1.0 - p.metallic);

  // Analytic directional light, present in both modes.
  let L = normalize(vec3<f32>(0.4, 0.8, 0.6));
  let direct = p.color.rgb * max(dot(N, L), 0.0) * 0.8 * p.directScale;

  var result = direct;
  if (p.mode >= 0.5) {
    let irradiance = sample_irradiance(N, p.envBrightness) * p.envIntensity;
    let diffuse = irradiance * p.color.rgb;
    let prefiltered = sample_prefiltered_env(R, p.roughness, p.envBrightness) * p.envIntensity;
    let brdf = env_brdf_approx(p.roughness, NdotV);
    let specular = prefiltered * (F0 * brdf.x + brdf.y);
    result = direct + kD * diffuse + specular;
  }

  return vec4<f32>(result * p.exposure, 1.0);
}
`;

const shader = device.createShaderModule( iblWGSL );
const pipe = device.createFullscreenPipeline( shader, 'vs_fullscreen', 'fs_main', 'rgba8unorm' );

const width = 64, height = 4;
const bytesPerRow = 256;
const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 );
const colorView = colorTex.createView();
const params = new Float32Array( 16 ); // 64 bytes
const paramsBuffer = backend.createBuffer( params.byteLength, 0x40 | 0x08 );
const bg = device.createUniformBindGroup( pipe, paramsBuffer );
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 );

const defaults = {
	mode: 0,
	metallic: 0,
	roughness: 0.5,
	envIntensity: 1,
	exposure: 1,
	envBrightness: 0,
	normalY: 0.6,
	directScale: 1,
	viewDir: [ 0, 0, 1, 0 ],
	color: [ 0.5, 0.5, 0.5, 1 ],
};

function probe( overrides ) {

	const o = { ...defaults, ...overrides };
	params.set( [ o.mode, o.metallic, o.roughness, o.envIntensity, o.exposure, o.envBrightness, o.normalY, o.directScale ], 0 );
	params.set( o.viewDir, 8 );
	params.set( o.color, 12 );
	device.writeBuffer( paramsBuffer, 0, Buffer.from( params.buffer ) );

	const enc = backend.createCommandEncoder();
	enc.renderFullscreen( colorView, pipe, bg );
	enc.copyTextureToBuffer( colorTex, readback, bytesPerRow );
	backend.submit( enc.finish() );

	const raw = backend.readBuffer( readback );
	return [ raw[ 0 ] / 255, raw[ 1 ] / 255, raw[ 2 ] / 255 ];

}

const luma = ( c ) => 0.2126 * c[ 0 ] + 0.7152 * c[ 1 ] + 0.0722 * c[ 2 ];
const delta = ( a, b ) => Math.max( Math.abs( a[ 0 ] - b[ 0 ] ), Math.abs( a[ 1 ] - b[ 1 ] ), Math.abs( a[ 2 ] - b[ 2 ] ) );
const fmt = ( c ) => `[${ c.map( ( v ) => v.toFixed( 3 ) ).join( ', ' ) }]`;

let failures = 0;
function check( ok, label, detail ) {

	console.log( `  ${ ok ? 'PASS' : 'FAIL' }  ${ label }${ detail ? ' — ' + detail : '' }` );
	if ( ! ok ) failures ++;

}

// ---------------------------------------------------------------------------
console.log( 'Test 1 — direct lighting only vs. direct + IBL' );
const directOnly = probe( { mode: 0 } );
const directPlusIBL = probe( { mode: 1 } );
const iblOffControl = probe( { mode: 1, envIntensity: 0 } );
check( luma( directPlusIBL ) > luma( directOnly ) + 0.01, 'IBL adds indirect energy', `${ fmt( directOnly ) } -> ${ fmt( directPlusIBL ) }` );
check( delta( directOnly, iblOffControl ) <= 1 / 255, 'A/B control: envIntensity=0 matches direct-only', `max delta ${ delta( directOnly, iblOffControl ).toFixed( 4 ) }` );

// ---------------------------------------------------------------------------
console.log( '\nTest 2 — metallic / dielectric across roughness 0 -> 1' );
const iblOnly = { mode: 1, directScale: 0, envBrightness: 0 }; // isolate indirect light, avoid clipping
for ( const metallic of [ 0, 1 ] ) {

	let previous = null;
	let maxStep = 0;
	let valid = true;
	for ( let i = 0; i <= 10; i ++ ) {

		const c = probe( { ...iblOnly, metallic, roughness: i / 10 } );
		if ( c.some( ( v ) => ! Number.isFinite( v ) || v < 0 || v > 1 ) ) valid = false;
		if ( previous !== null ) maxStep = Math.max( maxStep, Math.abs( luma( c ) - luma( previous ) ) );
		previous = c;

	}
	check( valid, `${ metallic ? 'metallic' : 'dielectric' } roughness sweep is finite and in [0,1]` );
	check( maxStep > 0.002, `${ metallic ? 'metallic' : 'dielectric' } response varies with roughness`, `max step ${ maxStep.toFixed( 4 ) }` );

}
const dielectric = probe( { ...iblOnly, metallic: 0, roughness: 0.1 } );
const metal = probe( { ...iblOnly, metallic: 1, roughness: 0.1 } );
check( Math.abs( luma( dielectric ) - luma( metal ) ) > 0.02, 'metal vs dielectric differ at low roughness', `${ fmt( dielectric ) } vs ${ fmt( metal ) }` );

// ---------------------------------------------------------------------------
console.log( '\nTest 3 — HDR environment (bright sun / dark ground) across exposures' );
// N = +Y and V chosen so R points at the sun direction (0.5, 0.8, 1).
const hdrBase = {
	mode: 1,
	directScale: 0,
	roughness: 0.2,
	metallic: 0.5,
	normalY: 1,
	viewDir: [ -0.364, 0.581, -0.727, 0 ],
	envBrightness: 0,
	envIntensity: 1,
};
const darkEnv = probe( hdrBase );
const brightEnv = probe( { ...hdrBase, envBrightness: 32 } );
check( luma( brightEnv ) > luma( darkEnv ) + 0.1, 'bright light source raises environment response', `${ fmt( darkEnv ) } -> ${ fmt( brightEnv ) }` );

// Reflection vector aimed below the horizon: dark ground region only.
const groundRegion = probe( { ...hdrBase, normalY: -0.8, viewDir: [ 0, 0, 1, 0 ] } );
check( luma( groundRegion ) < 0.15, 'dark / ground region stays low', fmt( groundRegion ) );

const exposures = [ 0.25, 1, 4 ].map( ( exposure ) => probe( { ...hdrBase, envBrightness: 1, exposure } ) );
check( exposures.every( ( c ) => c.every( ( v ) => Number.isFinite( v ) && v >= 0 && v <= 1 ) ), 'HDR exposure probes are finite and clamped' );
check( luma( exposures[ 0 ] ) <= luma( exposures[ 1 ] ) && luma( exposures[ 1 ] ) <= luma( exposures[ 2 ] ), 'exposure increase is monotonic', exposures.map( fmt ).join( ' -> ' ) );

// ---------------------------------------------------------------------------
console.log( '\nEnvironment-map preprocessing provenance (V0.10)' );
console.log( '  Irradiance and prefiltered specular are analytic WGSL functions evaluated PER FRAGMENT, EVERY FRAME.' );
console.log( '  The BRDF integration step is a closed-form Karis fit, not a sampled LUT texture.' );
console.log( '  No offline baking and no load-time cubemap convolution exist yet: preprocessing cost is in the hot path.' );
console.log( '  Consequence: V0.10 vs V0.9 timings do not isolate IBL cost; a texture-based prefilter path is needed for a true A/B.' );

console.log( `\n${ failures === 0 ? 'ALL IBL VALIDATION CHECKS PASSED' : failures + ' IBL VALIDATION CHECK(S) FAILED' }` );
process.exitCode = failures === 0 ? 0 : 1;
