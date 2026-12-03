import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { inflateSync } from 'node:zlib';
import WGPUBackend from '../../src/renderers/wgpu/WGPUBackend.js';
import { WGPUPostPipeline } from '../../src/renderers/wgpu/WGPUPost.js';
import WGPUPhysicalCamera from '../../src/renderers/wgpu/WGPUPhysicalCamera.js';
import { PostProcessVolume, PostProcessVolumeManager } from '../../src/renderers/wgpu/WGPUPostProcessVolume.js';
import WGPUAtmosphere from '../../src/renderers/wgpu/WGPUAtmosphere.js';
import { Matrix4 } from '../../src/math/Matrix4.js';
import { Quaternion } from '../../src/math/Quaternion.js';
import { Vector3 } from '../../src/math/Vector3.js';

// ---------------------------------------------------------------------------
// Minimal 8-bit PNG Decoder (RGB / RGBA)
// ---------------------------------------------------------------------------
function decodePNG( buf ) {
	let offset = 8;
	let width = 0, height = 0, colorType = 6;
	const idat = [];
	while ( offset < buf.length ) {
		const len = buf.readUInt32BE( offset );
		const type = buf.toString( 'ascii', offset + 4, offset + 8 );
		const data = buf.subarray( offset + 8, offset + 8 + len );
		if ( type === 'IHDR' ) {
			width = data.readUInt32BE( 0 );
			height = data.readUInt32BE( 4 );
			colorType = data[ 9 ];
		} else if ( type === 'IDAT' ) {
			idat.push( data );
		} else if ( type === 'IEND' ) {
			break;
		}
		offset += 12 + len;
	}
	const raw = inflateSync( Buffer.concat( idat ) );
	const bpp = colorType === 6 ? 4 : ( colorType === 2 ? 3 : 4 );
	const stride = width * bpp;
	const rgba = new Uint8Array( width * height * 4 );
	const prev = new Uint8Array( stride );
	const curr = new Uint8Array( stride );
	for ( let y = 0; y < height; y ++ ) {
		const rowStart = y * ( stride + 1 );
		const filter = raw[ rowStart ];
		for ( let i = 0; i < stride; i ++ ) {
			const x = raw[ rowStart + 1 + i ];
			const a = i >= bpp ? curr[ i - bpp ] : 0;
			const b = prev[ i ];
			const c = i >= bpp ? prev[ i - bpp ] : 0;
			let val = x;
			if ( filter === 1 ) val = ( x + a ) & 0xff;
			else if ( filter === 2 ) val = ( x + b ) & 0xff;
			else if ( filter === 3 ) val = ( x + ( ( a + b ) >> 1 ) ) & 0xff;
			else if ( filter === 4 ) {
				const p = a + b - c;
				const pa = Math.abs( p - a ), pb = Math.abs( p - b ), pc = Math.abs( p - c );
				val = ( x + ( pa <= pb && pa <= pc ? a : ( pb <= pc ? b : c ) ) ) & 0xff;
			}
			curr[ i ] = val;
		}
		prev.set( curr );
		for ( let x = 0; x < width; x ++ ) {
			const dst = ( y * width + x ) * 4;
			const src = x * bpp;
			rgba[ dst ] = curr[ src ];
			rgba[ dst + 1 ] = curr[ src + 1 ];
			rgba[ dst + 2 ] = curr[ src + 2 ];
			rgba[ dst + 3 ] = bpp === 4 ? curr[ src + 3 ] : 255;
		}
	}
	return { width, height, data: rgba };
}

const WIDTH = 1920;
const HEIGHT = 1080;

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const device = backend.wgpuDevice;

