import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import WGPUBackend from '../../src/renderers/wgpu/WGPUBackend.js';
import { BoxGeometry } from '../../src/geometries/BoxGeometry.js';
import { CylinderGeometry } from '../../src/geometries/CylinderGeometry.js';
import { SphereGeometry } from '../../src/geometries/SphereGeometry.js';
import { ConeGeometry } from '../../src/geometries/ConeGeometry.js';
import { Matrix4 } from '../../src/math/Matrix4.js';
import { writePNG } from './png.mjs';

/**
 * FourJS architectural demo — a small, fully furnished apartment.
 *
 * Geometry is assembled procedurally from primitives and rendered with the
 * native wgpu backend using a two-sided lit shader (sun + three interior
 * point lights + hemisphere ambient, ACES tone mapping). Output is written as
 * PNG files next to this script.
 */

const here = dirname( fileURLToPath( import.meta.url ) );
const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const device = backend.wgpuDevice;
const periodNs = device.getTimestampPeriod();

const width = 1024, height = 768;
console.log( `FourJS architectural rendering demo on ${ backend.adapterInfo.name } (${ backend.adapterInfo.backend })\n` );

// ---------------------------------------------------------------------------
// Geometry assembly
// ---------------------------------------------------------------------------
const unitBox = new BoxGeometry( 1, 1, 1 );
const unitCylinder = new CylinderGeometry( 0.5, 0.5, 1, 16 );
const unitSphere = new SphereGeometry( 0.5, 16, 12 );
const unitCone = new ConeGeometry( 0.5, 1, 16 );

const vertices = [];
const indices = [];

const MAT = {
	generic: 0,
	wood: 1,
	wall: 2,
	fabric: 3,
	glass: 4,
	metal: 5,
	plant: 6,
	lamp: 7,
	rug: 8,
	art: 9,
};

function addShape( geometry, matrix, color, { roughness = 0.7, metallic = 0, emissive = 0, ao = 1, id = 0 } = {} ) {

	const p = geometry.getAttribute( 'position' );
	const n = geometry.getAttribute( 'normal' );
	const ix = geometry.getIndex();
	const e = matrix.elements;

	// Columns of T*R*S, normalized, give the rotated basis for normals.
	const c0 = [ e[ 0 ], e[ 1 ], e[ 2 ] ];
	const c1 = [ e[ 4 ], e[ 5 ], e[ 6 ] ];
	const c2 = [ e[ 8 ], e[ 9 ], e[ 10 ] ];
	const norm = ( v ) => {

		const l = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] ) || 1;
		return [ v[ 0 ] / l, v[ 1 ] / l, v[ 2 ] / l ];

	};
	const b0 = norm( c0 ), b1 = norm( c1 ), b2 = norm( c2 );
	const base = vertices.length / 14;

	for ( let i = 0; i < p.count; i ++ ) {

		const x = p.getX( i ), y = p.getY( i ), z = p.getZ( i );
		vertices.push(
			e[ 0 ] * x + e[ 4 ] * y + e[ 8 ] * z + e[ 12 ],
			e[ 1 ] * x + e[ 5 ] * y + e[ 9 ] * z + e[ 13 ],
			e[ 2 ] * x + e[ 6 ] * y + e[ 10 ] * z + e[ 14 ],
		);
		const nx = n.getX( i ), ny = n.getY( i ), nz = n.getZ( i );
		const wn = norm( [
			b0[ 0 ] * nx + b1[ 0 ] * ny + b2[ 0 ] * nz,
			b0[ 1 ] * nx + b1[ 1 ] * ny + b2[ 1 ] * nz,
			b0[ 2 ] * nx + b1[ 2 ] * ny + b2[ 2 ] * nz,
		] );
		vertices.push( wn[ 0 ], wn[ 1 ], wn[ 2 ] );
		vertices.push( color[ 0 ], color[ 1 ], color[ 2 ], roughness );
		vertices.push( metallic, emissive, ao, id );

	}

	const ia = ix.array;
	for ( let i = 0; i < ia.length; i ++ ) indices.push( base + ia[ i ] );

}

