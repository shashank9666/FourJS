import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const outputDir = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'fourjs-render-tests-'));
fs.mkdirSync(outputDir, { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
	let c = n;
	for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	crcTable[n] = c >>> 0;
}

function crc32(buffer) {
	let c = 0xffffffff;
	for (const value of buffer) c = crcTable[(c ^ value) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const name = Buffer.from(type);
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	name.copy(out, 4);
	data.copy(out, 8);
	out.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
	return out;
}

function makePng(width, height, pixels) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 6;
	const scanlines = Buffer.alloc(height * (width * 4 + 1));
	for (let y = 0; y < height; y++) {
		const dst = y * (width * 4 + 1) + 1;
		Buffer.from(pixels.slice(y * width * 4, (y + 1) * width * 4)).copy(scanlines, dst);
	}
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk('IHDR', header),
		pngChunk('IDAT', (awaitImportZlib()).deflateSync(scanlines)),
		pngChunk('IEND', Buffer.alloc(0))
	]);
}

// Keep the fixture generator dependency-free apart from Node's built-in zlib.
import { deflateSync } from 'node:zlib';
function awaitImportZlib() { return { deflateSync }; }

class SceneBuilder {
	constructor(name) {
		this.name = name;
		this.chunks = [];
		this.byteLength = 0;
		this.bufferViews = [];
		this.accessors = [];
		this.images = [];
		this.textures = [];
		this.materials = [];
		this.meshes = [];
		this.nodes = [];
		this.roots = [];
	}

	append(data, target) {
		const padding = (4 - (this.byteLength & 3)) & 3;
		if (padding) {
			this.chunks.push(Buffer.alloc(padding));
			this.byteLength += padding;
		}
		const offset = this.byteLength;
		this.chunks.push(data);
		this.byteLength += data.length;
		const view = { buffer: 0, byteOffset: offset, byteLength: data.length };
		if (target) view.target = target;
		this.bufferViews.push(view);
		return this.bufferViews.length - 1;
	}

	accessor(bufferView, componentType, count, type, min, max) {
		const value = { bufferView, componentType, count, type };
		if (min) value.min = min;
		if (max) value.max = max;
		this.accessors.push(value);
		return this.accessors.length - 1;
	}

	addImage(pixels, width, height) {
		const view = this.append(makePng(width, height, pixels));
		this.images.push({ bufferView: view, mimeType: 'image/png' });
		this.textures.push({ source: this.images.length - 1 });
		return this.textures.length - 1;
	}

	addMaterial(name, options = {}) {
		const pbr = {
			baseColorFactor: options.color || [0.7, 0.7, 0.7, 1],
			metallicFactor: options.metallic ?? 0,
			roughnessFactor: options.roughness ?? 0.6
		};
		if (options.baseColorTexture !== undefined) pbr.baseColorTexture = { index: options.baseColorTexture };
		if (options.metallicRoughnessTexture !== undefined) pbr.metallicRoughnessTexture = { index: options.metallicRoughnessTexture };
		const material = { name, pbrMetallicRoughness: pbr, emissiveFactor: options.emissive || [0, 0, 0] };
		if (options.alphaMode) material.alphaMode = options.alphaMode;
		if (options.alphaCutoff !== undefined) material.alphaCutoff = options.alphaCutoff;
		this.materials.push(material);
		return this.materials.length - 1;
	}

	addMesh(name, positions, normals, uvs, indices, materialIndex, transform = {}) {
		const posBuffer = this.append(Buffer.from(new Float32Array(positions).buffer), 34962);
		const normalBuffer = this.append(Buffer.from(new Float32Array(normals).buffer), 34962);
		const uvBuffer = this.append(Buffer.from(new Float32Array(uvs).buffer), 34962);
		const indexBuffer = this.append(Buffer.from(new Uint16Array(indices).buffer), 34963);
		const xs = [], ys = [], zs = [];
		for (let i = 0; i < positions.length; i += 3) {
			xs.push(positions[i]); ys.push(positions[i + 1]); zs.push(positions[i + 2]);
		}
		const posAccessor = this.accessor(posBuffer, 5126, positions.length / 3, 'VEC3',
			[Math.min(...xs), Math.min(...ys), Math.min(...zs)], [Math.max(...xs), Math.max(...ys), Math.max(...zs)]);
		const normalAccessor = this.accessor(normalBuffer, 5126, normals.length / 3, 'VEC3');
		const uvAccessor = this.accessor(uvBuffer, 5126, uvs.length / 2, 'VEC2');
		const indexAccessor = this.accessor(indexBuffer, 5123, indices.length, 'SCALAR');
		this.meshes.push({ name, primitives: [{ attributes: { POSITION: posAccessor, NORMAL: normalAccessor, TEXCOORD_0: uvAccessor }, indices: indexAccessor, material: materialIndex }] });
		const node = { name, mesh: this.meshes.length - 1 };
		if (transform.translation) node.translation = transform.translation;
		if (transform.scale) node.scale = transform.scale;
		this.nodes.push(node);
		this.roots.push(this.nodes.length - 1);
	}