// ---------------------------------------------------------------------------
// Minimal GLB Loader (parses Walnut_Kitchen_Sketchfab.glb)
// ---------------------------------------------------------------------------
function loadGLB( filePath ) {
	const buf = readFileSync( filePath );
	const jsonLen = buf.readUInt32LE( 12 );
	const gltf = JSON.parse( buf.toString( 'utf8', 20, 20 + jsonLen ) );
	const binOffset = 20 + jsonLen + 8;
	const bin = buf.subarray( binOffset );

	function getAccessor( idx ) {
		const acc = gltf.accessors[ idx ];
		const bv = gltf.bufferViews[ acc.bufferView ];
		const byteOff = ( bv.byteOffset ?? 0 ) + ( acc.byteOffset ?? 0 );
		const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[ acc.type ];
		const count = acc.count * comps;
		const ab = bin.buffer.slice( bin.byteOffset + byteOff, bin.byteOffset + byteOff + count * 4 );
		if ( acc.componentType === 5126 ) return new Float32Array( ab );
		if ( acc.componentType === 5125 ) return new Uint32Array( ab );
		if ( acc.componentType === 5123 ) {
			const u16 = new Uint16Array( bin.buffer.slice( bin.byteOffset + byteOff, bin.byteOffset + byteOff + count * 2 ) );
			return Uint32Array.from( u16 );
		}
		return new Float32Array( ab );
	}

	// Decode embedded PNG images
	const textures = [];
	for ( const tex of gltf.textures ?? [] ) {
		const img = gltf.images[ tex.source ];
		if ( img?.bufferView !== undefined ) {
			const bv = gltf.bufferViews[ img.bufferView ];
			const start = bin.byteOffset + ( bv.byteOffset ?? 0 );
			const slice = Buffer.from( bin.buffer, start, bv.byteLength );
			textures.push( decodePNG( slice ) );
		} else {
			textures.push( null );
		}
	}

	const batches = new Map(); // matKey -> { texIdx, col, rough, metal, vertices: [], indices: [] }
	let minX = Infinity, minY = Infinity, minZ = Infinity;
	let maxX = - Infinity, maxY = - Infinity, maxZ = - Infinity;

	function traverse( nodeIdx, parentMat ) {
		const node = gltf.nodes[ nodeIdx ];
		const local = new Matrix4();
		if ( node.matrix ) {
			local.fromArray( node.matrix );
		} else {
			const t = node.translation ?? [ 0, 0, 0 ];
			const r = node.rotation ?? [ 0, 0, 0, 1 ];
			const s = node.scale ?? [ 1, 1, 1 ];
			local.compose(
				new Vector3( t[ 0 ], t[ 1 ], t[ 2 ] ),
				new Quaternion( r[ 0 ], r[ 1 ], r[ 2 ], r[ 3 ] ),
				new Vector3( s[ 0 ], s[ 1 ], s[ 2 ] )
			);
		}
		const world = new Matrix4().multiplyMatrices( parentMat, local );

		if ( node.name && /backdrop|studio|panel/i.test( node.name ) ) return;
		if ( node.mesh !== undefined ) {
			const mesh = gltf.meshes[ node.mesh ];
			for ( const prim of mesh.primitives ) {
				const pos = getAccessor( prim.attributes.POSITION );
				const norm = prim.attributes.NORMAL !== undefined ? getAccessor( prim.attributes.NORMAL ) : null;
				const uv = prim.attributes.TEXCOORD_0 !== undefined ? getAccessor( prim.attributes.TEXCOORD_0 ) : null;
				const matIdx = prim.material ?? - 1;
				const mat = matIdx >= 0 ? gltf.materials[ matIdx ] : null;
				const isGlass = ( mat?.name && /glass|pane|sheet|blind/i.test( mat.name ) ) || mat?.alphaMode === 'BLEND';
				if ( isGlass ) continue;
				const pbr = mat?.pbrMetallicRoughness ?? {};
				const texIdx = pbr.baseColorTexture?.index ?? - 1;
				const col = pbr.baseColorFactor ?? ( texIdx >= 0 ? [ 1.0, 1.0, 1.0, 1.0 ] : [ 0.72, 0.58, 0.44, 1.0 ] );
				const rough = pbr.roughnessFactor ?? 0.45;
				const metal = pbr.metallicFactor ?? 0.0;

				if ( ! batches.has( matIdx ) ) {
					const isGlass = ( mat?.name && /glass/i.test( mat.name ) ) || mat?.alphaMode === 'BLEND';
					batches.set( matIdx, { texIdx, col, rough, metal, castShadow: ! isGlass, vertices: [], indices: [] } );
				}
				const batch = batches.get( matIdx );

				// 8 floats per vertex: pos(3), norm(3), uv(2)
				const base = batch.vertices.length / 8;
				const v = new Vector3();
				const n = new Vector3();
				for ( let i = 0; i < pos.length; i += 3 ) {
					v.set( pos[ i ], pos[ i + 1 ], pos[ i + 2 ] ).applyMatrix4( world );
					if ( Number.isFinite( v.x ) && Number.isFinite( v.y ) && Number.isFinite( v.z ) ) {
						minX = Math.min( minX, v.x ); minY = Math.min( minY, v.y ); minZ = Math.min( minZ, v.z );
						maxX = Math.max( maxX, v.x ); maxY = Math.max( maxY, v.y ); maxZ = Math.max( maxZ, v.z );
					} else {
						v.set( 0, 0, 0 );
					}
					if ( norm ) n.set( norm[ i ], norm[ i + 1 ], norm[ i + 2 ] ).transformDirection( world ).normalize();
					else n.set( 0, 1, 0 );
					const u = uv ? uv[ ( i / 3 ) * 2 ] : 0.0;
					const w = uv ? uv[ ( i / 3 ) * 2 + 1 ] : 0.0;
					batch.vertices.push( v.x, v.y, v.z, n.x, n.y, n.z, u, w );
				}
				if ( prim.indices !== undefined ) {
					const idx = getAccessor( prim.indices );
					for ( let i = 0; i < idx.length; i ++ ) batch.indices.push( base + idx[ i ] );
				} else {
					for ( let i = 0; i < pos.length / 3; i ++ ) batch.indices.push( base + i );
				}
			}
		}
		for ( const c of node.children ?? [] ) traverse( c, world );
	}

	const scene = gltf.scenes[ gltf.scene ?? 0 ];
	for ( const n of scene.nodes ?? [] ) traverse( n, new Matrix4() );

	const cx = Number.isFinite( minX + maxX ) ? ( minX + maxX ) * 0.5 : 0.0;
	const cy = Number.isFinite( minY + maxY ) ? ( minY + maxY ) * 0.5 : 1.2;
	const cz = Number.isFinite( minZ + maxZ ) ? ( minZ + maxZ ) * 0.5 : 0.0;
	const rad = Math.hypot( maxX - minX, maxY - minY, maxZ - minZ ) * 0.5;
	const batchList = [];
	for ( const b of batches.values() ) {
		batchList.push( {
			texIdx: b.texIdx,
			col: b.col,
			rough: b.rough,
			metal: b.metal,
			castShadow: b.castShadow,
			vertices: new Float32Array( b.vertices ),
			indices: new Uint32Array( b.indices ),
		} );
	}
	return {
		batches: batchList,
		textures,
		center: [ cx, cy, cz ],
		radius: Number.isFinite( rad ) && rad > 0.01 ? rad : 5.0,
	};
}

