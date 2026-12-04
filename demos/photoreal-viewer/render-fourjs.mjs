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
// GLB Loader: preserves cabinet panels, garden backdrops, emissive textures,
// and extracts real architectural light fixture positions.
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

	const batches = new Map();
	const interiorLights = [];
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
		const nodeName = node.name || '';

		// Record real architectural light fixtures from the GLB
		if ( /Ceiling_Downlight_Lens/i.test( nodeName ) ) {
			const wp = new Vector3().setFromMatrixPosition( world );
			interiorLights.push( { pos: [ wp.x, wp.y - 0.08, wp.z ], range: 5.5, color: [ 1.0, 0.87, 0.72 ], intensity: 2.2, spotDown: 1.0 } );
		} else if ( /Range_Hood_Underlight_Lens/i.test( nodeName ) ) {
			const wp = new Vector3().setFromMatrixPosition( world );
			interiorLights.push( { pos: [ wp.x, wp.y - 0.05, wp.z ], range: 3.5, color: [ 1.0, 0.90, 0.76 ], intensity: 2.6, spotDown: 1.0 } );
		}

		// Skip only translucent glazing panes so exterior gardens & interior views stay crisp
		if ( node.mesh !== undefined ) {
			const mesh = gltf.meshes[ node.mesh ];
			for ( const prim of mesh.primitives ) {
				const pos = getAccessor( prim.attributes.POSITION );
				const norm = prim.attributes.NORMAL !== undefined ? getAccessor( prim.attributes.NORMAL ) : null;
				const uv = prim.attributes.TEXCOORD_0 !== undefined ? getAccessor( prim.attributes.TEXCOORD_0 ) : null;
				const matIdx = prim.material ?? - 1;
				const mat = matIdx >= 0 ? gltf.materials[ matIdx ] : null;
				const matName = mat?.name || '';
				const isGlass = /glass/i.test( matName ) || mat?.alphaMode === 'BLEND';
				if ( isGlass ) continue;

				const pbr = mat?.pbrMetallicRoughness ?? {};
				const texIdx = pbr.baseColorTexture?.index ?? - 1;
				const emiTexIdx = mat?.emissiveTexture?.index ?? - 1;
				const isBackdrop = /backdrop|garden/i.test( nodeName ) || /garden/i.test( matName );
				const isLampLens = /lens|bulb|emissive/i.test( nodeName ) || /lens|display/i.test( matName );

				const col = isBackdrop ? [ 0.0, 0.0, 0.0, 1.0 ] : ( pbr.baseColorFactor ?? ( texIdx >= 0 ? [ 1.0, 1.0, 1.0, 1.0 ] : [ 0.72, 0.58, 0.44, 1.0 ] ) );
				const rough = pbr.roughnessFactor ?? 0.45;
				const metal = pbr.metallicFactor ?? 0.0;
				let emi = mat?.emissiveFactor ? [ mat.emissiveFactor[ 0 ], mat.emissiveFactor[ 1 ], mat.emissiveFactor[ 2 ] ] : [ 0, 0, 0 ];
				if ( isBackdrop ) emi = [ 1.15, 1.20, 1.10 ];
				else if ( isLampLens ) emi = [ 5.0, 4.0, 2.8 ];

				const batchKey = `${matIdx}:${isBackdrop ? 1 : 0}:${isLampLens ? 1 : 0}`;
				if ( ! batches.has( batchKey ) ) {
					batches.set( batchKey, {
						texIdx,
						emiTexIdx,
						emi,
						col,
						rough,
						metal,
						castShadow: ! isBackdrop,
						vertices: [],
						indices: []
					} );
				}
				const batch = batches.get( batchKey );

				const base = batch.vertices.length / 8;
				const v = new Vector3();
				const n = new Vector3();
				for ( let i = 0; i < pos.length; i += 3 ) {
					v.set( pos[ i ], pos[ i + 1 ], pos[ i + 2 ] ).applyMatrix4( world );
					if ( Number.isFinite( v.x ) && Number.isFinite( v.y ) && Number.isFinite( v.z ) ) {
						if ( ! isBackdrop ) {
							minX = Math.min( minX, v.x ); minY = Math.min( minY, v.y ); minZ = Math.min( minZ, v.z );
							maxX = Math.max( maxX, v.x ); maxY = Math.max( maxY, v.y ); maxZ = Math.max( maxZ, v.z );
						}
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

	// Add 2 daylight window portal lights (Rear Window & Left Window)
	interiorLights.push(
		{ pos: [ 0.55, 2.1, - 3.15 ], range: 9.0, color: [ 0.82, 0.90, 1.0 ], intensity: 5.5, spotDown: 0.0 },
		{ pos: [ - 2.70, 2.2, - 2.03 ], range: 9.0, color: [ 0.85, 0.91, 1.0 ], intensity: 5.0, spotDown: 0.0 }
	);

	const cx = Number.isFinite( minX + maxX ) ? ( minX + maxX ) * 0.5 : 0.0;
	const cy = Number.isFinite( minY + maxY ) ? ( minY + maxY ) * 0.5 : 1.2;
	const cz = Number.isFinite( minZ + maxZ ) ? ( minZ + maxZ ) * 0.5 : 0.0;
	const rad = Math.hypot( maxX - minX, maxY - minY, maxZ - minZ ) * 0.5;
	const batchList = [];
	for ( const b of batches.values() ) {
		batchList.push( {
			texIdx: b.texIdx,
			emiTexIdx: b.emiTexIdx,
			emi: b.emi,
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
		interiorLights: interiorLights.slice( 0, 16 ),
		center: [ cx, cy, cz ],
		radius: Number.isFinite( rad ) && rad > 0.01 ? rad : 5.0,
	};
}

const model = loadGLB( 'walnut-kitchen-stage/source/Walnut_Kitchen_Sketchfab.glb' );
const totalVerts = model.batches.reduce( ( s, b ) => s + b.vertices.length / 8, 0 );
const totalTris = model.batches.reduce( ( s, b ) => s + b.indices.length / 3, 0 );
console.error( 'GLB loaded:', { batches: model.batches.length, textures: model.textures.length, lights: model.interiorLights.length, verts: totalVerts, tris: totalTris, center: model.center, radius: model.radius } );

const shaderCode = /* wgsl */`
struct Uniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  sunColor: vec4<f32>,
  iblParams: vec4<f32>,   // x = ibl_intensity, y = sky_zenith, z = lightCount, w = 0
  extra: vec4<f32>,       // x = god_rays, y = bloom_strength, z = contrast, w = saturation
  matColor: vec4<f32>,    // rgb = baseColorFactor, a = roughness
  matParams: vec4<f32>,   // x = metallic, y = hasEmiTex, z = 0, w = 0
  matEmissive: vec4<f32>, // rgb = emissiveFactor, w = 0
  pointLights: array<vec4<f32>, 32>, // pairs: [pos.xyz, range], [color.rgb, intensity*sign(spotDown? -1 : 1)]
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var baseColorTex: texture_2d<f32>;
@group(0) @binding(2) var texSampler: sampler;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var emissiveTex: texture_2d<f32>;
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
  let warm_room = vec3<f32>(0.55, 0.44, 0.34);
  let ceiling_bounce = vec3<f32>(0.72, 0.66, 0.58);
  let floor_bounce = vec3<f32>(0.28, 0.21, 0.16);
  var env = mix(warm_room, ceiling_bounce, pow(max(up, 0.0), 0.65));
  if (up < 0.0) { env = mix(warm_room * 0.6, floor_bounce, clamp(-up * 2.0, 0.0, 1.0)); }
  let sun_dot = max(dot(d, sun_dir), 0.0);
  let sharp = mix(128.0, 8.0, roughness * roughness);
  env += u.sunColor.rgb * pow(sun_dot, sharp) * u.sunColor.w * 0.25;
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
  let bias = max(0.0014 * (1.0 - n_dot_l), 0.0003);
  let spread = 2.5 / 2048.0;
  var s = 0.0;
  for (var i = 0; i < 16; i++) {
    s += textureSampleCompare(shadowMap, shadowSampler, uv + POISSON[i] * spread, proj.z - bias);
  }
  return s / 16.0;
}

fn eval_pbr(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, roughness: f32, metallic: f32, f0: vec3<f32>, lightCol: vec3<f32>) -> vec3<f32> {
  let h = normalize(v + l);
  let n_dot_v = max(dot(n, v), 0.001);
  let n_dot_l = max(dot(n, l), 0.0);
  if (n_dot_l <= 0.0) { return vec3<f32>(0.0); }
  let n_dot_h = max(dot(n, h), 0.0);
  let ndf = distribution_ggx(n_dot_h, roughness);
  let g = geometry_schlick(n_dot_v, roughness) * geometry_schlick(n_dot_l, roughness);
  let f = fresnel_schlick(max(dot(h, v), 0.0), f0);
  let spec = (ndf * g * f) / max(4.0 * n_dot_v * n_dot_l, 0.001);
  let kd = (vec3<f32>(1.0) - f) * (1.0 - metallic);
  return (kd * albedo / PI + spec) * lightCol * n_dot_l;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let tex_srgb = textureSample(baseColorTex, texSampler, in.uv);
  let tex_lin = pow(max(tex_srgb.rgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  let albedo = tex_lin * u.matColor.rgb;

  // Screen-space derivative tangent bump for wood grain & fabric micro-texture
  let tex_lum = dot(tex_lin, vec3<f32>(0.299, 0.587, 0.114));
  let dpdx_p = dpdx(in.world);
  let dpdy_p = dpdy(in.world);
  let dpdx_l = dpdx(tex_lum);
  let dpdy_l = dpdy(tex_lum);
  let nBase = normalize(in.norm);
  let surfGrad = dpdx_p * dpdx_l + dpdy_p * dpdy_l;
  let grain = hash13(floor(in.world * 220.0)) - 0.5;
  let n = normalize(nBase - surfGrad * 0.45 + vec3<f32>(grain * 0.01, 0.0, grain * 0.01));

  let roughness = clamp(u.matColor.a + (0.5 - tex_lum) * 0.14 + grain * 0.025, 0.04, 1.0);
  let metallic = clamp(u.matParams.x, 0.0, 1.0);
  let v = normalize(u.cameraPos.xyz - in.world);
  let r = reflect(-v, n);
  let n_dot_v = max(dot(n, v), 0.001);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);

  // 1. Directional Sun + 16-tap PCF Shadow
  let l_sun = normalize(u.sunDir.xyz);
  let n_dot_ls = max(dot(n, l_sun), 0.0);
  let sh = calc_shadow(in.world, n_dot_ls);
  var direct = eval_pbr(n, v, l_sun, albedo, roughness, metallic, f0, u.sunColor.rgb * u.sunColor.w) * sh;

  // 2. Interior Architectural Downlights + Range Hood Task Lights + Window Portals
  let lCount = min(16u, u32(u.iblParams.z + 0.5));
  for (var i = 0u; i < lCount; i = i + 1u) {
    let pRange = u.pointLights[i * 2u];
    let cInt = u.pointLights[i * 2u + 1u];
    let toL = pRange.xyz - in.world;
    let dist = length(toL);
    if (dist < pRange.w) {
      let ldir = toL / max(dist, 0.001);
      let atten = pow(clamp(1.0 - dist / pRange.w, 0.0, 1.0), 2.0) / (1.0 + dist * dist * 0.45);
      var spot = 1.0;
      if (cInt.w < 0.0) {
        let cosAngle = dot(-ldir, vec3<f32>(0.0, -1.0, 0.0));
        spot = smoothstep(0.15, 0.85, cosAngle);
      }
      let lCol = cInt.rgb * abs(cInt.w) * atten * spot;
      direct += eval_pbr(n, v, ldir, albedo, roughness, metallic, f0, lCol);
    }
  }

  // 3. Multi-bounce Warm Interior IBL + Ambient
  let f_ibl = fresnel_rough(n_dot_v, f0, roughness);
  let kd_ibl = (vec3<f32>(1.0) - f_ibl) * (1.0 - metallic);
  let up_factor = n.y * 0.5 + 0.5;
  let warm_bounce = vec3<f32>(0.16, 0.12, 0.09) * u.iblParams.x;
  let cool_fill = vec3<f32>(0.12, 0.14, 0.18) * u.iblParams.x;
  let gi_irradiance = mix(warm_bounce, cool_fill, up_factor);
  let ambient = gi_irradiance * albedo * kd_ibl + sample_env(r, roughness) * f_ibl * 0.42;

  // 4. Emissive Materials (Garden Backdrop, Downlight Lenses, Oven Display)
  var emissive = u.matEmissive.rgb;
  if (u.matParams.y > 0.5) {
    let e_srgb = textureSample(emissiveTex, texSampler, in.uv).rgb;
    emissive = emissive * pow(max(e_srgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  }

  // Linear HDR radiance in .rgb, material roughness in .a for roughness-aware SSR
  return vec4<f32>(ambient + direct + emissive, roughness);
}
`;

// Screen-Space Ambient Occlusion (SSAO) + Screen-Space Reflections (SSR) pass
const SSAO_SSR_WGSL = /* wgsl */`
struct Params {
  invVP: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  params: vec4<f32>, // x=aoStrength, y=ssrStrength, z=aoRadius, w=0
};
@group(0) @binding(0) var<uniform> u: Params;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var auxTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> unusedA: array<f32>;
@group(0) @binding(5) var<storage, read> unusedB: array<f32>;
@group(0) @binding(6) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

fn worldFromDepth(uv: vec2<f32>, d: f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0, d, 1.0);
  let wp = u.invVP * ndc;
  return wp.xyz / wp.w;
}

fn hash12(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let hdrSample = textureLoad(hdrTex, px, 0);
  let col = hdrSample.rgb;
  let roughness = clamp(hdrSample.a, 0.04, 1.0);
  let d = textureLoad(depthTex, px, 0);
  if (d >= 0.9999) {
    return vec4<f32>(col, 1.0);
  }

  let wp = worldFromDepth(i.uv, d);
  let dpx = worldFromDepth(clamp(i.uv + vec2<f32>(1.0 / f32(dim.x), 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), textureLoad(depthTex, clamp(px + vec2<i32>(1, 0), vec2<i32>(0), dim - 1), 0));
  let dpy = worldFromDepth(clamp(i.uv + vec2<f32>(0.0, 1.0 / f32(dim.y)), vec2<f32>(0.0), vec2<f32>(1.0)), textureLoad(depthTex, clamp(px + vec2<i32>(0, 1), vec2<i32>(0), dim - 1), 0));
  // Note: uv.y points downward, so cross(dpy - wp, dpx - wp) points toward camera
  let N = normalize(cross(dpy - wp, dpx - wp));

  // 16-tap Contact Screen-Space Ambient Occlusion (SSAO) with bias to prevent flat-plane self-occlusion
  var occ = 0.0;
  let aoRad = u.params.z;
  let jitter = hash12(vec2<f32>(px)) * 6.2831853;
  for (var k = 0; k < 16; k = k + 1) {
    let ang = jitter + f32(k) * 2.39996323;
    let r = (f32(k) + 0.5) / 16.0;
    let offset = vec2<f32>(cos(ang), sin(ang)) * r * vec2<f32>(18.0 / f32(dim.x), 18.0 / f32(dim.y));
    let suv = clamp(i.uv + offset, vec2<f32>(0.0), vec2<f32>(1.0));
    let spx = clamp(vec2<i32>(suv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
    let sd = textureLoad(depthTex, spx, 0);
    if (sd < 0.9999) {
      let swp = worldFromDepth(suv, sd);
      let diff = swp - wp;
      let dist = length(diff);
      if (dist > 0.015 && dist < aoRad) {
        let rangeCheck = smoothstep(aoRad, 0.0, dist);
        let nd = dot(N, diff / dist);
        occ = occ + smoothstep(0.28, 0.78, nd) * rangeCheck;
      }
    }
  }
  let ao = clamp(1.0 - (occ / 16.0) * u.params.x, 0.42, 1.0);

  // Roughness-gated Screen-Space Reflections (only smooth surfaces like counters, sink, floor)
  let glossMask = smoothstep(0.45, 0.08, roughness);
  var ssrCol = vec3<f32>(0.0);
  var ssrW = 0.0;
  if (glossMask > 0.01) {
    let V = normalize(worldFromDepth(i.uv, 0.0) - worldFromDepth(i.uv, 0.5));
    let R = reflect(-V, N);
    for (var s = 1; s <= 16; s = s + 1) {
      let rp = wp + R * (f32(s) * 0.16);
      let clip = u.viewProj * vec4<f32>(rp, 1.0);
      if (clip.w > 0.01) {
        let ndc = clip.xyz / clip.w;
        let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
        if (suv.x > 0.02 && suv.x < 0.98 && suv.y > 0.02 && suv.y < 0.98) {
          let spx = clamp(vec2<i32>(suv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
          let sd = textureLoad(depthTex, spx, 0);
          if (sd < 0.9999 && ndc.z > sd && ndc.z - sd < 0.018) {
            ssrCol = textureSampleLevel(hdrTex, samp, suv, 0.0).rgb;
            let fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
            ssrW = fresnel * glossMask * u.params.y * (1.0 - f32(s) / 17.0);
            break;
          }
        }
      }
    }
  }

  return vec4<f32>(col * ao + ssrCol * ssrW, 1.0);
}
`;

const BLOOM_THRESH_POST_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var aux: texture_2d<f32>;
@group(0) @binding(3) var d: texture_depth_2d;
@group(0) @binding(4) var<storage, read> e: array<f32, 4>;
@group(0) @binding(5) var samp: sampler;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut { var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(src, samp, i.uv, 0.0).rgb;
  let b = max(max(c.r, c.g), c.b);
  let w = max(0.0, b - u.params.x) / (b + 0.001);
  return vec4<f32>(c * w, 1.0);
}
`;

const BLOOM_BLUR_POST_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var aux: texture_2d<f32>;
@group(0) @binding(3) var d: texture_depth_2d;
@group(0) @binding(4) var<storage, read> e: array<f32, 4>;
@group(0) @binding(5) var samp: sampler;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut { var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dir = vec2<f32>(u.params.z, u.params.w);
  var c = textureSampleLevel(src, samp, i.uv, 0.0).rgb * 0.227027;
  c += textureSampleLevel(src, samp, clamp(i.uv + dir * 1.384615, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.316216;
  c += textureSampleLevel(src, samp, clamp(i.uv - dir * 1.384615, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.316216;
  c += textureSampleLevel(src, samp, clamp(i.uv + dir * 3.230769, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.070270;
  c += textureSampleLevel(src, samp, clamp(i.uv - dir * 3.230769, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb * 0.070270;
  return vec4<f32>(c, 1.0);
}
`;

function makeSolidTexture( r, g, b, a ) {
	const t = backend.createTexture( 1, 1, 'rgba8unorm', 0x04 | 0x02 );
	device.writeTexture( t, new Uint8Array( [ r, g, b, a ] ) );
	return t.createView();
}

const whiteView = makeSolidTexture( 255, 255, 255, 255 );
const blackView = makeSolidTexture( 0, 0, 0, 255 );
const flatNormalView = makeSolidTexture( 128, 128, 255, 255 );
const texSampler = device.createSampler( 'linear', 'repeat' );
const linearClamp = device.createSampler( 'linear', 'clamp-to-edge' );

const gpuTexViews = model.textures.map( ( img ) => {
	if ( ! img ) return whiteView;
	const t = backend.createTexture( img.width, img.height, 'rgba8unorm', 0x04 | 0x02 );
	device.writeTexture( t, img.data );
	return t.createView();
} );

const shader = device.createShaderModule( shaderCode );
const pipe = device.createTexturedPipeline( shader, 'vs_main', 'fs_main', 'rgba16float' );
const shadowPipe = device.createTexturedShadowPipeline( shader, 'vs_shadow' );

const uniforms = new Float32Array( 192 );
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
	const emiView = b.emiTexIdx >= 0 ? gpuTexViews[ b.emiTexIdx ] : blackView;
	const bg = device.createTexturedBindGroup( pipe, uBuf, baseView, texSampler, flatNormalView, emiView, shadowView, shadowSampler );
	return {
		vBuf, iBuf, uBuf, count: b.indices.length, bg,
		col: b.col, rough: b.rough, metal: b.metal, emi: b.emi, hasEmiTex: b.emiTexIdx >= 0 ? 1.0 : 0.0, castShadow: b.castShadow
	};
} );

const hdrTex = backend.createTexture( WIDTH, HEIGHT, 'rgba16float', 0x10 | 0x04 );
const hdrView = hdrTex.createView();
const ssaoTex = backend.createTexture( WIDTH, HEIGHT, 'rgba16float', 0x10 | 0x04 );
const ssaoView = ssaoTex.createView();
const atmoTex = backend.createTexture( WIDTH, HEIGHT, 'rgba16float', 0x10 | 0x04 );
const atmoView = atmoTex.createView();
const bloomW = Math.max( 1, WIDTH >> 1 ), bloomH = Math.max( 1, HEIGHT >> 1 );
const bloomATex = backend.createTexture( bloomW, bloomH, 'rgba16float', 0x10 | 0x04 );
const bloomAView = bloomATex.createView();
const bloomBTex = backend.createTexture( bloomW, bloomH, 'rgba16float', 0x10 | 0x04 );
const bloomBView = bloomBTex.createView();

const colorTex = backend.createTexture( WIDTH, HEIGHT, 'rgba8unorm', 0x10 | 0x01 );
const depthTex = backend.createTexture( WIDTH, HEIGHT, 'depth24plus', 0x10 | 0x04 );
const colorView = colorTex.createView();
const depthView = depthTex.createView();
const readback = backend.createBuffer( WIDTH * HEIGHT * 4, 0x08 | 0x01 );

// SSAO + SSR pass
const ssaoPipe = backend.createDeferredFXPipeline( backend.createShaderModule( SSAO_SSR_WGSL ), 'vs', 'fs', 'rgba16float' );
const ssaoParamsBuf = backend.createBuffer( 36 * 4, 0x40 | 0x08 );
const ssaoDummyBuf = backend.createBuffer( 16, 0x80 | 0x08 );
const ssaoDummyTex = backend.createTexture( 1, 1, 'rgba16float', 0x04 );
const ssaoBG = backend.createDeferredFXBindGroup( ssaoPipe, ssaoParamsBuf, hdrView, ssaoDummyTex.createView(), depthView, ssaoDummyBuf, ssaoDummyBuf, linearClamp );
const ssaoParamsData = new Float32Array( 36 );

// Wire UE5-realism Step 1 & Step 7 modules into photoreal-viewer
const postPipeline = new WGPUPostPipeline( backend ).init( WIDTH, HEIGHT, 'rgba8unorm' );
const atmosphere = new WGPUAtmosphere( backend ).init( 'rgba16float' );
const physicalCamera = new WGPUPhysicalCamera( { fStop: 4.0, focalLength: 35.0, sensorHeight: 24.0, dofEnabled: false } );
const ppVolumes = new PostProcessVolumeManager();
ppVolumes.addVolume( new PostProcessVolume( {
	unbound: true,
	priority: 0,
	settings: { bloomStrength: 0.08, vignette: 0.18, saturation: 1.10, contrast: 1.08, highlightContrastScale: 0.88, shadowContrastScale: 0.95 }
} ) );
ppVolumes.addVolume( new PostProcessVolume( {
	unbound: false,
	priority: 10,
	blendRadius: Math.max( model.radius * 0.5, 2.0 ),
	boxMin: [ model.center[ 0 ] - model.radius * 0.7, model.center[ 1 ] - model.radius * 0.7, model.center[ 2 ] - model.radius * 0.7 ],
	boxMax: [ model.center[ 0 ] + model.radius * 0.7, model.center[ 1 ] + model.radius * 0.7, model.center[ 2 ] + model.radius * 0.7 ],
	settings: { bloomStrength: 0.10, vignette: 0.20, saturation: 1.12, contrast: 1.10, highlightContrastScale: 0.88, shadowContrastScale: 0.92 }
} ) );

const bloomThreshPipe = backend.createPostProcessPipeline( backend.createShaderModule( BLOOM_THRESH_POST_WGSL ), 'vs', 'fs', 'rgba16float' );
const bloomBlurPipe = backend.createPostProcessPipeline( backend.createShaderModule( BLOOM_BLUR_POST_WGSL ), 'vs', 'fs', 'rgba16float' );
const bloomThreshBuf = backend.createBuffer( 32, 0x40 | 0x08 );
const bloomBlurHBuf = backend.createBuffer( 32, 0x40 | 0x08 );
const bloomBlurVBuf = backend.createBuffer( 32, 0x40 | 0x08 );
device.writeBuffer( bloomThreshBuf, 0, Buffer.from( new Float32Array( [ 1.6, 0, 0, 0, 0, 0, 0, 0 ] ).buffer ) );
device.writeBuffer( bloomBlurHBuf, 0, Buffer.from( new Float32Array( [ 0, 0, 1.5 / bloomW, 0, 0, 0, 0, 0 ] ).buffer ) );
device.writeBuffer( bloomBlurVBuf, 0, Buffer.from( new Float32Array( [ 0, 0, 0, 1.5 / bloomH, 0, 0, 0, 0 ] ).buffer ) );
const bloomThreshBG = backend.createPostProcessBindGroup( bloomThreshPipe, bloomThreshBuf, ssaoView, ssaoDummyTex.createView(), depthView, postPipeline.exposureBuf, linearClamp );
const bloomBlurHBG = backend.createPostProcessBindGroup( bloomBlurPipe, bloomBlurHBuf, bloomAView, ssaoDummyTex.createView(), depthView, postPipeline.exposureBuf, linearClamp );
const bloomBlurVBG = backend.createPostProcessBindGroup( bloomBlurPipe, bloomBlurVBuf, bloomBView, ssaoDummyTex.createView(), depthView, postPipeline.exposureBuf, linearClamp );

let frameCounter = 0;
const _tonemapNames = [ 'aces', 'agx', 'reinhard', 'neutral' ];

function renderFrame( params ) {
	const r = Math.max( model.radius, 1.0 );
	const dist = ( ( params.distance ?? 12.0 ) / 22.0 ) * r * 0.65;
	const yaw = params.yaw ?? 0.62;
	const pitch = params.pitch ?? 0.28;
	const tx = model.center[ 0 ] + ( params.tx ?? 0.0 ) * ( r * 0.1 );
	const ty = model.center[ 1 ] + ( ( params.ty ?? 1.2 ) - 1.5 ) * ( r * 0.1 );
	const tz = model.center[ 2 ] + ( params.tz ?? 0.0 ) * ( r * 0.1 );
	const cx = tx + dist * Math.cos( pitch ) * Math.sin( yaw );
	const cy = ty + dist * Math.sin( pitch );
	const cz = tz + dist * Math.cos( pitch ) * Math.cos( yaw );

	const view = new Matrix4()
		.lookAt( new Vector3( cx, cy, cz ), new Vector3( tx, ty, tz ), new Vector3( 0, 1, 0 ) )
		.setPosition( cx, cy, cz )
		.invert();
	const near = Math.max( r * 0.005, 0.01 );
	const top = near * Math.tan( 24.0 * Math.PI / 180 );
	const right = top * ( WIDTH / HEIGHT );
	const proj = new Matrix4().makePerspective( - right, right, top, - top, near, Math.max( r * 20.0, 200.0 ) );
	const vp = new Matrix4().multiplyMatrices( proj, view );

	const elev = ( params.sun_elevation ?? 28.0 ) * Math.PI / 180;
	const azim = ( params.sun_azimuth ?? - 132.0 ) * Math.PI / 180;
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
	uniforms.set( [ 1.0, 0.90, 0.74, params.sun_intensity ?? 5.5 ], 40 );
	uniforms.set( [ params.ibl_intensity ?? 0.95, params.sky_zenith ?? 1.0, model.interiorLights.length, 0 ], 44 );
	uniforms.set( [ params.god_rays ?? 0.5, 0.25, 1.04, 1.08 ], 48 );

	// Upload interior downlights + range hood task lights + window portals
	for ( let li = 0; li < model.interiorLights.length; li ++ ) {
		const L = model.interiorLights[ li ];
		const off = 64 + li * 8;
		uniforms[ off ] = L.pos[ 0 ];
		uniforms[ off + 1 ] = L.pos[ 1 ];
		uniforms[ off + 2 ] = L.pos[ 2 ];
		uniforms[ off + 3 ] = L.range;
		uniforms[ off + 4 ] = L.color[ 0 ];
		uniforms[ off + 5 ] = L.color[ 1 ];
		uniforms[ off + 6 ] = L.color[ 2 ];
		uniforms[ off + 7 ] = L.spotDown > 0.5 ? - L.intensity : L.intensity;
	}

	device.writeBuffer( uniformBuffer, 0, Buffer.from( uniforms.buffer ) );
	for ( const b of gpuBatches ) {
		uniforms.set( [ b.col[ 0 ], b.col[ 1 ], b.col[ 2 ], b.rough ], 52 );
		uniforms.set( [ b.metal, b.hasEmiTex, 0, 0 ], 56 );
		uniforms.set( [ b.emi[ 0 ], b.emi[ 1 ], b.emi[ 2 ], 0 ], 60 );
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

	// Screen-Space Ambient Occlusion (SSAO) + Screen-Space Reflections (SSR)
	ssaoParamsData.set( invVp.elements, 0 );
	ssaoParamsData.set( vp.elements, 16 );
	ssaoParamsData[ 32 ] = 0.75; // aoStrength
	ssaoParamsData[ 33 ] = 0.42; // ssrStrength (roughness-gated)
	ssaoParamsData[ 34 ] = 0.35; // aoRadius (meters)
	device.writeBuffer( ssaoParamsBuf, 0, Buffer.from( ssaoParamsData.buffer ) );
	enc.renderFullscreen( ssaoView, ssaoPipe, ssaoBG );

	// Physical Bloom (threshold -> H blur -> V blur)
	enc.renderFullscreen( bloomAView, bloomThreshPipe, bloomThreshBG );
	enc.renderFullscreen( bloomBView, bloomBlurPipe, bloomBlurHBG );
	enc.renderFullscreen( bloomAView, bloomBlurPipe, bloomBlurVBG );

	// SkyAtmosphere on background sky pixels (aerialPerspective=0 inside room so window garden stays crisp)
	const useAtmo = params.atmosphere !== false;
	let postInputView = ssaoView;
	if ( useAtmo ) {
		atmosphere.setSunAngles( params.sun_elevation ?? 28.0, params.sun_azimuth ?? - 132.0 );
		atmosphere.sunIntensity = params.sun_intensity ?? 6.5;
		atmosphere.fogDensity = params.fog_density ?? 0.0;
		atmosphere.cloudCoverage = params.cloud_coverage ?? 0.35;
		atmosphere.aerialPerspectiveStrength = params.aerial_perspective ?? 0.0;
		atmosphere.encode( enc, { hdrView: ssaoView, depthView, outView: atmoView, invVP: invVp.elements } );
		postInputView = atmoView;
	}

	const ppSettings = ppVolumes.evaluate( [ cx, cy, cz ], {
		autoExposureEnabled: params.auto_exposure === true,
		localExposureEnabled: params.local_exposure === true,
		dofEnabled: params.dof_enabled === true,
		exposure: params.exposure ?? 1.05,
		tonemap: _tonemapNames[ params.tonemap_mode ?? 1 ] || 'agx'
	} );
	physicalCamera.fStop = params.f_stop ?? 4.0;
	physicalCamera.focusDistance = dist;
	physicalCamera.dofEnabled = params.dof_enabled === true;

	postPipeline.encode( enc, {
		hdrView: postInputView,
		depthView,
		outView: colorView,
		bloomView: bloomAView,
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