	box(name, size, translation, materialIndex) {
		const [x, y, z] = size.map((v) => v / 2);
		const faces = [
			{ n: [0, 0, 1], v: [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]] },
			{ n: [0, 0, -1], v: [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]] },
			{ n: [0, 1, 0], v: [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]] },
			{ n: [0, -1, 0], v: [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]] },
			{ n: [1, 0, 0], v: [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]] },
			{ n: [-1, 0, 0], v: [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]] }
		];
		const positions = [], normals = [], uvs = [], indices = [];
		for (const face of faces) {
			const first = positions.length / 3;
			for (const point of face.v) { positions.push(...point); normals.push(...face.n); }
			uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
			indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
		}
		this.addMesh(name, positions, normals, uvs, indices, materialIndex, { translation });
	}

	sphere(name, radius, translation, materialIndex, slices = 32, stacks = 16) {
		const positions = [], normals = [], uvs = [], indices = [];
		for (let y = 0; y <= stacks; y++) {
			const v = y / stacks, theta = v * Math.PI;
			for (let x = 0; x <= slices; x++) {
				const u = x / slices, phi = u * Math.PI * 2;
				const nx = Math.sin(theta) * Math.cos(phi), ny = Math.cos(theta), nz = Math.sin(theta) * Math.sin(phi);
				positions.push(nx * radius, ny * radius, nz * radius);
				normals.push(nx, ny, nz);
				uvs.push(u, v);
			}
		}
		for (let y = 0; y < stacks; y++) for (let x = 0; x < slices; x++) {
			const a = y * (slices + 1) + x, b = a + slices + 1;
			indices.push(a, a + 1, b, a + 1, b + 1, b);
		}
		this.addMesh(name, positions, normals, uvs, indices, materialIndex, { translation });
	}

	write() {
		const binary = Buffer.concat(this.chunks);
		const json = {
			asset: { version: '2.0', generator: 'FourJS native render test scenes' },
			buffers: [{ byteLength: binary.length }], bufferViews: this.bufferViews, accessors: this.accessors,
			images: this.images, textures: this.textures, materials: this.materials,
			meshes: this.meshes, nodes: this.nodes, scenes: [{ nodes: this.roots }], scene: 0
		};
		const jsonData = Buffer.from(JSON.stringify(json));
		const jsonPadding = (4 - (jsonData.length & 3)) & 3;
		const binPadding = (4 - (binary.length & 3)) & 3;
		const jsonChunk = Buffer.concat([jsonData, Buffer.alloc(jsonPadding, 0x20)]);
		const binChunk = Buffer.concat([binary, Buffer.alloc(binPadding)]);
		const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
		const glb = Buffer.alloc(totalLength);
		glb.writeUInt32LE(0x46546c67, 0);
		glb.writeUInt32LE(2, 4);
		glb.writeUInt32LE(totalLength, 8);
		glb.writeUInt32LE(jsonChunk.length, 12);
		glb.writeUInt32LE(0x4e4f534a, 16);
		jsonChunk.copy(glb, 20);
		const binOffset = 20 + jsonChunk.length;
		glb.writeUInt32LE(binChunk.length, binOffset);
		glb.writeUInt32LE(0x004e4942, binOffset + 4);
		binChunk.copy(glb, binOffset + 8);
		fs.writeFileSync(path.join(outputDir, `${this.name}.glb`), glb);
	}
}

function addGround(scene, material) {
	scene.box('Ground', [18, 0.2, 18], [0, -0.1, 0], material);
}

function geometryScene() {
	const s = new SceneBuilder('01-geometry-background');
	const ground = s.addMaterial('Neutral ground', { color: [0.45, 0.45, 0.45, 1], roughness: 0.8 });
	const red = s.addMaterial('Red object', { color: [0.8, 0.08, 0.05, 1] });
	const green = s.addMaterial('Green object', { color: [0.05, 0.7, 0.1, 1] });
	const blue = s.addMaterial('Blue object', { color: [0.05, 0.15, 0.8, 1] });
	addGround(s, ground);
	s.box('Left cube', [1.5, 1.5, 1.5], [-2, 0.85, 0], red);
	s.box('Center cube', [1.5, 1.5, 1.5], [0, 0.85, 0], green);
	s.box('Right cube', [1.5, 1.5, 1.5], [2, 0.85, 0], blue);
	s.write();
}

function pbrScene() {
	const s = new SceneBuilder('02-pbr-roughness-metalness');
	const ground = s.addMaterial('Neutral ground', { color: [0.35, 0.35, 0.35, 1], roughness: 0.85 });
	addGround(s, ground);
	for (let i = 0; i < 5; i++) {
		const material = s.addMaterial(`Roughness ${i}`, { color: [0.72, 0.36, 0.08, 1], metallic: i / 4, roughness: 0.12 + i * 0.19 });
		s.sphere(`Sphere ${i}`, 0.7, [-4 + i * 2, 0.9, 0], material);
	}
	s.write();
}