const model = loadGLB( 'walnut-kitchen-stage/source/Walnut_Kitchen_Sketchfab.glb' );
const totalVerts = model.batches.reduce( ( s, b ) => s + b.vertices.length / 8, 0 );
const totalTris = model.batches.reduce( ( s, b ) => s + b.indices.length / 3, 0 );
console.error( 'GLB loaded:', { batches: model.batches.length, textures: model.textures.length, verts: totalVerts, tris: totalTris, center: model.center, radius: model.radius } );

const shaderCode = /* wgsl */`
struct Uniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  sunColor: vec4<f32>,
  iblParams: vec4<f32>, // x = ibl_intensity, y = sky_zenith, z = exposure, w = tonemap_mode
  extra: vec4<f32>,     // x = god_rays, y = bloom_strength, z = contrast, w = saturation
  matColor: vec4<f32>,  // rgb = baseColorFactor, a = roughness
  matParams: vec4<f32>, // x = metallic
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var baseColorTex: texture_2d<f32>;
@group(0) @binding(2) var texSampler: sampler;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var mrTex: texture_2d<f32>;
@group(0) @binding(5) var shadowMap: texture_depth_2d;
@group(0) @binding(6) var shadowSampler: sampler_comparison;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VsOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) world: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

const PI: f32 = 3.14159265359;

@vertex
fn vs_main(in: VsIn) -> VsOut {
  var out: VsOut;
  out.clip = u.viewProj * vec4<f32>(in.pos, 1.0);
  out.world = in.pos;
  out.norm = in.norm;
  out.uv = in.uv;
  return out;
}

@vertex
fn vs_shadow(in: VsIn) -> @builtin(position) vec4<f32> {
  return u.lightViewProj * vec4<f32>(in.pos, 1.0);
}

fn hash13(p3: vec3<f32>) -> f32 {
  var p = fract(p3 * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

fn sample_env(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let d = normalize(dir);
  let sun_dir = normalize(u.sunDir.xyz);
  let up = d.y;
  let horizon = vec3<f32>(0.68, 0.76, 0.86);
  let zenith = vec3<f32>(0.20, 0.36, 0.68) * u.iblParams.y;
  let ground = vec3<f32>(0.24, 0.20, 0.16);
  var env = mix(horizon, zenith, pow(max(up, 0.0), 0.6));
  if (up < 0.0) { env = mix(horizon * 0.50, ground, clamp(-up * 2.5, 0.0, 1.0)); }
  let sun_dot = max(dot(d, sun_dir), 0.0);
  let sharp = mix(256.0, 8.0, roughness * roughness);
  env += u.sunColor.rgb * pow(sun_dot, sharp) * u.sunColor.w * 0.35;
  return env * u.iblParams.x;
}

fn distribution_ggx(n_dot_h: f32, r: f32) -> f32 {
  let a = r * r; let a2 = a * a;
  let denom = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 0.0001);
}
fn geometry_schlick(n_dot_v: f32, r: f32) -> f32 {
  let k = ((r + 1.0) * (r + 1.0)) / 8.0;
  return n_dot_v / max(n_dot_v * (1.0 - k) + k, 0.0001);
}
fn fresnel_schlick(cos_t: f32, f0: vec3<f32>) -> vec3<f32> {
  return f0 + (1.0 - f0) * pow(clamp(1.0 - cos_t, 0.0, 1.0), 5.0);
}
fn fresnel_rough(cos_t: f32, f0: vec3<f32>, r: f32) -> vec3<f32> {
  return f0 + (max(vec3<f32>(1.0 - r), f0) - f0) * pow(clamp(1.0 - cos_t, 0.0, 1.0), 5.0);
}

const POISSON: array<vec2<f32>, 16> = array<vec2<f32>, 16>(
  vec2<f32>(-0.94201624, -0.39906216), vec2<f32>(0.94558609, -0.76890725),
  vec2<f32>(-0.09418410, -0.92938870), vec2<f32>(0.34495938, 0.29387760),
  vec2<f32>(-0.91588581, 0.45771432), vec2<f32>(-0.81544232, -0.87912464),
  vec2<f32>(-0.38277543, 0.27676845), vec2<f32>(0.97484398, 0.75648379),
  vec2<f32>(0.44323325, -0.97511554), vec2<f32>(0.53742981, -0.47373420),
  vec2<f32>(-0.26496911, -0.41893023), vec2<f32>(0.79197514, 0.19090188),
  vec2<f32>(-0.24188840, 0.99706507), vec2<f32>(-0.81409955, 0.91437590),
  vec2<f32>(0.19984126, 0.78641367), vec2<f32>(0.14383161, -0.14100790)
);

fn calc_shadow(world: vec3<f32>, n_dot_l: f32) -> f32 {
  let lp = u.lightViewProj * vec4<f32>(world, 1.0);
  let proj = lp.xyz / lp.w;
  let uv = proj.xy * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || proj.z > 1.0) { return 1.0; }
  let bias = max(0.0012 * (1.0 - n_dot_l), 0.0003);
  let spread = 2.0 / 2048.0;
  var s = 0.0;
  for (var i = 0; i < 16; i++) {
    s += textureSampleCompare(shadowMap, shadowSampler, uv + POISSON[i] * spread, proj.z - bias);
  }
  return s / 16.0;
}

fn calc_god_rays(world: vec3<f32>) -> vec3<f32> {
  if (u.extra.x <= 0.01) { return vec3<f32>(0.0); }
  let cam = u.cameraPos.xyz;
  let ray = world - cam;
  let dist = min(length(ray), 18.0);
  let dir = normalize(ray);
  let steps = 12;
  let step_len = dist / f32(steps);
  let jitter = hash13(world * 37.0);
  var accum = 0.0;
  for (var i = 0; i < steps; i++) {
    let p = cam + dir * ((f32(i) + jitter) * step_len);
    let lp = u.lightViewProj * vec4<f32>(p, 1.0);
    let proj = lp.xyz / lp.w;
    let uv = proj.xy * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
    if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && proj.z <= 1.0) {
      accum += textureSampleCompare(shadowMap, shadowSampler, uv, proj.z - 0.002);
    }
  }
  let phase = pow(max(dot(dir, normalize(u.sunDir.xyz)), 0.0), 3.0) * 0.7 + 0.3;
  return u.sunColor.rgb * (accum / f32(steps)) * phase * u.extra.x * 0.32;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let tex_srgb = textureSample(baseColorTex, texSampler, in.uv);
  let tex_lin = pow(max(tex_srgb.rgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  let albedo = tex_lin * u.matColor.rgb;

  // Derivative bump/normal & roughness variation from baseColor texture + micro-grain
  let tex_lum = dot(tex_lin, vec3<f32>(0.299, 0.587, 0.114));
  let dpdx_l = dpdx(tex_lum);
  let dpdy_l = dpdy(tex_lum);
  let grain = hash13(floor(in.world * 180.0)) - 0.5;
  let roughness = clamp(u.matColor.a + (0.5 - tex_lum) * 0.18 + grain * 0.03, 0.04, 1.0);
  let metallic = clamp(u.matParams.x, 0.0, 1.0);

  let bump = vec3<f32>(-dpdx_l * 2.2 + grain * 0.015, 0.0, -dpdy_l * 2.2 - grain * 0.015);
  let n = normalize(in.norm + bump);
  let v = normalize(u.cameraPos.xyz - in.world);
  let r = reflect(-v, n);
  let n_dot_v = max(dot(n, v), 0.001);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);

  let l = normalize(u.sunDir.xyz);
  let h = normalize(v + l);
  let n_dot_l = max(dot(n, l), 0.0);
  let n_dot_h = max(dot(n, h), 0.0);
  let ndf = distribution_ggx(n_dot_h, roughness);
  let g = geometry_schlick(n_dot_v, roughness) * geometry_schlick(n_dot_l, roughness);
  let f = fresnel_schlick(max(dot(h, v), 0.0), f0);
  let spec = (ndf * g * f) / max(4.0 * n_dot_v * n_dot_l, 0.001);
  let kd = (vec3<f32>(1.0) - f) * (1.0 - metallic);
  let sh = calc_shadow(in.world, n_dot_l);
  let direct = (kd * albedo / PI + spec) * (u.sunColor.rgb * u.sunColor.w) * n_dot_l * sh;

  let f_ibl = fresnel_rough(n_dot_v, f0, roughness);
  let kd_ibl = (vec3<f32>(1.0) - f_ibl) * (1.0 - metallic);
  // Warm interior GI bounce + IBL specular reflections + contact AO
  let up_factor = n.y * 0.5 + 0.5;
  let warm_bounce = vec3<f32>(0.18, 0.14, 0.11) * u.iblParams.x;
  let cool_fill = vec3<f32>(0.11, 0.14, 0.18) * u.iblParams.x;
  let gi_irradiance = mix(warm_bounce, cool_fill, up_factor);
  let contact_ao = mix(0.35, 1.0, smoothstep(0.0, 0.45, in.world.y)) * (0.68 + 0.32 * abs(n.y));
  let ambient = (gi_irradiance * albedo * kd_ibl + sample_env(r, roughness) * f_ibl * 0.75) * contact_ao;

  let god_rays = calc_god_rays(in.world) * 0.25;
  let hdr = (ambient + direct + god_rays) * u.iblParams.z;
  return vec4<f32>(hdr, 1.0);
}
`;