function transform( x, y, z, sx, sy, sz, rotY = 0 ) {

	const m = new Matrix4().makeTranslation( x, y, z );
	if ( rotY !== 0 ) m.multiply( new Matrix4().makeRotationY( rotY ) );
	return m.multiply( new Matrix4().makeScale( sx, sy, sz ) );

}

function box( x, y, z, sx, sy, sz, color, options = {}, rotY = 0 ) {

	addShape( unitBox, transform( x, y, z, sx, sy, sz, rotY ), color, options );

}

function cylinder( x, y, z, r, h, color, options = {} ) {

	addShape( unitCylinder, transform( x, y, z, r * 2, h, r * 2 ), color, options );

}

function sphere( x, y, z, r, color, options = {} ) {

	addShape( unitSphere, transform( x, y, z, r * 2, r * 2, r * 2 ), color, options );

}

function cone( x, y, z, r, h, color, options = {} ) {

	addShape( unitCone, transform( x, y, z, r * 2, h, r * 2 ), color, options );

}

const PALETTE = {
	wood: [ 0.42, 0.27, 0.15 ],
	woodDark: [ 0.30, 0.19, 0.11 ],
	woodLight: [ 0.62, 0.44, 0.27 ],
	wall: [ 0.87, 0.85, 0.80 ],
	wallDark: [ 0.70, 0.70, 0.68 ],
	fabric: [ 0.63, 0.61, 0.55 ],
	fabricBlue: [ 0.26, 0.36, 0.45 ],
	dark: [ 0.09, 0.10, 0.12 ],
	metal: [ 0.55, 0.57, 0.60 ],
	white: [ 0.92, 0.92, 0.90 ],
	green: [ 0.22, 0.38, 0.22 ],
	terracotta: [ 0.62, 0.31, 0.21 ],
	glass: [ 0.30, 0.45, 0.58 ],
};

// --- Shell ------------------------------------------------------------------
box( 0, - 0.1, 0, 8.2, 0.2, 6.2, PALETTE.wood, { roughness: 0.72, id: MAT.wood } ); // floor
box( 0, 1.6, - 3.05, 8.2, 3.2, 0.14, PALETTE.wall, { roughness: 0.94, ao: 0.88, id: MAT.wall } ); // back wall
box( - 4.05, 1.6, 0, 0.14, 3.2, 6.2, PALETTE.wall, { roughness: 0.94, ao: 0.86, id: MAT.wall } ); // left wall
box( 4.05, 1.6, - 1.6, 0.14, 3.2, 2.9, PALETTE.wall, { roughness: 0.94, ao: 0.88, id: MAT.wall } ); // right wall (cutaway)
box( 0.05, 1.6, - 0.4, 0.12, 3.2, 2.6, PALETTE.wall, { roughness: 0.94, ao: 0.82, id: MAT.wall } ); // partition
box( - 2.0, 3.24, 0, 4.2, 0.16, 6.2, PALETTE.wall, { roughness: 0.95, ao: 0.8, id: MAT.wall } ); // bedroom ceiling
for ( const x of [ - 3.2, - 1.6, 0.0, 1.6, 3.2 ] ) box( x, 3.12, - 1.0, 0.12, 0.18, 4.0, PALETTE.woodDark, { roughness: 0.8, id: MAT.wood } ); // beams

// Baseboards
box( 0, 0.08, - 2.94, 8.0, 0.16, 0.06, PALETTE.white, { roughness: 0.6 } );
box( - 3.94, 0.08, 0, 0.06, 0.16, 5.9, PALETTE.white, { roughness: 0.6 } );
box( 3.94, 0.08, - 1.6, 0.06, 0.16, 2.8, PALETTE.white, { roughness: 0.6 } );

// Windows on the back wall
for ( const wx of [ - 2.7, 2.4 ] ) {

	box( wx, 1.85, - 2.94, 1.7, 1.35, 0.06, PALETTE.glass, { roughness: 0.12, metallic: 0.1, id: MAT.glass } );
	box( wx, 1.85, - 2.88, 0.05, 1.35, 0.06, PALETTE.white, { roughness: 0.5 } );
	box( wx, 1.85, - 2.88, 1.7, 0.05, 0.06, PALETTE.white, { roughness: 0.5 } );
	box( wx, 1.15, - 2.85, 1.85, 0.09, 0.22, PALETTE.white, { roughness: 0.6 } );

}