function textureScene() {
	const s = new SceneBuilder('03-texture-color-space');
	const ground = s.addMaterial('Neutral ground', { color: [0.35, 0.35, 0.35, 1], roughness: 0.85 });
	const colors = [
		255, 32, 24, 255, 24, 220, 48, 255,
		24, 80, 255, 255, 240, 220, 24, 255
	];
	const texture = s.addImage(colors, 2, 2);
	const baseOnly = s.addMaterial('Base color texture only', { baseColorTexture: texture, roughness: 0.7 });
	const sharedImage = s.addMaterial('Same image used as base and MR', { baseColorTexture: texture, metallicRoughnessTexture: texture, roughness: 0.7 });
	addGround(s, ground);
	s.box('Base texture panel', [3, 2.5, 0.1], [-2, 1.35, 0], baseOnly);
	s.box('Shared image panel', [3, 2.5, 0.1], [2, 1.35, 0], sharedImage);
	s.write();
}

function emissionScene() {
	const s = new SceneBuilder('04-emission-bloom-exposure');
	const ground = s.addMaterial('Neutral ground', { color: [0.38, 0.38, 0.38, 1], roughness: 0.8 });
	const emitLow = s.addMaterial('Low emissive', { color: [0.8, 0.8, 0.8, 1], emissive: [0.2, 0.2, 0.2] });
	const emitMid = s.addMaterial('Mid emissive', { color: [0.8, 0.8, 0.8, 1], emissive: [0.55, 0.55, 0.55] });
	const emitHigh = s.addMaterial('High emissive', { color: [0.8, 0.8, 0.8, 1], emissive: [1, 1, 1] });
	addGround(s, ground);
	s.box('Low', [1.5, 1.5, 0.2], [-2, 1.2, 0], emitLow);
	s.box('Mid', [1.5, 1.5, 0.2], [0, 1.2, 0], emitMid);
	s.box('High', [1.5, 1.5, 0.2], [2, 1.2, 0], emitHigh);
	s.write();
}

function alphaScene() {
	const s = new SceneBuilder('05-alpha-modes');
	const ground = s.addMaterial('Neutral ground', { color: [0.3, 0.3, 0.3, 1], roughness: 0.8 });
	const checker = s.addMaterial('Opaque checker', { color: [0.85, 0.85, 0.85, 1] });
	const alphaPixels = [
		240, 40, 40, 255, 40, 240, 40, 0,
		40, 40, 240, 0, 240, 220, 40, 255
	];
	const tex = s.addImage(alphaPixels, 2, 2);
	const mask = s.addMaterial('MASK alpha test', { baseColorTexture: tex, alphaMode: 'MASK', alphaCutoff: 0.5 });
	const blend = s.addMaterial('BLEND alpha test', { color: [0.1, 0.7, 1, 0.45], alphaMode: 'BLEND' });
	addGround(s, ground);
	s.box('Mask backing', [3.5, 3, 0.1], [-2, 1.5, 0], checker);
	s.box('Mask panel', [3, 2.5, 0.15], [-2, 1.5, 0.2], mask);
	s.box('Blend backing', [3.5, 3, 0.1], [2, 1.5, 0], checker);
	s.box('Blend panel', [3, 2.5, 0.15], [2, 1.5, 0.2], blend);
	s.write();
}

geometryScene();
pbrScene();
textureScene();
emissionScene();
alphaScene();

const soldier = path.join(repoRoot, 'examples/models/gltf/Soldier.glb');
if (fs.existsSync(soldier)) fs.copyFileSync(soldier, path.join(outputDir, '06-skinned-animation.glb'));

// A small studio environment gives roughness tests visible reflection structure.
function toRgbe(color) {
	const maximum = Math.max(...color);
	if (maximum < 1e-32) return [0, 0, 0, 0];
	const exponent = Math.floor(Math.log2(maximum)) + 129;
	const scale = 2 ** (exponent - 136);
	return [...color.map((value) => Math.min(255, Math.round(value / scale))), exponent];
}

const hdrWidth = 8, hdrHeight = 4;
const hdrPixels = [];
for (let y = 0; y < hdrHeight; y++) for (let x = 0; x < hdrWidth; x++) {
	let color = y < 2 ? [0.22, 0.25, 0.32] : [0.1, 0.1, 0.12];
	if (y === 1 && x >= 1 && x <= 2) color = [3, 2.8, 2.5];
	if (y === 1 && x >= 5 && x <= 6) color = [1.8, 2.1, 2.8];
	if (y === 2) color = [0.55, 0.52, 0.48];
	hdrPixels.push(...toRgbe(color));
}
const hdr = Buffer.concat([
	Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${hdrHeight} +X ${hdrWidth}\n`, 'ascii'),
	Buffer.from(hdrPixels)
]);
fs.writeFileSync(path.join(outputDir, 'env_1k.hdr'), hdr);

console.log(`Wrote native render test scenes to ${outputDir}`);
for (const name of [
	'01-geometry-background', '02-pbr-roughness-metalness', '03-texture-color-space',
	'04-emission-bloom-exposure', '05-alpha-modes', '06-skinned-animation'
]) if (fs.existsSync(path.join(outputDir, `${name}.glb`))) console.log(`  ${name}.glb`);