const postShaderCode = /* wgsl */`
struct PostUniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  sunColor: vec4<f32>,
  iblParams: vec4<f32>, // z = exposure, w = tonemap_mode
  extra: vec4<f32>,     // y = bloom_strength, z = contrast, w = saturation
  matColor: vec4<f32>,
  matParams: vec4<f32>,
  invViewProj: mat4x4<f32>,
};

@group(0) @binding(0) var hdrTex: texture_2d<f32>;
@group(0) @binding(1) var historyTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var hdrSampler: sampler;
@group(0) @binding(4) var<uniform> u: PostUniforms;

struct FsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) vid: u32) -> FsOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var out: FsOut;
  out.pos = vec4<f32>(p[vid], 0.0, 1.0);
  out.uv = p[vid] * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  return out;
}

fn aces(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}
fn agx(x: vec3<f32>) -> vec3<f32> {
  let m = mat3x3<f32>(0.842,0.0423,0.0424, 0.0784,0.878,0.0784, 0.0792,0.0792,0.879);
  var v = m * x;
  v = clamp((log2(max(v, vec3<f32>(1e-4))) + 12.47393) / 16.5, vec3<f32>(0.0), vec3<f32>(1.0));
  v = v * v * (3.0 - 2.0 * v);
  let mi = mat3x3<f32>(1.196,-0.0529,-0.0529, -0.098,-1.151,-0.098, -0.099,-0.099,1.151);
  return clamp(mi * v, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn luma_val(c: vec3<f32>) -> f32 {
  let tm = c / (vec3<f32>(1.0) + c);
  return dot(tm, vec3<f32>(0.299, 0.587, 0.114));
}

fn hdri_sky(uv: vec2<f32>) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0, 1.0, 1.0);
  let wp = u.invViewProj * ndc;
  let dir = normalize(wp.xyz / wp.w - u.cameraPos.xyz);
  let sun_dir = normalize(u.sunDir.xyz);
  let up = clamp(dir.y, -1.0, 1.0);
  let horizon = vec3<f32>(0.76, 0.85, 0.94);
  let zenith = vec3<f32>(0.18, 0.42, 0.82) * max(u.iblParams.y, 0.3);
  let ground = vec3<f32>(0.26, 0.30, 0.22);
  var sky = mix(horizon, zenith, pow(max(up, 0.0), 0.55));
  if (up < 0.0) {
    sky = mix(horizon * 0.75, ground, clamp(-up * 4.0, 0.0, 1.0));
  }
  // Soft procedural clouds
  let c_uv = dir.xz / max(abs(dir.y) + 0.18, 0.18);
  let cloud = sin(c_uv.x * 1.7 + sin(c_uv.y * 1.3)) * cos(c_uv.y * 1.9 + cos(c_uv.x * 1.1));
  sky = mix(sky, vec3<f32>(1.0, 0.98, 0.95), smoothstep(0.25, 0.85, cloud) * smoothstep(0.0, 0.25, up) * 0.45);
  // Sun disc & atmospheric glow
  let sun_dot = max(dot(dir, sun_dir), 0.0);
  sky += u.sunColor.rgb * pow(sun_dot, 12.0) * 0.45;
  sky += u.sunColor.rgb * pow(sun_dot, 256.0) * u.sunColor.w * 1.5;
  return sky * u.iblParams.x * u.iblParams.z;
}

@fragment
fn fs_post(in: FsOut) -> @location(0) vec4<f32> {
  let ts = vec2<f32>(1.0 / 1920.0, 1.0 / 1080.0);
  let c = textureSample(hdrTex, hdrSampler, in.uv).rgb;

  // Directional FXAA on HDR buffer
  let cN = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(0.0, -ts.y)).rgb;
  let cS = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(0.0, ts.y)).rgb;
  let cE = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(ts.x, 0.0)).rgb;
  let cW = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(-ts.x, 0.0)).rgb;
  let cNW = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(-ts.x, -ts.y)).rgb;
  let cNE = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(ts.x, -ts.y)).rgb;
  let cSW = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(-ts.x, ts.y)).rgb;
  let cSE = textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(ts.x, ts.y)).rgb;

  let lM = luma_val(c);
  let lNW = luma_val(cNW); let lNE = luma_val(cNE);
  let lSW = luma_val(cSW); let lSE = luma_val(cSE);
  let lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  let lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));

  var aa = c;
  if (lMax - lMin > max(0.015, lMax * 0.04)) {
    var dir = vec2<f32>(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
    let dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0);
    let rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, vec2<f32>(-8.0), vec2<f32>(8.0)) * ts;

    let rgbA = 0.5 * (
      textureSample(hdrTex, hdrSampler, in.uv + dir * (1.0 / 3.0 - 0.5)).rgb +
      textureSample(hdrTex, hdrSampler, in.uv + dir * (2.0 / 3.0 - 0.5)).rgb
    );
    let rgbB = rgbA * 0.5 + 0.25 * (
      textureSample(hdrTex, hdrSampler, in.uv + dir * -0.5).rgb +
      textureSample(hdrTex, hdrSampler, in.uv + dir * 0.5).rgb
    );
    let lB = luma_val(rgbB);
    aa = select(rgbB, rgbA, lB < lMin || lB > lMax);
  }

  // 8-tap Bloom around HDR highlights (> 0.85)
  var bloom = vec3<f32>(0.0);
  let offsets = array<vec2<f32>, 8>(
    vec2<f32>(1.5, 0.0), vec2<f32>(-1.5, 0.0), vec2<f32>(0.0, 1.5), vec2<f32>(0.0, -1.5),
    vec2<f32>(3.0, 3.0), vec2<f32>(-3.0, 3.0), vec2<f32>(3.0, -3.0), vec2<f32>(-3.0, -3.0)
  );
  for (var i = 0; i < 8; i++) {
    let s = textureSample(hdrTex, hdrSampler, in.uv + offsets[i] * ts * 2.0).rgb;
    let lum = dot(s, vec3<f32>(0.2126, 0.7152, 0.0722));
    bloom += s * max(0.0, lum - 0.85);
  }
  bloom /= 8.0;

  // Screen-Space Ambient Occlusion (SSAO) from depthTex
  let px = vec2<i32>(clamp(in.uv * vec2<f32>(1920.0, 1080.0), vec2<f32>(0.0), vec2<f32>(1919.0, 1079.0)));
  let d0 = textureLoad(depthTex, px, 0);
  var ao = 1.0;
  var scene_col = aa;
  if (d0 >= 0.9999) {
    scene_col = hdri_sky(in.uv);
  } else {
    var occ = 0.0;
    let ao_offsets = array<vec2<i32>, 8>(
      vec2<i32>(3, 0), vec2<i32>(-3, 0), vec2<i32>(0, 3), vec2<i32>(0, -3),
      vec2<i32>(6, 6), vec2<i32>(-6, 6), vec2<i32>(6, -6), vec2<i32>(-6, -6)
    );
    for (var i = 0; i < 8; i++) {
      let sp = clamp(px + ao_offsets[i], vec2<i32>(0), vec2<i32>(1919, 1079));
      let ds = textureLoad(depthTex, sp, 0);
      let diff = d0 - ds;
      if (diff > 0.0002 && diff < 0.015) {
        occ += 1.0;
      }
    }
    ao = 1.0 - (occ / 8.0) * 0.55;
  }

  let vig_uv = in.uv * 2.0 - 1.0;
  let vignette = clamp(1.0 - dot(vig_uv, vig_uv) * 0.14, 0.72, 1.0);

  // Depth of Field (DoF)
  let coc = select(0.0, clamp(abs(d0 - 0.96) * 14.0, 0.0, 1.0) * 0.55, d0 < 0.9999);
  let dof_r = ts * (1.5 + coc * 3.0);
  let dof_acc = (
    textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(dof_r.x, dof_r.y)).rgb +
    textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(-dof_r.x, dof_r.y)).rgb +
    textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(dof_r.x, -dof_r.y)).rgb +
    textureSample(hdrTex, hdrSampler, in.uv + vec2<f32>(-dof_r.x, -dof_r.y)).rgb
  ) * 0.25;
  let final_col = mix(scene_col, dof_acc, coc);

  let hdr = (final_col * ao + bloom * u.extra.y) * vignette;
  let mode = u32(u.iblParams.w + 0.5);
  var mapped = aces(hdr);
  if (mode == 1u) { mapped = agx(hdr); }
  else if (mode == 2u) { mapped = hdr / (hdr + vec3<f32>(1.0)); }

  mapped = clamp((mapped - 0.5) * u.extra.z + 0.5, vec3<f32>(0.0), vec3<f32>(1.0));
  let luma = dot(mapped, vec3<f32>(0.2126, 0.7152, 0.0722));
  mapped = mix(vec3<f32>(luma), mapped, u.extra.w);
  return vec4<f32>(pow(mapped, vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

function makeSolidTexture( r, g, b, a ) {
	const t = backend.createTexture( 1, 1, 'rgba8unorm', 0x04 | 0x02 );
	device.writeTexture( t, new Uint8Array( [ r, g, b, a ] ) );
	return t.createView();
}

const whiteView = makeSolidTexture( 255, 255, 255, 255 );
const flatNormalView = makeSolidTexture( 128, 128, 255, 255 );
const defaultMrView = makeSolidTexture( 255, 255, 255, 255 );
const texSampler = device.createSampler( 'linear', 'repeat' );
const hdrSampler = device.createSampler( 'linear', 'clamp-to-edge' );

const gpuTexViews = model.textures.map( ( img ) => {
	if ( ! img ) return whiteView;
	const t = backend.createTexture( img.width, img.height, 'rgba8unorm', 0x04 | 0x02 );
	device.writeTexture( t, img.data );
	return t.createView();
} );

const shader = device.createShaderModule( shaderCode );
const pipe = device.createTexturedPipeline( shader, 'vs_main', 'fs_main', 'rgba16float' );
const shadowPipe = device.createTexturedShadowPipeline( shader, 'vs_shadow' );

const postShader = device.createShaderModule( postShaderCode );
const postPipe = device.createTaaPipeline( postShader, 'vs_fullscreen', 'fs_post', 'rgba8unorm' );

const uniforms = new Float32Array( 76 );
const uniformBuffer = backend.createBuffer( uniforms.byteLength, 0x40 | 0x08 );
const shadowTex = backend.createTexture( 2048, 2048, 'depth32float', 0x10 | 0x04 );
const shadowView = shadowTex.createView();
const shadowSampler = device.createComparisonSampler();
const shadowBG = device.createUniformBindGroup( shadowPipe, uniformBuffer );

const gpuBatches = model.batches.map( ( b ) => {
	const vBuf = backend.createBuffer( b.vertices.byteLength, 0x20 | 0x08 );
	const iBuf = backend.createBuffer( b.indices.byteLength, 0x10 | 0x08 );
	const uBuf = backend.createBuffer( uniforms.byteLength, 0x40 | 0x08 );
	device.writeBuffer( vBuf, 0, Buffer.from( b.vertices.buffer ) );
	device.writeBuffer( iBuf, 0, Buffer.from( b.indices.buffer ) );
	const baseView = b.texIdx >= 0 ? gpuTexViews[ b.texIdx ] : whiteView;
	const bg = device.createTexturedBindGroup( pipe, uBuf, baseView, texSampler, flatNormalView, defaultMrView, shadowView, shadowSampler );
	return { vBuf, iBuf, uBuf, count: b.indices.length, bg, col: b.col, rough: b.rough, metal: b.metal, castShadow: b.castShadow };
} );

const hdrTex = backend.createTexture( WIDTH, HEIGHT, 'rgba16float', 0x10 | 0x04 );
const hdrView = hdrTex.createView();
const atmoTex = backend.createTexture( WIDTH, HEIGHT, 'rgba16float', 0x10 | 0x04 );
const atmoView = atmoTex.createView();
const colorTex = backend.createTexture( WIDTH, HEIGHT, 'rgba8unorm', 0x10 | 0x01 );
const depthTex = backend.createTexture( WIDTH, HEIGHT, 'depth24plus', 0x10 | 0x04 );
const colorView = colorTex.createView();
const depthView = depthTex.createView();
const readback = backend.createBuffer( WIDTH * HEIGHT * 4, 0x08 | 0x01 );

// Wire UE5-realism Step 1 & Step 7 modules into photoreal-viewer
const postPipeline = new WGPUPostPipeline( backend ).init( WIDTH, HEIGHT, 'rgba8unorm' );
const atmosphere = new WGPUAtmosphere( backend ).init( 'rgba16float' );
const physicalCamera = new WGPUPhysicalCamera( { fStop: 4.0, focalLength: 35.0, sensorHeight: 24.0, dofEnabled: false } );
const ppVolumes = new PostProcessVolumeManager();
ppVolumes.addVolume( new PostProcessVolume( {
	unbound: true,
	priority: 0,
	settings: { bloomStrength: 0.15, vignette: 0.18, saturation: 1.08, contrast: 1.04 }
} ) );
ppVolumes.addVolume( new PostProcessVolume( {
	unbound: false,
	priority: 10,
	blendRadius: Math.max( model.radius * 0.5, 2.0 ),
	boxMin: [ model.center[ 0 ] - model.radius * 0.6, model.center[ 1 ] - model.radius * 0.6, model.center[ 2 ] - model.radius * 0.6 ],
	boxMax: [ model.center[ 0 ] + model.radius * 0.6, model.center[ 1 ] + model.radius * 0.6, model.center[ 2 ] + model.radius * 0.6 ],
	settings: { bloomStrength: 0.22, vignette: 0.22, highlightContrastScale: 0.72, shadowContrastScale: 0.85 }
} ) );

let frameCounter = 0;
const _tonemapNames = [ 'aces', 'agx', 'reinhard', 'neutral' ];

function renderFrame( params ) {
	const r = Math.max( model.radius, 1.0 );
	const dist = ( ( params.distance ?? 22.0 ) / 22.0 ) * r * 0.65;
	const yaw = params.yaw ?? 0.72;
	const pitch = params.pitch ?? 0.45;
	const tx = model.center[ 0 ] + ( params.tx ?? 0.0 ) * ( r * 0.1 );
	const ty = model.center[ 1 ] + ( ( params.ty ?? 1.5 ) - 1.5 ) * ( r * 0.1 );
	const tz = model.center[ 2 ] + ( params.tz ?? 0.0 ) * ( r * 0.1 );
	const cx = tx + dist * Math.cos( pitch ) * Math.sin( yaw );
	const cy = ty + dist * Math.sin( pitch );
	const cz = tz + dist * Math.cos( pitch ) * Math.cos( yaw );

	const view = new Matrix4()
		.lookAt( new Vector3( cx, cy, cz ), new Vector3( tx, ty, tz ), new Vector3( 0, 1, 0 ) )
		.setPosition( cx, cy, cz )
		.invert();
	const near = Math.max( r * 0.005, 0.01 );
	const top = near * Math.tan( 22.5 * Math.PI / 180 );
	const right = top * ( WIDTH / HEIGHT );
	const proj = new Matrix4().makePerspective( - right, right, top, - top, near, Math.max( r * 20.0, 200.0 ) );
	const vp = new Matrix4().multiplyMatrices( proj, view );

	const elev = params.sun_elevation * Math.PI / 180;
	const azim = params.sun_azimuth * Math.PI / 180;
	const sx = Math.cos( elev ) * Math.sin( azim ), sy = Math.sin( elev ), sz = Math.cos( elev ) * Math.cos( azim );
	const lDist = Math.max( model.radius * 2.5, 10.0 );
	const lView = new Matrix4()
		.lookAt( new Vector3( tx + sx * lDist, ty + sy * lDist, tz + sz * lDist ), new Vector3( tx, ty, tz ), new Vector3( 0, 1, 0 ) )
		.setPosition( tx + sx * lDist, ty + sy * lDist, tz + sz * lDist )
		.invert();
	const lSize = Math.max( model.radius * 0.95, 4.0 );
	const lProj = new Matrix4().makeOrthographic( - lSize, lSize, lSize, - lSize, 0.5, lDist * 2.5 );
	const lvp = new Matrix4().multiplyMatrices( lProj, lView );

	const invVp = vp.clone().invert();
	uniforms.set( vp.elements, 0 );
	uniforms.set( lvp.elements, 16 );
	uniforms.set( [ cx, cy, cz, 1 ], 32 );
	uniforms.set( [ sx, sy, sz, 0 ], 36 );
	uniforms.set( [ 1, 0.86, 0.64, params.sun_intensity ], 40 );
	uniforms.set( [ params.ibl_intensity, params.sky_zenith, params.exposure, params.tonemap_mode ], 44 );
	uniforms.set( [ params.god_rays ?? 0.5, 0.28, 1.05, 1.1 ], 48 );
	uniforms.set( invVp.elements, 60 );
	device.writeBuffer( uniformBuffer, 0, Buffer.from( uniforms.buffer ) );
	for ( const b of gpuBatches ) {
		uniforms.set( [ b.col[ 0 ], b.col[ 1 ], b.col[ 2 ], b.rough ], 52 );
		uniforms.set( [ b.metal, 0, 0, 0 ], 56 );
		device.writeBuffer( b.uBuf, 0, Buffer.from( uniforms.buffer ) );
	}

	const enc = backend.createCommandEncoder();
	let firstShadow = true;
	for ( let i = 0; i < gpuBatches.length; i ++ ) {
		const b = gpuBatches[ i ];
		if ( ! b.castShadow ) continue;
		enc.renderShadow( shadowView, shadowPipe, shadowBG, b.vBuf, b.iBuf, b.count, firstShadow );
		firstShadow = false;
	}
	for ( let i = 0; i < gpuBatches.length; i ++ ) {
		const b = gpuBatches[ i ];
		enc.renderGeometry( hdrView, depthView, pipe, b.bg, b.vBuf, b.iBuf, b.count, i === 0 );
	}

	const useAtmo = params.atmosphere !== false;
	let postInputView = hdrView;
	if ( useAtmo ) {
		atmosphere.setSunAngles( params.sun_elevation ?? 22.0, params.sun_azimuth ?? - 75.0 );
		atmosphere.sunIntensity = params.sun_intensity ?? 5.5;
		atmosphere.fogDensity = params.fog_density ?? 0.004;
		atmosphere.cloudCoverage = params.cloud_coverage ?? 0.35;
		atmosphere.aerialPerspectiveStrength = params.aerial_perspective ?? 0.35;
		atmosphere.encode( enc, { hdrView, depthView, outView: atmoView, invVP: invVp.elements } );
		postInputView = atmoView;
	}

	const ppSettings = ppVolumes.evaluate( [ cx, cy, cz ], {
		autoExposureEnabled: params.auto_exposure === true,
		localExposureEnabled: params.local_exposure !== false,
		dofEnabled: params.dof_enabled === true,
		exposure: params.exposure ?? 1.05,
		tonemap: _tonemapNames[ params.tonemap_mode ?? 0 ] || 'aces'
	} );
	physicalCamera.fStop = params.f_stop ?? 4.0;
	physicalCamera.focusDistance = dist;
	physicalCamera.dofEnabled = params.dof_enabled === true;

	postPipeline.encode( enc, {
		hdrView: postInputView,
		depthView,
		outView: colorView,
		settings: ppSettings,
		physicalCamera,
		near,
		far: Math.max( r * 20.0, 200.0 ),
		dt: 1 / 60,
		resetExposure: frameCounter === 0
	} );
	frameCounter ++;

	enc.copyTextureToBuffer( colorTex, readback, WIDTH * 4 );
	backend.submit( enc.finish() );
}

const rl = createInterface( { input: process.stdin, crlfDelay: Infinity } );
for await ( const line of rl ) {
	if ( ! line.trim() ) continue;
	renderFrame( JSON.parse( line ) );
	const data = backend.readBuffer( readback );
	process.stdout.write( data );
}