// --- Living room ------------------------------------------------------------
box( 2.4, 0.02, 0.2, 2.8, 0.03, 2.0, [ 0.44, 0.40, 0.36 ], { roughness: 1, ao: 0.85, id: MAT.rug } ); // rug
// Sofa
box( 3.35, 0.32, 0.2, 1.05, 0.5, 2.4, PALETTE.fabric, { roughness: 0.95, id: MAT.fabric } );
box( 3.78, 0.82, 0.2, 0.22, 1.0, 2.4, PALETTE.fabric, { roughness: 0.95, id: MAT.fabric } );
box( 3.35, 0.62, - 1.02, 1.05, 0.72, 0.22, PALETTE.fabric, { roughness: 0.95, id: MAT.fabric } );
box( 3.35, 0.62, 1.42, 1.05, 0.72, 0.22, PALETTE.fabric, { roughness: 0.95, id: MAT.fabric } );
for ( const cz of [ - 0.6, 0.2, 1.0 ] ) box( 3.25, 0.63, cz, 0.86, 0.16, 0.72, PALETTE.fabricBlue, { roughness: 0.96, id: MAT.fabric } );
// Coffee table
box( 2.1, 0.42, 0.2, 1.15, 0.08, 0.75, PALETTE.woodLight, { roughness: 0.5, id: MAT.wood } );
for ( const ox of [ - 0.48, 0.48 ] ) for ( const oz of [ - 0.28, 0.28 ] ) box( 2.1 + ox, 0.21, 0.2 + oz, 0.07, 0.4, 0.07, PALETTE.wood, { roughness: 0.7, id: MAT.wood } );
box( 2.1, 0.5, 0.2, 0.28, 0.06, 0.2, [ 0.55, 0.25, 0.12 ], { roughness: 0.4 } ); // book
// TV unit + TV
box( 0.5, 0.35, 0.2, 0.45, 0.5, 1.7, PALETTE.wood, { roughness: 0.6, id: MAT.wood } );
box( 0.26, 0.95, 0.2, 0.07, 0.72, 1.35, PALETTE.dark, { roughness: 0.2, metallic: 0.4 } );
box( 0.22, 0.95, 0.2, 0.01, 0.62, 1.22, [ 0.06, 0.10, 0.16 ], { roughness: 0.15, emissive: 0.15 } );
// Bookshelf
box( 2.0, 1.15, - 2.75, 1.7, 2.3, 0.34, PALETTE.wood, { roughness: 0.7, id: MAT.wood } );
for ( const sy of [ 0.35, 0.9, 1.45, 2.0 ] ) {
	box( 2.0, sy, - 2.54, 1.5, 0.05, 0.3, PALETTE.woodLight, { roughness: 0.7, id: MAT.wood } );
	for ( let i = 0; i < 7; i ++ ) {
		const c = [ PALETTE.terracotta, PALETTE.fabricBlue, PALETTE.green, PALETTE.white ][ i % 4 ];
		box( 1.35 + i * 0.2, sy + 0.24, - 2.55, 0.12, 0.42 + ( i % 3 ) * 0.05, 0.2, c, { roughness: 0.85 } );
	}
}
// Floor lamp
cylinder( 0.9, 0.85, 2.35, 0.035, 1.7, PALETTE.metal, { roughness: 0.35, metallic: 0.8, id: MAT.metal } );
cone( 0.9, 1.73, 2.35, 0.28, 0.34, [ 1.0, 0.86, 0.62 ], { roughness: 0.6, emissive: 0.85, id: MAT.lamp } );
cylinder( 0.9, 0.03, 2.35, 0.2, 0.06, PALETTE.metal, { roughness: 0.4, metallic: 0.8 } );
// Plant
cylinder( 3.5, 0.22, - 2.4, 0.22, 0.44, PALETTE.terracotta, { roughness: 0.85 } );
sphere( 3.5, 0.85, - 2.4, 0.5, PALETTE.green, { roughness: 0.9, id: MAT.plant } );
sphere( 3.25, 0.65, - 2.2, 0.28, [ 0.28, 0.46, 0.26 ], { roughness: 0.9, id: MAT.plant } );
sphere( 3.75, 0.68, - 2.55, 0.3, [ 0.19, 0.35, 0.20 ], { roughness: 0.9, id: MAT.plant } );

