/**
 * FourJS House — native wgpu hybrid demo server.
 *
 * Renders house.glb with the FourJS Rust+wgpu backend (native/fourjs_wgpu.node)
 * in Node, serves PNG frames to a browser client over HTTP, and receives
 * orbit camera / quality / lighting controls from the browser.
 *
 * Run from repo root:
 *   node demos/fourjs-house/tools/native-server.mjs [--port 8085]
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, createReadStream, writeFileSync, unlinkSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, extname, normalize, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { spawnSync, spawn } from 'node:child_process';

import WGPUBackend from '../../../src/renderers/wgpu/WGPUBackend.js';

const here = dirname(fileURLToPath(import.meta.url));
const demoDir = resolve(here, '..');
const repoRoot = resolve(demoDir, '..', '..');
const glbPath = resolve(demoDir, 'assets', 'house.glb');
const argPort = process.argv.find((v, i) => i > 0 && process.argv[i - 1] === '--port');
const PORT = Number(argPort || process.env.PORT || 8085);

if (!existsSync(glbPath)) {
	console.error('Missing assets/house.glb. Run: blender --background --python demos/fourjs-house/tools/build_house.py');
	process.exit(1);
}

// ---------------------------------------------------------------------------
// PNG encode
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type, data) {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}
function encodePNG(width, height, rgba) {
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
	return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 1 })), pngChunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------------------
// GLB parsing
// ---------------------------------------------------------------------------
function parseGLB(buffer) {
	const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
	if (b.readUInt32LE(0) !== 0x46546C67) throw new Error('Not a GLB');
	const jsonLen = b.readUInt32LE(12);
	const json = JSON.parse(b.slice(20, 20 + jsonLen).toString('utf8'));
	let bin = Buffer.alloc(0);
	let off = 20 + jsonLen;
	while (off + 8 <= b.length) {
		const chunkLen = b.readUInt32LE(off); const chunkType = b.readUInt32LE(off + 4);
		const chunkData = b.slice(off + 8, off + 8 + chunkLen);
		if (chunkType === 0x004E4942) bin = chunkData;
		off += 8 + chunkLen;
	}
	return { json, bin };
}
function readAccessor(json, bin, idx) {
	const acc = json.accessors[idx]; const bv = json.bufferViews[acc.bufferView];
	const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
	const compCount = { SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16 }[acc.type];
	const compBytes = { 5120:1,5121:1,5122:2,5123:2,5125:4,5126:4 }[acc.componentType];
	const stride = bv.byteStride || compCount * compBytes;
	const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
	const out = new Float32Array(acc.count * compCount);
	for (let i = 0; i < acc.count; i++) {
		const base = byteOffset + i * stride;
		for (let c = 0; c < compCount; c++) {
			const o = base + c * compBytes;
			switch (acc.componentType) {
				case 5120: out[i*compCount+c]=dv.getInt8(o); break;
				case 5121: out[i*compCount+c]=dv.getUint8(o); break;
				case 5122: out[i*compCount+c]=dv.getInt16(o,true); break;
				case 5123: out[i*compCount+c]=dv.getUint16(o,true); break;
				case 5125: out[i*compCount+c]=dv.getUint32(o,true); break;
				case 5126: out[i*compCount+c]=dv.getFloat32(o,true); break;
			}
		}
	}
	return { data: out, count: acc.count, compCount };
}
function readIndices(json, bin, idx) {
	const a = readAccessor(json, bin, idx);
	const out = new Uint32Array(a.count);
	for (let i = 0; i < a.count; i++) out[i] = a.data[i] >>> 0;
	return out;
}

// ---------------------------------------------------------------------------
// Texture decode via Python PIL
// ---------------------------------------------------------------------------
function decodeImageToRGBA(imageBytes, mimeType, tag) {
	const ext = mimeType === 'image/png' ? '.png' : '.jpg';
	const tmpIn = resolve(demoDir, `assets/.tmp-${tag}${ext}`);
	const tmpOut = resolve(demoDir, `assets/.tmp-${tag}.rgba`);
	const tmpMeta = resolve(demoDir, `assets/.tmp-${tag}.meta`);
	writeFileSync(tmpIn, imageBytes);
	const code = `from PIL import Image\nimport sys,json\nimg=Image.open(sys.argv[1]).convert('RGBA')\nw,h=img.size\nopen(sys.argv[2],'wb').write(img.tobytes())\nopen(sys.argv[3],'w').write(json.dumps({'w':w,'h':h}))`;
	const r = spawnSync('python', ['-c', code, tmpIn, tmpOut, tmpMeta], { encoding: 'utf8' });
	if (r.status !== 0) throw new Error('PIL decode failed: ' + (r.stderr || r.stdout).slice(0, 200));
	const meta = JSON.parse(readFileSync(tmpMeta, 'utf8'));
	const rgba = readFileSync(tmpOut);
	try { unlinkSync(tmpIn); } catch {} try { unlinkSync(tmpOut); } catch {} try { unlinkSync(tmpMeta); } catch {}
	return { width: meta.w, height: meta.h, rgba };
}

function loadGLBImages(json, bin) {
	const images = [];
	for (let i = 0; i < (json.images || []).length; i++) {
		const img = json.images[i];
		let bytes;
		if (img.bufferView !== undefined) {
			const bv = json.bufferViews[img.bufferView];
			bytes = bin.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
		} else if (img.uri && img.uri.startsWith('data:')) {
			bytes = Buffer.from(img.uri.split(',')[1], 'base64');
		} else {
			bytes = readFileSync(resolve(demoDir, 'assets', img.uri));
		}
		images.push(decodeImageToRGBA(bytes, img.mimeType || 'image/jpeg', 'img' + i));
	}
	return images;
}

// ---------------------------------------------------------------------------
// Math
// ---------------------------------------------------------------------------
function mat4FromTRS(t, r, s) {
	const [x,y,z,w]=r; const x2=x+x,y2=y+y,z2=z+z;
	const xx=x*x2,xy=x*y2,xz=x*z2,yy=y*y2,yz=y*z2,zz=z*z2,wx=w*x2,wy=w*y2,wz=w*z2;
	const sx=s[0],sy=s[1],sz=s[2];
	return [(1-(yy+zz))*sx,(xy+wz)*sx,(xz-wy)*sx,0,(xy-wz)*sy,(1-(xx+zz))*sy,(yz+wx)*sy,0,(xz+wy)*sz,(yz-wx)*sz,(1-(xx+yy))*sz,0,t[0],t[1],t[2],1];
}
function mat4Multiply(a,b) { const o=new Array(16); for(let c=0;c<4;c++) for(let r=0;r<4;r++) o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3]; return o; }
function mat4FromNode(node) {
	if (node.matrix) return Array.from(node.matrix);
	return mat4FromTRS(node.translation||[0,0,0], node.rotation||[0,0,0,1], node.scale||[1,1,1]);
}
function buildNodeWorldMatrices(json) {
	const nodes = json.nodes || [];
	const world = new Array(nodes.length).fill(null);
	const parents = new Array(nodes.length).fill(-1);
	for (let i=0;i<nodes.length;i++) for (const c of (nodes[i].children||[])) parents[c]=i;
	const visit = (i, p) => { const local = mat4FromNode(nodes[i]); world[i]=p?mat4Multiply(p,local):local; for(const c of (nodes[i].children||[])) visit(c,world[i]); };
	for (let i=0;i<nodes.length;i++) if (parents[i]===-1) visit(i,null);
	for (let i=0;i<nodes.length;i++) if(!world[i]) world[i]=mat4FromNode(nodes[i]);
	return world;
}
function mat4Perspective(fovy, aspect, near, far) {
	const f=1/Math.tan(fovy/2), nf=1/(near-far); const o=new Array(16).fill(0);
	o[0]=f/aspect; o[5]=f; o[10]=(far+near)*nf; o[11]=-1; o[14]=(2*far*near)*nf; return o;
}
function mat4LookAt(eye, center, up) {
	let zx=eye[0]-center[0],zy=eye[1]-center[1],zz=eye[2]-center[2];
	let len=1/Math.hypot(zx,zy,zz); zx*=len; zy*=len; zz*=len;
	let xx=up[1]*zz-up[2]*zy, xy=up[2]*zx-up[0]*zz, xz=up[0]*zy-up[1]*zx;
	len=Math.hypot(xx,xy,xz); if(!len){xx=0;xy=0;xz=0;} else {len=1/len; xx*=len; xy*=len; xz*=len;}
	let yx=zy*xz-zz*xy, yy=zz*xx-zx*xz, yz=zx*xy-zy*xx;
	const o=new Array(16).fill(0);
	o[0]=xx; o[1]=yx; o[2]=zx; o[4]=xy; o[5]=yy; o[6]=zy; o[8]=xz; o[9]=yz; o[10]=zz;
	o[12]=-(xx*eye[0]+xy*eye[1]+xz*eye[2]); o[13]=-(yx*eye[0]+yy*eye[1]+yz*eye[2]); o[14]=-(zx*eye[0]+zy*eye[1]+zz*eye[2]); o[15]=1;
	return o;
}
function mat4MultiplyOut(a,b) { const o=new Float32Array(16); for(let c=0;c<4;c++) for(let r=0;r<4;r++) o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3]; return o; }
function mat3NormalFromMat4(m) {
	const a00=m[0],a01=m[1],a02=m[2],a10=m[4],a11=m[5],a12=m[6],a20=m[8],a21=m[9],a22=m[10];
	const b01=a22*a11-a12*a21, b11=-a22*a10+a12*a20, b21=a21*a10-a11*a20;
	let det=a00*b01+a01*b11+a02*b21; if(!det) return [1,0,0,0, 0,1,0,0, 0,0,1,0];
	det=1/det;
	return [b01*det,(-a22*a01+a02*a21)*det,(a12*a01-a02*a11)*det,0, b11*det,(a22*a00-a02*a20)*det,(-a12*a00+a02*a10)*det,0, b21*det,(-a21*a00+a01*a20)*det,(a11*a00-a01*a10)*det,0];
}


// ---------------------------------------------------------------------------
// WGSL shader - textured PBR-ish for GLB
// ---------------------------------------------------------------------------
const SHADER = `
struct Uniforms {
  viewProj: mat4x4<f32>,
  model: mat4x4<f32>,
  normalMat0: vec4<f32>,
  normalMat1: vec4<f32>,
  normalMat2: vec4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  sunColor: vec4<f32>,
  ambient: vec4<f32>,
  light0Pos: vec4<f32>, light0Color: vec4<f32>,
  light1Pos: vec4<f32>, light1Color: vec4<f32>,
  light2Pos: vec4<f32>, light2Color: vec4<f32>,
  matParams: vec4<f32>, // baseR,baseG,baseB,metallic
  matParams2: vec4<f32>, // roughness, emissiveR, emissiveG, emissiveB
  shadowVP: mat4x4<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var baseColorTex: texture_2d<f32>;
@group(0) @binding(2) var texSamp: sampler;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var mrTex: texture_2d<f32>;
@group(0) @binding(5) var shadowTex: texture_depth_2d;
@group(0) @binding(6) var shadowSamp: sampler_comparison;

struct VSIn { @location(0) pos: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) uv: vec2<f32> };
struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) world: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

@vertex fn vs_main(v: VSIn) -> VSOut {
  var out: VSOut;
  let wp = u.model * vec4<f32>(v.pos, 1.0);
  out.world = wp.xyz;
  out.clip = u.viewProj * wp;
  let nmat = mat3x3<f32>(u.normalMat0.xyz, u.normalMat1.xyz, u.normalMat2.xyz);
  out.normal = normalize(nmat * v.normal);
  out.uv = v.uv;
  return out;
}
@vertex fn vs_shadow(v: VSIn) -> @builtin(position) vec4<f32> {
  let wp = u.model * vec4<f32>(v.pos, 1.0);
  return u.shadowVP * wp;
}

fn aces(x: vec3<f32>) -> vec3<f32> {
  let a=2.51; let b=0.03; let c=2.43; let d=0.59; let e=0.14;
  return clamp((x*(a*x+b))/(x*(c*x+d)+e), vec3<f32>(0.0), vec3<f32>(1.0));
}
fn distributionGGX(N: vec3<f32>, H: vec3<f32>, roughness: f32) -> f32 {
  let a = roughness*roughness; let a2=a*a; let NdotH=max(dot(N,H),0.0); let NdotH2=NdotH*NdotH;
  let denom = (NdotH2*(a2-1.0)+1.0); return a2/(3.14159265*denom*denom + 0.0001);
}
fn geometrySchlickGGX(NdotV: f32, roughness: f32) -> f32 {
  let r=(roughness+1.0); let k=(r*r)/8.0; return NdotV/(NdotV*(1.0-k)+k);
}
fn geometrySmith(N: vec3<f32>, V: vec3<f32>, L: vec3<f32>, roughness: f32) -> f32 {
  return geometrySchlickGGX(max(dot(N,V),0.0),roughness)*geometrySchlickGGX(max(dot(N,L),0.0),roughness);
}
fn fresnelSchlick(cosTheta: f32, F0: vec3<f32>) -> vec3<f32> { return F0 + (1.0-F0)*pow(clamp(1.0-cosTheta,0.0,1.0),5.0); }

fn sunShadow(world: vec3<f32>) -> f32 {
  let sp = u.shadowVP * vec4<f32>(world, 1.0);
  let q = sp.xyz / sp.w;
  let uv = vec2<f32>(q.x*0.5+0.5, 0.5-q.y*0.5);
  let inside = f32(q.z>=0.0 && q.z<=1.0 && uv.x>=0.0 && uv.x<=1.0 && uv.y>=0.0 && uv.y<=1.0);
  let texel = 1.0/2048.0;
  var sum = 0.0;
  for (var y=-1; y<=1; y=y+1) { for (var x=-1; x<=1; x=x+1) {
    sum += textureSampleCompare(shadowTex, shadowSamp, clamp(uv+vec2<f32>(f32(x),f32(y))*texel, vec2<f32>(0.001), vec2<f32>(0.999)), q.z-0.0015);
  }}
  return mix(1.0, sum/9.0, inside);
}

fn pointLight(N: vec3<f32>, V: vec3<f32>, world: vec3<f32>, lpos: vec4<f32>, lcol: vec4<f32>, albedo: vec3<f32>, metallic: f32, roughness: f32) -> vec3<f32> {
  let Lvec = lpos.xyz - world; let dist = length(Lvec); let L = Lvec / max(dist, 0.001);
  let att = 1.0 / (1.0 + 0.35*dist*dist);
  let radiance = lcol.rgb * lcol.a * att;
  let H = normalize(V+L);
  let F0 = mix(vec3<f32>(0.04), albedo, metallic);
  let NDF = distributionGGX(N,H,max(roughness,0.04));
  let G = geometrySmith(N,V,L,max(roughness,0.04));
  let F = fresnelSchlick(max(dot(H,V),0.0), F0);
  let spec = (NDF*G*F) / (4.0*max(dot(N,V),0.001)*max(dot(N,L),0.001)+0.0001);
  let kD = (vec3<f32>(1.0)-F)*(1.0-metallic);
  return (kD*albedo/3.14159265 + spec) * radiance * max(dot(N,L),0.0);
}

@fragment fn fs_main(in: VSOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
  var N = normalize(in.normal);
  if (!front) { N = -N; }
  let bc = textureSample(baseColorTex, texSamp, in.uv);
  let mr = textureSample(mrTex, texSamp, in.uv);
  let albedo = bc.rgb * u.matParams.rgb;
  let metallic = clamp(u.matParams.a * mr.b, 0.0, 1.0);
  let roughness = clamp(u.matParams2.x * mr.g, 0.04, 1.0);
  let V = normalize(u.cameraPos.xyz - in.world);
  let Ls = normalize(u.sunDir.xyz);
  let F0 = mix(vec3<f32>(0.04), albedo, metallic);
  let Hs = normalize(V+Ls);
  let NDF = distributionGGX(N,Hs,roughness);
  let G = geometrySmith(N,V,Ls,roughness);
  let F = fresnelSchlick(max(dot(Hs,V),0.0), F0);
  let spec = (NDF*G*F) / (4.0*max(dot(N,V),0.001)*max(dot(N,Ls),0.001)+0.0001);
  let kD = (vec3<f32>(1.0)-F)*(1.0-metallic);
  let shadow = sunShadow(in.world);
  let sun = (kD*albedo/3.14159265 + spec) * u.sunColor.rgb * u.sunColor.a * max(dot(N,Ls),0.0) * shadow;
  let hemi = u.ambient.rgb * (0.55 + 0.45*N.y*0.5+0.225);
  var color = albedo * hemi + sun;
  color += pointLight(N,V,in.world,u.light0Pos,u.light0Color,albedo,metallic,roughness);
  color += pointLight(N,V,in.world,u.light1Pos,u.light1Color,albedo,metallic,roughness);
  color += pointLight(N,V,in.world,u.light2Pos,u.light2Color,albedo,metallic,roughness);
  color += albedo * u.matParams2.yzw;
  color = aces(color * 1.0);
  return vec4<f32>(pow(color, vec3<f32>(1.0/2.2)), bc.a);
}
`;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------
async function buildRenderer() {
	const backend = new WGPUBackend({ powerPreference: 'high-performance' });
	await backend.init();
	const device = backend.wgpuDevice;
	const adapter = backend.adapterInfo;

	console.log(`FourJS native wgpu: ${adapter.name} (${adapter.backend})`);

	const glbBuf = readFileSync(glbPath);
	const { json, bin } = parseGLB(glbBuf);
	console.log(`GLB: ${json.meshes?.length || 0} meshes, ${json.materials?.length || 0} materials, ${json.images?.length || 0} images`);
	console.log('Decoding textures...');
	const images = loadGLBImages(json, bin);
	console.log(`Decoded ${images.length} textures.`);

	// GPU textures from images
	const gpuTextures = images.map((img) => {
		const tex = backend.createTexture(img.width, img.height, 'rgba8unorm', 0x04 | 0x02 | 0x01); // TEXTURE_BINDING|COPY_DST|COPY_SRC maybe; use 0x04|0x02 = TEXTURE_BINDING|COPY_DST
		return { tex, view: tex.createView(), width: img.width, height: img.height, rgba: img.rgba };
	});
	// Recreate with correct usage: TEXTURE_BINDING=4, COPY_DST=2
	for (let i = 0; i < images.length; i++) {
		const img = images[i];
		const tex = backend.createTexture(img.width, img.height, 'rgba8unorm', 0x04 | 0x02);
		device.writeTexture(tex, img.rgba);
		gpuTextures[i] = { tex, view: tex.createView(), width: img.width, height: img.height };
	}
	// dummy 1x1 white
	const dummyTex = backend.createTexture(1, 1, 'rgba8unorm', 0x04 | 0x02);
	device.writeTexture(dummyTex, Buffer.from([255,255,255,255]));
	const dummyView = dummyTex.createView();
	const dummyNorm = backend.createTexture(1, 1, 'rgba8unorm', 0x04 | 0x02);
	device.writeTexture(dummyNorm, Buffer.from([128,128,255,255]));
	const dummyNormView = dummyNorm.createView();
	const dummyMR = backend.createTexture(1, 1, 'rgba8unorm', 0x04 | 0x02);
	device.writeTexture(dummyMR, Buffer.from([255,255,0,255])); // G=roughness, B=metallic
	const dummyMRView = dummyMR.createView();

	const texSampler = device.createSampler('linear', 'repeat');

	function texViewFor(texIndex, fallback) {
		if (texIndex === undefined || texIndex === null) return fallback;
		const t = json.textures?.[texIndex];
		if (!t) return fallback;
		const img = gpuTextures[t.source];
		return img ? img.view : fallback;
	}

	// Build primitives
	const nodeWorlds = buildNodeWorldMatrices(json);
	const primitives = [];
	const nodes = json.nodes || [];
	for (let ni = 0; ni < nodes.length; ni++) {
		const node = nodes[ni];
		if (node.mesh === undefined) continue;
		const mesh = json.meshes[node.mesh];
		const world = nodeWorlds[ni];
		for (const prim of mesh.primitives) {
			const posAcc = readAccessor(json, bin, prim.attributes.POSITION);
			const normAcc = prim.attributes.NORMAL !== undefined ? readAccessor(json, bin, prim.attributes.NORMAL) : null;
			const uvAcc = prim.attributes.TEXCOORD_0 !== undefined ? readAccessor(json, bin, prim.attributes.TEXCOORD_0) : null;
			const idx = prim.indices !== undefined ? readIndices(json, bin, prim.indices) : null;
			const vertCount = posAcc.count;
			// interleaved pos3, norm3, uv2
			const vdata = new Float32Array(vertCount * 8);
			for (let v = 0; v < vertCount; v++) {
				vdata[v*8+0] = posAcc.data[v*3+0]; vdata[v*8+1] = posAcc.data[v*3+1]; vdata[v*8+2] = posAcc.data[v*3+2];
				if (normAcc) { vdata[v*8+3]=normAcc.data[v*3+0]; vdata[v*8+4]=normAcc.data[v*3+1]; vdata[v*8+5]=normAcc.data[v*3+2]; }
				else { vdata[v*8+4]=1; }
				if (uvAcc) { vdata[v*8+6]=uvAcc.data[v*2+0]; vdata[v*8+7]=uvAcc.data[v*2+1]; }
			}
			let idata;
			if (idx) idata = idx;
			else { idata = new Uint32Array(vertCount); for (let i=0;i<vertCount;i++) idata[i]=i; }

			const vb = backend.createBuffer(vdata.byteLength, 0x20 | 0x08); // VERTEX|COPY_DST
			device.writeBuffer(vb, 0, Buffer.from(vdata.buffer));
			const ib = backend.createBuffer(idata.byteLength, 0x10 | 0x08); // INDEX|COPY_DST
			device.writeBuffer(ib, 0, Buffer.from(idata.buffer));

			const mat = json.materials?.[prim.material] || {};
			const pbr = mat.pbrMetallicRoughness || {};
			const bc = pbr.baseColorFactor || [1,1,1,1];
			const mrTexIdx = pbr.metallicRoughnessTexture?.index;
			const bcTexIdx = pbr.baseColorTexture?.index;
			const nTexIdx = mat.normalTexture?.index;
			const emissive = mat.emissiveFactor || [0,0,0];
			primitives.push({
				vb, ib, indexCount: idata.length, world,
				baseColor: bc, metallic: pbr.metallicFactor ?? 1, roughness: pbr.roughnessFactor ?? 1,
				emissive,
				bcView: texViewFor(bcTexIdx, dummyView),
				nView: texViewFor(nTexIdx, dummyNormView),
				mrView: texViewFor(mrTexIdx, dummyMRView),
				name: mesh.name || ''
			});
		}
	}
	console.log(`Built ${primitives.length} draw primitives.`);

	const shader = device.createShaderModule(SHADER);
	const pipe = device.createTexturedPipeline(shader, 'vs_main', 'fs_main', 'rgba8unorm');
	const shadowPipe = device.createTexturedShadowPipeline(shader, 'vs_shadow');
	const shadowTex = backend.createTexture(2048, 2048, 'depth32float', 0x10 | 0x04);
	const shadowView = shadowTex.createView();
	const shadowSampler = device.createComparisonSampler();

	// Per-primitive uniform buffers and bind groups
	for (const p of primitives) {
		p.uniform = new Float32Array(112);
		p.ubuf = backend.createBuffer(512, 0x40 | 0x08);
		p.bindGroup = device.createTexturedBindGroup(pipe, p.ubuf, p.bcView, texSampler, p.nView, p.mrView, shadowView, shadowSampler);
		p.shadowBG = device.createUniformBindGroup(shadowPipe, p.ubuf);
	}
	// Cached arrays for batch rendering
	const drawBGs = primitives.map(p => p.bindGroup);
	const drawShadowBGs = primitives.map(p => p.shadowBG);
	const drawVBs = primitives.map(p => p.vb);
	const drawIBs = primitives.map(p => p.ib);
	const drawCounts = primitives.map(p => p.indexCount);

	// Render target (resizable by recreating)
	let width = 960, height = 540;
	let colorTex = backend.createTexture(width, height, 'rgba8unorm', 0x10 | 0x01);
	let depthTex = backend.createTexture(width, height, 'depth24plus', 0x10);
	let colorView = colorTex.createView();
	let depthView = depthTex.createView();
	let readback = backend.createBuffer(width * 4 * height, 0x08 | 0x01);

	function ensureSize(w, h) {
		w = Math.max(320, Math.min(1600, w|0)); h = Math.max(240, Math.min(1200, h|0));
		if (w === width && h === height) return;
		width = w; height = h;
		colorTex = backend.createTexture(width, height, 'rgba8unorm', 0x10 | 0x01);
		depthTex = backend.createTexture(width, height, 'depth24plus', 0x10);
		colorView = colorTex.createView(); depthView = depthTex.createView();
		readback = backend.createBuffer(width * 4 * height, 0x08 | 0x01);
	}

	function renderFrame(state) {
		const w = state.width || 960, h = state.height || 540;
		ensureSize(w, h);
		const camPos = state.camPos || [7, 4, 8];
		const camTarget = state.camTarget || [0, 1.2, 0];
		const fov = (state.fov || 55) * Math.PI / 180;
		const time = state.time ?? 14;

		const proj = mat4Perspective(fov, width/height, 0.1, 200);
		const view = mat4LookAt(camPos, camTarget, [0,1,0]);
		const vp = mat4MultiplyOut(proj, view);

		// sun
		const t = ((time % 24) + 24) % 24;
		const sunAngle = (t - 6) / 12 * Math.PI;
		const sunY = Math.sin(sunAngle);
		const sunX = Math.cos(sunAngle) * 0.6;
		const sunZ = 0.4;
		const sunLen = Math.hypot(sunX, sunY, sunZ) || 1;
		const sDir = [sunX/sunLen, Math.max(sunY/sunLen, 0.05), sunZ/sunLen];
		const day = Math.max(0, Math.min(1, sunY * 1.5 + 0.2));
		const sunIntensity = 2.5 * day;
		const sunCol = [1.0, 0.95*day+0.6*(1-day), 0.85*day+0.5*(1-day), sunIntensity];
		const amb = [0.45 + 0.25*day, 0.5 + 0.2*day, 0.65 + 0.1*day, 0.35 + 0.25*day];

		// shadow VP
		const lightEye = [camTarget[0]+sDir[0]*30, camTarget[1]+sDir[1]*30, camTarget[2]+sDir[2]*30];
		const lightView = mat4LookAt(lightEye, camTarget, [0,1,0]);
		const lightProj = (() => { // ortho
			const o=new Array(16).fill(0); o[0]=1/12; o[5]=1/12; o[10]=1/(1-80); o[14]=1/(1-80); o[15]=1; return o;
		})();
		const shadowVP = mat4MultiplyOut(lightProj, lightView);

		const moveLights = !!state.moveLights;
		const lt = state.animTime || 0;
		const lights = [
			{ pos: [0.9 + (moveLights?Math.sin(lt)*0.5:0), 1.65, 2.35 + (moveLights?Math.cos(lt)*0.3:0)], col: [1.0,0.72,0.40, 1.6*(1-day*0.7)] },
			{ pos: [1.6 + (moveLights?Math.cos(lt*0.8)*0.4:0), 2.3, 1.9], col: [1.0,0.84,0.58, 1.4*(1-day*0.7)] },
			{ pos: [-3.7, 0.85, 1.9 + (moveLights?Math.sin(lt*0.7)*0.4:0)], col: [1.0,0.74,0.45, 1.2*(1-day*0.7)] },
		];

		for (const p of primitives) {
			const u = p.uniform;
			u.fill(0);
			u.set(vp, 0);
			// model mat4 at 16
			for (let i=0;i<16;i++) u[16+i] = p.world[i];
			// normal mat 3 vec4 at 32,36,40
			const nm = mat3NormalFromMat4(p.world);
			u.set(nm, 32); // 12 floats = 3 vec4
			u.set([camPos[0],camPos[1],camPos[2],1], 44);
			u.set([sDir[0],sDir[1],sDir[2],0], 48);
			u.set(sunCol, 52);
			u.set(amb, 56);
			u.set([lights[0].pos[0],lights[0].pos[1],lights[0].pos[2],0], 60);
			u.set(lights[0].col, 64);
			u.set([lights[1].pos[0],lights[1].pos[1],lights[1].pos[2],0], 68);
			u.set(lights[1].col, 72);
			u.set([lights[2].pos[0],lights[2].pos[1],lights[2].pos[2],0], 76);
			u.set(lights[2].col, 80);
			u.set([p.baseColor[0],p.baseColor[1],p.baseColor[2],p.metallic], 84);
			u.set([p.roughness, p.emissive[0]*(1-day*0.8), p.emissive[1]*(1-day*0.8), p.emissive[2]*(1-day*0.8)], 88);
			u.set(shadowVP, 92); // 16 floats starting at 92 = indices 92-107
			device.writeBuffer(p.ubuf, 0, Buffer.from(u.buffer, u.byteOffset, u.byteLength));
		}

		// Shadow pass (single render pass, batched draws)
		const encS = backend.createCommandEncoder();
		encS.renderShadowBatch(shadowView, shadowPipe, drawShadowBGs, drawVBs, drawIBs, drawCounts, true);
		backend.submit(encS.finish());

		// Main pass (single render pass, batched draws)
		const enc = backend.createCommandEncoder();
		enc.renderGeometryBatch(colorView, depthView, pipe, drawBGs, drawVBs, drawIBs, drawCounts, true);
		enc.copyTextureToBuffer(colorTex, readback, width * 4);
		backend.submit(enc.finish());

		const pixels = backend.readBuffer(readback);
		return { width, height, pixels };
	}

	return { renderFrame, adapter, primitives, width: () => width, height: () => height };
}


// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------
const MIME = {
	'.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8',
	'.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg',
	'.jpeg':'image/jpeg', '.glb':'model/gltf-binary', '.svg':'image/svg+xml',
};
function safePath(urlPath) {
	const clean = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^(\.\.(\/|\\|$))+/, '');
	const abs = resolve(repoRoot, '.' + clean);
	return abs.startsWith(repoRoot + sep) || abs === repoRoot ? abs : null;
}
async function readBody(req) {
	const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks).toString('utf8');
}

async function main() {
	const renderer = await buildRenderer();
	console.log(`Renderer ready. Primitives: ${renderer.primitives.length}`);

	// Shared render state (updated by /control)
	const renderState = {
		camPos: [8, 5, 9], camTarget: [0, 1.2, 0], fov: 55,
		time: 14, moveLights: false, animTime: 0, width: 960, height: 540,
	};
	let dirty = true;
	let lastFramePng = null;
	let lastRenderMs = 0;
	let frameSeq = 0;

	function renderNow() {
		const t0 = performance.now();
		const frame = renderer.renderFrame(renderState);
		lastFramePng = encodePNG(frame.width, frame.height, frame.pixels);
		lastRenderMs = performance.now() - t0;
		frameSeq++;
		dirty = false;
		return lastFramePng;
	}

	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
			if (req.method === 'POST' && url.pathname === '/control') {
				const body = JSON.parse(await readBody(req));
				Object.assign(renderState, body);
				dirty = true;
				res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
				res.end(JSON.stringify({ ok: true, seq: frameSeq, ms: lastRenderMs }));
				return;
			}
			if (req.method === 'POST' && url.pathname === '/render') {
				const body = JSON.parse(await readBody(req));
				Object.assign(renderState, body);
				renderNow();
				res.writeHead(200, { 'Content-Type': 'image/png', 'X-Render-Ms': lastRenderMs.toFixed(2), 'X-Seq': String(frameSeq), 'Cache-Control': 'no-store' });
				res.end(lastFramePng);
				return;
			}
			if (req.method === 'GET' && url.pathname === '/stream') {
				res.writeHead(200, {
					'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
					'Cache-Control': 'no-store', 'Connection': 'close', 'Pragma': 'no-cache',
				});
				let closed = false;
				req.on('close', () => { closed = true; });
				const loop = async () => {
					while (!closed) {
						if (dirty || !lastFramePng) renderNow();
						if (closed) break;
						const png = lastFramePng;
						res.write(`--frame\r\nContent-Type: image/png\r\nContent-Length: ${png.length}\r\nX-Render-Ms: ${lastRenderMs.toFixed(2)}\r\nX-Seq: ${frameSeq}\r\n\r\n`);
						res.write(png);
						res.write('\r\n');
						// yield to event loop; render next frame if dirty, otherwise wait a bit
						await new Promise(r => setTimeout(r, dirty ? 0 : 33));
					}
				};
				loop().catch(() => { try { res.end(); } catch {} });
				return;
			}
			if (req.method === 'GET' && url.pathname === '/info') {
				res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
				res.end(JSON.stringify({ adapter: renderer.adapter, primitives: renderer.primitives.length, backend: 'FourJS native Rust+wgpu' }));
				return;
			}
			if (req.method === 'GET' && url.pathname === '/status') {
				res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
				res.end(JSON.stringify({ seq: frameSeq, ms: lastRenderMs, w: renderState.width, h: renderState.height }));
				return;
			}
			// static
			let p = url.pathname;
			if (p === '/' || p === '/demos/fourjs-house/' || p === '/demos/fourjs-house/native') p = '/demos/fourjs-house/native.html';
			let file = safePath(p);
			if (!file) { res.writeHead(403); res.end('Forbidden'); return; }
			let st; try { st = await stat(file); } catch { st = null; }
			if (st && st.isDirectory()) file = join(file, 'index.html');
			try { st = await stat(file); } catch { res.writeHead(404); res.end('Not found'); return; }
			res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size });
			createReadStream(file).pipe(res);
		} catch (e) {
			console.error(e);
			if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(String(e.stack || e)); }
		}
	});

	server.listen(PORT, () => {
		console.log(`\nFourJS House (native wgpu hybrid) at http://localhost:${PORT}/demos/fourjs-house/native.html`);
		console.log(`Backend: native Rust+wgpu via native/fourjs_wgpu.node`);
	});
}

main().catch((e) => { console.error(e); process.exit(1); });