// --- Kitchen / dining -------------------------------------------------------
box( 1.8, 0.45, - 2.62, 3.4, 0.9, 0.6, PALETTE.wallDark, { roughness: 0.6 } );
box( 1.8, 0.93, - 2.6, 3.5, 0.08, 0.68, [ 0.78, 0.78, 0.75 ], { roughness: 0.35, metallic: 0.1 } );
box( 2.4, 0.96, - 2.6, 0.7, 0.04, 0.44, PALETTE.metal, { roughness: 0.25, metallic: 0.85, id: MAT.metal } );
box( 0.45, 0.95, - 2.6, 0.75, 1.9, 0.68, PALETTE.white, { roughness: 0.4 } ); // fridge
for ( const ux of [ 1.1, 2.3, 3.3 ] ) box( ux, 2.15, - 2.82, 0.95, 0.75, 0.32, PALETTE.wallDark, { roughness: 0.6 } );
// Dining table + chairs
box( 1.6, 0.74, 1.9, 1.5, 0.08, 0.95, PALETTE.woodLight, { roughness: 0.55, id: MAT.wood } );
for ( const ox of [ - 0.62, 0.62 ] ) for ( const oz of [ - 0.36, 0.36 ] ) box( 1.6 + ox, 0.37, 1.9 + oz, 0.08, 0.72, 0.08, PALETTE.wood, { roughness: 0.7, id: MAT.wood } );
for ( const cx of [ 0.75, 2.45 ] ) for ( const cz of [ 1.5, 2.3 ] ) {
	box( cx, 0.46, cz, 0.44, 0.07, 0.44, PALETTE.woodLight, { roughness: 0.7, id: MAT.wood } );
	box( cx + ( cx < 1.6 ? - 0.2 : 0.2 ), 0.78, cz, 0.07, 0.6, 0.44, PALETTE.woodLight, { roughness: 0.7, id: MAT.wood } );
	for ( const ox of [ - 0.17, 0.17 ] ) for ( const oz of [ - 0.17, 0.17 ] ) box( cx + ox, 0.23, cz + oz, 0.05, 0.44, 0.05, PALETTE.wood, { roughness: 0.75, id: MAT.wood } );
}
// Pendant over the table
cylinder( 1.6, 2.75, 1.9, 0.01, 0.85, PALETTE.metal, { roughness: 0.4, metallic: 0.7 } );
cone( 1.6, 2.3, 1.9, 0.28, 0.25, [ 1.0, 0.9, 0.72 ], { roughness: 0.5, emissive: 0.7, id: MAT.lamp } );

// --- Bedroom ----------------------------------------------------------------
box( - 2.5, 0.02, 1.0, 2.6, 0.03, 2.4, [ 0.52, 0.48, 0.42 ], { roughness: 1, ao: 0.85, id: MAT.rug } );
box( - 2.5, 0.25, 1.1, 2.1, 0.5, 2.0, PALETTE.wood, { roughness: 0.7, id: MAT.wood } );
box( - 2.5, 0.62, 1.1, 2.0, 0.3, 1.9, PALETTE.white, { roughness: 0.95, id: MAT.fabric } );
box( - 2.5, 0.8, 1.5, 2.0, 0.08, 1.05, PALETTE.fabricBlue, { roughness: 0.98, id: MAT.fabric } );
for ( const px of [ - 3.0, - 2.0 ] ) box( px, 0.85, 0.48, 0.8, 0.2, 0.42, PALETTE.white, { roughness: 0.95, id: MAT.fabric } );
box( - 2.5, 0.95, 2.16, 2.2, 1.2, 0.14, PALETTE.wood, { roughness: 0.75, id: MAT.wood } );
box( - 3.7, 0.32, 1.9, 0.55, 0.64, 0.5, PALETTE.wood, { roughness: 0.7, id: MAT.wood } );
cylinder( - 3.7, 0.72, 1.9, 0.11, 0.18, [ 1.0, 0.88, 0.7 ], { roughness: 0.5, emissive: 0.8, id: MAT.lamp } );
box( - 3.75, 1.15, - 1.7, 0.6, 2.3, 1.7, PALETTE.wood, { roughness: 0.7, id: MAT.wood } );
box( - 3.42, 1.15, - 1.7, 0.04, 2.1, 1.5, PALETTE.wallDark, { roughness: 0.6 } );
// Wall art
box( - 3.94, 1.9, 0.1, 0.04, 0.85, 1.15, [ 0.55, 0.38, 0.24 ], { roughness: 0.7, id: MAT.art } );
box( - 3.91, 1.9, 0.1, 0.02, 0.7, 1.0, [ 0.78, 0.72, 0.58 ], { roughness: 0.8, id: MAT.art } );
sphere( - 3.88, 1.95, 0.1, 0.22, PALETTE.green, { roughness: 0.9, id: MAT.plant } );

// ---------------------------------------------------------------------------
// Upload geometry
// ---------------------------------------------------------------------------
const vData = new Float32Array( vertices );
const iData = new Uint32Array( indices );
const vb = backend.createBuffer( vData.byteLength, 0x20 | 0x08 );
device.writeBuffer( vb, 0, Buffer.from( vData.buffer ) );
const ib = backend.createBuffer( iData.byteLength, 0x10 | 0x08 );
device.writeBuffer( ib, 0, Buffer.from( iData.buffer ) );

// ---------------------------------------------------------------------------
// Lighting shader
// ---------------------------------------------------------------------------
const houseWGSL = `
struct Uniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  sunColor: vec4<f32>,
  ambientSky: vec4<f32>,
  ambientGround: vec4<f32>,
  point0Pos: vec4<f32>,
  point0Color: vec4<f32>,
  point1Pos: vec4<f32>,
  point1Color: vec4<f32>,
  point2Pos: vec4<f32>,
  point2Color: vec4<f32>,
  params: vec4<f32>, // exposure, fog density, time, unused
  shadowViewProj: mat4x4<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var shadowTex: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) roughness: f32,
  @location(4) mat: vec4<f32>,
};
struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) world: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) roughness: f32,
  @location(4) mat: vec4<f32>,
};

@vertex fn vs_shadow(v: VSIn) -> @builtin(position) vec4<f32> {
  return u.shadowViewProj * vec4<f32>(v.pos, 1.0);
}

@vertex fn vs_main(v: VSIn) -> VSOut {
  var out: VSOut;
  out.clip = u.viewProj * vec4<f32>(v.pos, 1.0);
  out.world = v.pos;
  out.normal = v.normal;
  out.color = v.color;
  out.roughness = v.roughness;
  out.mat = v.mat;
  return out;
}

fn pointLight(p: vec3<f32>, lightPos: vec4<f32>, lightColor: vec4<f32>, N: vec3<f32>) -> vec3<f32> {
  let d = lightPos.xyz - p;
  let dist = length(d);
  let att = 1.0 / (1.0 + 0.42 * dist * dist);
  return lightColor.rgb * lightColor.a * max(dot(N, d / max(dist, 0.001)), 0.0) * att;
}

fn sunShadow(p: vec3<f32>) -> f32 {
  let s = u.shadowViewProj * vec4<f32>(p, 1.0);
  let q = s.xyz / s.w;
  let rawUv = vec2<f32>(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  let uv = clamp(rawUv, vec2<f32>(0.001), vec2<f32>(0.999));
  let texel = 1.0 / 2048.0;
  var sum = 0.0;
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      sum = sum + textureSampleCompare(shadowTex, shadowSampler, uv + vec2<f32>(f32(x), f32(y)) * texel, q.z - 0.0018);
    }
  }
  let inside = f32(q.z >= 0.0 && q.z <= 1.0 && all(rawUv >= vec2<f32>(0.0)) && all(rawUv <= vec2<f32>(1.0)));
  return mix(1.0, sum / 9.0, inside);
}

fn aces(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment fn fs_main(in: VSOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
  var N = normalize(in.normal);
  if (!front) { N = -N; }
  let V = normalize(u.cameraPos.xyz - in.world);
  let L = normalize(u.sunDir.xyz);
  let NoL = max(dot(N, L), 0.0);
  let H = normalize(L + V);
  let shininess = mix(96.0, 8.0, in.roughness);
  let spec = pow(max(dot(N, H), 0.0), shininess) * (1.0 - in.roughness) * 0.6;

  var albedo = in.color;
  if (in.mat.w > 0.5 && in.mat.w < 1.5) {
    // Wood floor: planks across X with subtle grain.
    let plank = fract(in.world.x * 1.05);
    let seam = smoothstep(0.0, 0.035, min(plank, 1.0 - plank));
    let grain = sin(in.world.x * 26.0 + sin(in.world.z * 4.0) * 3.0) * 0.025;
    albedo = albedo * (0.72 + 0.28 * seam + grain);
  } else if (in.mat.w > 1.5 && in.mat.w < 2.5) {
    albedo = albedo * (0.97 + 0.03 * sin(in.world.y * 31.0 + in.world.x * 7.0));
  } else if (in.mat.w > 7.5 && in.mat.w < 8.5) {
    albedo = albedo * (0.88 + 0.12 * sin(in.world.x * 60.0) * sin(in.world.z * 60.0));
  }

  let hemi = mix(u.ambientGround.rgb, u.ambientSky.rgb, N.y * 0.5 + 0.5);
  // Grounding: objects and wall bases get a soft contact darkening.
  let contact = mix(0.62, 1.0, smoothstep(0.0, 0.55, in.world.y));
  let indirect = hemi * in.mat.z * contact;
  let direct = u.sunColor.rgb * u.sunColor.a * NoL * sunShadow(in.world);
  let lamps = pointLight(in.world, u.point0Pos, u.point0Color, N)
            + pointLight(in.world, u.point1Pos, u.point1Color, N)
            + pointLight(in.world, u.point2Pos, u.point2Color, N);

  var color = albedo * (indirect + direct + lamps) + u.sunColor.rgb * spec + albedo * in.mat.y;
  color = color * u.params.x;
  // Gentle distance haze keeps the cutaway edges from feeling hard.
  let dist = length(u.cameraPos.xyz - in.world);
  color = mix(color, u.ambientSky.rgb * 0.9, clamp((dist - 9.0) * u.params.y, 0.0, 0.35));
  return vec4<f32>(pow(aces(color), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

const houseShader = device.createShaderModule( houseWGSL );
const pipe = device.createLitPipeline( houseShader, 'vs_main', 'fs_main', 'rgba8unorm' );
const shadowPipe = device.createShadowPipeline( houseShader, 'vs_shadow' );
const uniforms = new Float32Array( 80 );
const uniformBuffer = backend.createBuffer( uniforms.byteLength, 0x40 | 0x08 );
const shadowTex = backend.createTexture( 2048, 2048, 'depth32float', 0x10 | 0x04 );
const shadowView = shadowTex.createView();
const shadowSampler = device.createComparisonSampler();
const bg = device.createLitBindGroup( pipe, uniformBuffer, shadowView, shadowSampler );
const shadowBG = device.createUniformBindGroup( shadowPipe, uniformBuffer );

const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 );
const depthTex = backend.createTexture( width, height, 'depth24plus', 0x10 );
const colorView = colorTex.createView();
const depthView = depthTex.createView();
const bytesPerRow = width * 4;
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 );
const qs = device.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

function makeProjection( fovY, aspect, near, far ) {

	const m = new Float32Array( 16 );
	const f = 1 / Math.tan( fovY / 2 );
	m[ 0 ] = f / aspect;
	m[ 5 ] = f;
	m[ 10 ] = far / ( near - far );
	m[ 11 ] = - 1;
	m[ 14 ] = ( far * near ) / ( near - far );
	return m;

}

function makeOrtho( left, right, bottom, top, near, far ) {

	const m = new Float32Array( 16 );
	m[ 0 ] = 1 / ( right - left );
	m[ 5 ] = 1 / ( top - bottom );
	m[ 10 ] = 1 / ( near - far );
	m[ 12 ] = - ( right + left ) / ( right - left );
	m[ 13 ] = - ( top + bottom ) / ( top - bottom );
	m[ 14 ] = near / ( near - far );
	m[ 15 ] = 1;
	return m;

}

function renderView( name, eye, target, fov = 60 ) {

	const view = new Matrix4();
	view.lookAt(
		{ x: eye[ 0 ], y: eye[ 1 ], z: eye[ 2 ] },
		{ x: target[ 0 ], y: target[ 1 ], z: target[ 2 ] },
		{ x: 0, y: 1, z: 0 }
	);
	view.setPosition( eye[ 0 ], eye[ 1 ], eye[ 2 ] );
	view.invert();
	const proj = makeProjection( fov * Math.PI / 180, width / height, 0.1, 100 );
	const vp = new Matrix4().fromArray( proj ).multiply( view );
	uniforms.set( vp.elements, 0 );
	uniforms.set( [ eye[ 0 ], eye[ 1 ], eye[ 2 ], 1 ], 16 );
	uniforms.set( [ 0.45, 0.75, 0.42, 0 ], 20 );
	uniforms.set( [ 1.0, 0.94, 0.84, 0.85 ], 24 );
	uniforms.set( [ 0.20, 0.26, 0.34, 0 ], 28 );
	uniforms.set( [ 0.10, 0.08, 0.07, 0 ], 32 );
	uniforms.set( [ 0.9, 1.65, 2.35, 0 ], 36 );
	uniforms.set( [ 1.0, 0.72, 0.40, 1.6 ], 40 );
	uniforms.set( [ 1.6, 2.3, 1.9, 0 ], 44 );
	uniforms.set( [ 1.0, 0.84, 0.58, 1.4 ], 48 );
	uniforms.set( [ - 3.7, 0.85, 1.9, 0 ], 52 );
	uniforms.set( [ 1.0, 0.74, 0.45, 1.2 ], 56 );
	uniforms.set( [ 0.95, 0.012, 0, 0 ], 60 );

	// Sun shadow map: orthographic light camera aimed at the house centre.
	const sd = [ 0.45, 0.75, 0.42 ];
	const sl = Math.hypot( ...sd );
	const sun = sd.map( ( v ) => v / sl );
	const lightEye = [ sun[ 0 ] * 25, 1 + sun[ 1 ] * 25, sun[ 2 ] * 25 ];
	const lightView = new Matrix4();
	lightView.lookAt(
		{ x: lightEye[ 0 ], y: lightEye[ 1 ], z: lightEye[ 2 ] },
		{ x: 0, y: 1, z: 0 },
		{ x: 0, y: 1, z: 0 }
	);
	lightView.setPosition( lightEye[ 0 ], lightEye[ 1 ], lightEye[ 2 ] );
	lightView.invert();
	const lightProj = makeOrtho( - 10, 10, - 10, 10, 1, 70 );
	const shadowVP = new Matrix4().fromArray( lightProj ).multiply( lightView );
	uniforms.set( shadowVP.elements, 64 );
	device.writeBuffer( uniformBuffer, 0, Buffer.from( uniforms.buffer ) );

	const enc = backend.createCommandEncoder();
	enc.renderShadow( shadowView, shadowPipe, shadowBG, vb, ib, iData.length );
	enc.renderGeometryTimed( colorView, depthView, pipe, bg, vb, ib, iData.length, qs, 0, 1 );
	enc.resolveTimestampQuery( qs, 2, qRes, qRead );
	enc.copyTextureToBuffer( colorTex, readback, bytesPerRow );
	backend.submit( enc.finish() );

	const raw = backend.readBuffer( qRead );
	const ms = Number( raw.readBigUInt64LE( 8 ) - raw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;
	const path = join( here, name );
	writePNG( path, width, height, backend.readBuffer( readback ) );
	console.log( `  ${ name } — ${ iData.length / 3 } triangles, ${ ms.toFixed( 3 ) } ms GPU` );

}

console.log( `House: ${ vertices.length / 14 } vertices, ${ iData.length / 3 } triangles\nRendering views:` );
renderView( 'house-living.png', [ 3.0, 1.75, 5.2 ], [ 0.6, 1.0, - 0.7 ], 58 );
renderView( 'house-bedroom.png', [ 0.2, 1.7, 2.9 ], [ - 2.7, 0.9, 0.9 ], 62 );
console.log( `\nImages written to ${ here }` );
