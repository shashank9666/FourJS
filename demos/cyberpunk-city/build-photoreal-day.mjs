import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const outDir = path.resolve(process.argv[2] || path.join(repo, '.tmp-photoreal-cybercity'));
fs.mkdirSync(outDir, { recursive: true });

const chunks = [];
let byteLength = 0;
const bufferViews = [], accessors = [], images = [], textures = [], materials = [], nodes = [], meshes = [], roots = [];
const geometry = [];
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
	let c = n;
	for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	crcTable[n] = c >>> 0;
}

function append(data, target) {
	const padding = (4 - (byteLength & 3)) & 3;
	if (padding) { chunks.push(Buffer.alloc(padding)); byteLength += padding; }
	const byteOffset = byteLength;
	chunks.push(data);
	byteLength += data.length;
	const view = { buffer: 0, byteOffset, byteLength: data.length };
	if (target) view.target = target;
	bufferViews.push(view);
	return bufferViews.length - 1;
}

function accessor(view, componentType, count, type, min, max) {
	const value = { bufferView: view, componentType, count, type };
	if (min) value.min = min;
	if (max) value.max = max;
	accessors.push(value);
	return accessors.length - 1;
}

function addImage(file) {
	const view = append(fs.readFileSync(file));
	images.push({ bufferView: view, mimeType: path.extname(file).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg' });
	textures.push({ sampler: 0, source: images.length - 1 });
	return textures.length - 1;
}

function addMaterial(name, { color = [1, 1, 1, 1], metallic = 0, roughness = 0.7, emissive = [0, 0, 0], maps = null } = {}) {
	const pbr = { baseColorFactor: color, metallicFactor: metallic, roughnessFactor: roughness };
	const material = { name, pbrMetallicRoughness: pbr, emissiveFactor: emissive };
	if (maps) {
		pbr.baseColorTexture = { index: maps.diffuse };
		if (maps.mr !== undefined) pbr.metallicRoughnessTexture = { index: maps.mr };
		if (maps.normal !== undefined) material.normalTexture = { index: maps.normal, scale: 1 };
	}
	materials.push(material);
	geometry.push({ positions: [], normals: [], uvs: [], indices: [] });
	return materials.length - 1;
}

function box(material, size, center, tileMeters = 3) {
	const [sx, sy, sz] = size, [cx, cy, cz] = center;
	const hx = sx / 2, hy = sy / 2, hz = sz / 2;
	const faces = [
		{ n: [0, 0, 1], t: [sx, sy], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
		{ n: [0, 0, -1], t: [sx, sy], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
		{ n: [0, 1, 0], t: [sx, sz], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
		{ n: [0, -1, 0], t: [sx, sz], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
		{ n: [1, 0, 0], t: [sz, sy], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
		{ n: [-1, 0, 0], t: [sz, sy], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] }
	];
	const g = geometry[material];
	for (const face of faces) {
		const base = g.positions.length / 3;
		for (const [x, y, z] of face.v) { g.positions.push(x + cx, y + cy, z + cz); g.normals.push(...face.n); }
		const u = face.t[0] / tileMeters, v = face.t[1] / tileMeters;
		g.uvs.push(0, 0, u, 0, u, v, 0, v);
		g.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
	}
}

function cylinder(material, radius, height, center, sides = 20) {
	const g = geometry[material], [cx, cy, cz] = center, base = g.positions.length / 3;
	for (let y = 0; y <= 1; y++) for (let i = 0; i <= sides; i++) {
		const a = i / sides * Math.PI * 2, nx = Math.cos(a), nz = Math.sin(a);
		g.positions.push(cx + nx * radius, cy + (y - 0.5) * height, cz + nz * radius);
		g.normals.push(nx, 0, nz);
		g.uvs.push(i / sides, y);
	}
	for (let i = 0; i < sides; i++) {
		const a = base + i, b = a + sides + 1;
		g.indices.push(a, b, a + 1, a + 1, b, b + 1);
	}
}

function addMergedMesh(materialIndex) {
	const g = geometry[materialIndex];
	const pos = new Float32Array(g.positions), nrm = new Float32Array(g.normals), uv = new Float32Array(g.uvs), ix = new Uint32Array(g.indices);
	const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < pos.length; i += 3) for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], pos[i + c]); max[c] = Math.max(max[c], pos[i + c]); }
	const p = accessor(append(Buffer.from(pos.buffer), 34962), 5126, pos.length / 3, 'VEC3', min, max);
	const n = accessor(append(Buffer.from(nrm.buffer), 34962), 5126, nrm.length / 3, 'VEC3');
	const t = accessor(append(Buffer.from(uv.buffer), 34962), 5126, uv.length / 2, 'VEC2');
	const i = accessor(append(Buffer.from(ix.buffer), 34963), 5125, ix.length, 'SCALAR');
	meshes.push({ name: materials[materialIndex].name, primitives: [{ attributes: { POSITION: p, NORMAL: n, TEXCOORD_0: t }, indices: i, material: materialIndex }] });
	nodes.push({ name: materials[materialIndex].name, mesh: meshes.length - 1 });
	roots.push(nodes.length - 1);
}

const pbrRoot = path.join(here, 'assets', 'pbr');
function mapsFor(id, useRoughness = true) {
	const dir = path.join(pbrRoot, id);
	return {
		diffuse: addImage(path.join(dir, 'diffuse.jpg')),
		normal: addImage(path.join(dir, 'normal_gl.png')),
		...(useRoughness ? { mr: addImage(path.join(dir, 'roughness.jpg')) } : {})
	};
}
const asphaltTex = mapsFor('asphalt_02');
const brickTex = mapsFor('brick_wall_001');
const concreteTex = mapsFor('concrete_floor_worn_001');
const steelTex = mapsFor('corrugated_iron_02', false);

const asphalt = addMaterial('Asphalt | asphalt_02 PBR', { color: [0.82, 0.82, 0.82, 1], roughness: 0.88, maps: asphaltTex });
const concrete = addMaterial('Concrete | concrete_floor_worn_001 PBR', { color: [0.88, 0.87, 0.84, 1], roughness: 0.82, maps: concreteTex });
const brick = addMaterial('Brick | brick_wall_001 PBR', { color: [0.92, 0.9, 0.86, 1], roughness: 0.82, maps: brickTex });
const steel = addMaterial('Cladding | corrugated_iron_02 PBR', { color: [0.58, 0.63, 0.68, 1], metallic: 0.52, roughness: 0.42, maps: steelTex });
const darkMetal = addMaterial('Anodized architectural aluminum', { color: [0.12, 0.16, 0.19, 1], metallic: 0.78, roughness: 0.32 });
const glass = addMaterial('Daylight reflective blue glass', { color: [0.12, 0.26, 0.34, 1], metallic: 0.72, roughness: 0.16 });
const concreteTrim = addMaterial('Precast facade trim', { color: [0.68, 0.7, 0.69, 1], roughness: 0.68 });
const paintWhite = addMaterial('Road marking | mineral traffic paint', { color: [0.82, 0.83, 0.79, 1], roughness: 0.72 });
const paintYellow = addMaterial('Road marking | safety amber', { color: [0.8, 0.48, 0.1, 1], roughness: 0.64 });
const display = addMaterial('Daylight information display', { color: [0.06, 0.28, 0.32, 1], metallic: 0.12, roughness: 0.42, emissive: [0.02, 0.09, 0.1] });
const lamp = addMaterial('Architectural LED diffuser', { color: [0.82, 0.9, 0.95, 1], roughness: 0.35, emissive: [0.22, 0.26, 0.28] });

// Broad asphalt corridor with raised curbs, real road markings and concrete walks.
box(concrete, [78, 0.3, 142], [0, -0.28, 0], 4);
box(asphalt, [25, 0.12, 132], [0, -0.05, 0], 4);
for (const side of [-1, 1]) {
	box(concrete, [5.5, 0.18, 132], [side * 15.4, 0.01, 0], 3);
	box(concreteTrim, [0.38, 0.32, 132], [side * 12.55, 0.11, 0], 1.5);
	box(concreteTrim, [0.2, 0.12, 132], [side * 18.2, 0.08, 0], 1.5);
}
box(paintYellow, [0.18, 0.025, 54], [0, 0.022, 0], 4);
for (let z = -53; z <= 53; z += 8) box(paintWhite, [0.12, 0.026, 3.2], [0, 0.025, z], 1);
for (let x = -10; x <= 10; x += 2) box(paintWhite, [1.3, 0.035, 0.62], [x, 0.026, -5.5], 1);
// A glazed cross-street skywalk gives the avenue a real urban termination.
box(steel, [54, 0.65, 3.2], [0, 13.4, -48], 2.5);
box(glass, [54, 1.15, 0.12], [0, 14.28, -46.38], 2.5);
box(glass, [54, 1.15, 0.12], [0, 14.28, -49.62], 2.5);
for (const x of [-20, 0, 20]) box(darkMetal, [0.32, 1.0, 2.8], [x, 13.2, -48], 2);
for (const x of [-23, 23]) box(concreteTrim, [0.75, 12.8, 0.75], [x, 6.4, -48], 2);
for (const side of [-1, 1]) {
	box(paintWhite, [0.13, 0.026, 52], [side * 10.9, 0.022, 0], 1);
	// tactile curb ramps and drainage grates
	for (let z = -50; z <= 50; z += 12) box(darkMetal, [0.46, 0.035, 1.5], [side * 12.3, 0.29, z], 1);
}

// Six mid-rise blocks with recessed window bays, structural piers, floor belts,
// shallow balconies, rooftop plant and modern glass/metal additions.
const buildings = [
	{ side: -1, z: -27, w: 13, d: 18, h: 30, mat: brick },
	{ side: 1, z: -26, w: 14, d: 20, h: 35, mat: concrete },
	{ side: -1, z: -51, w: 13, d: 17, h: 43, mat: concrete },
	{ side: 1, z: -51, w: 14, d: 18, h: 46, mat: brick },
	{ side: -1, z: 0, w: 12, d: 17, h: 24, mat: concrete },
	{ side: 1, z: 2, w: 13, d: 18, h: 28, mat: brick },
	{ side: -1, z: 28, w: 14, d: 19, h: 37, mat: concrete },
	{ side: 1, z: 29, w: 12, d: 17, h: 32, mat: steel },
	{ side: -1, z: -75, w: 16, d: 20, h: 55, mat: steel },
	{ side: 1, z: -75, w: 16, d: 20, h: 58, mat: concrete },
	{ side: -1, z: -99, w: 18, d: 20, h: 66, mat: brick },
	{ side: 1, z: -100, w: 18, d: 20, h: 70, mat: concrete },
	{ side: -1, z: -125, w: 20, d: 21, h: 76, mat: concrete },
	{ side: 1, z: -126, w: 20, d: 21, h: 82, mat: steel }
];

for (let bi = 0; bi < buildings.length; bi++) {
	const b = buildings[bi], x = b.side * 22, frontX = x - b.side * b.w / 2, nearZ = b.z - Math.sign(b.z || 1) * b.d / 2;
	box(b.mat, [b.w, b.h, b.d], [x, b.h / 2, b.z], 2.8);
	// Main street facade: dark recessed glazing, metal frames, concrete sills and piers.
	const floors = Math.floor((b.h - 4) / 3.4);
	const cols = Math.max(3, Math.floor(b.d / 3.2));
	for (let f = 0; f < floors; f++) {
		const y = 3.2 + f * 3.35;
		for (let c = 0; c < cols; c++) {
			const z = b.z - b.d / 2 + 1.8 + c * (b.d - 3.6) / Math.max(1, cols - 1);
			box(glass, [0.09, 1.95, 1.65], [frontX + b.side * 0.06, y, z], 1);
			box(darkMetal, [0.16, 0.12, 1.86], [frontX + b.side * 0.14, y + 1.03, z], 1);
			box(concreteTrim, [0.18, 0.16, 1.9], [frontX + b.side * 0.16, y - 1.07, z], 1);
			for (const dz of [-0.87, 0.87]) box(darkMetal, [0.14, 2.08, 0.1], [frontX + b.side * 0.14, y, z + dz], 1);
			box(darkMetal, [0.12, 1.86, 0.08], [frontX + b.side * 0.15, y, z], 1);
		}
		box(concreteTrim, [0.22, 0.2, b.d], [frontX + b.side * 0.13, y + 1.72, b.z], 1.8);
		// Alternating small balconies create depth and strong shadow cues.
		if (f % 2 === bi % 2) {
			const z = b.z + (f % 3 - 1) * 3.4;
			box(concreteTrim, [1.1, 0.18, 2.8], [frontX + b.side * 0.65, y - 1.05, z], 1.4);
			box(darkMetal, [0.08, 0.9, 2.8], [frontX + b.side * 1.17, y - 0.62, z], 1.5);
			box(darkMetal, [0.08, 0.1, 2.8], [frontX + b.side * 1.17, y - 0.18, z], 1.5);
		}
	}
	for (let c = 0; c <= cols; c++) {
		const z = b.z - b.d / 2 + c * b.d / cols;
		box(concreteTrim, [0.2, b.h, 0.22], [frontX + b.side * 0.08, b.h / 2, z], 1);
	}
	// Side facade windows on the end facing the intersection.
	const zFace = nearZ;
	for (let f = 0; f < floors; f++) for (let c = 0; c < Math.max(2, Math.floor(b.w / 4)); c++) {
		const wx = x - b.w / 2 + 2.5 + c * 3.8;
		const y = 3.2 + f * 3.35;
		box(glass, [1.8, 1.95, 0.08], [wx, y, zFace - Math.sign(b.z || 1) * 0.06], 1);
		for (const dx of [-0.95, 0.95]) box(darkMetal, [0.1, 2.08, 0.15], [wx + dx, y, zFace - Math.sign(b.z || 1) * 0.15], 1);
		box(concreteTrim, [2, 0.14, 0.2], [wx, y - 1.08, zFace - Math.sign(b.z || 1) * 0.15], 1);
	}
	// Street-level commercial bays and an elevated digital wayfinding panel.
	box(darkMetal, [0.32, 2.8, b.d - 1], [frontX + b.side * 0.14, 1.65, b.z], 1.2);
	for (let c = 0; c < 3; c++) {
		const z = b.z - b.d / 2 + 3 + c * (b.d - 6) / 2;
		box(glass, [0.08, 2.1, 2.4], [frontX + b.side * 0.34, 1.75, z], 1);
	}
	box(display, [0.18, 1.3, Math.min(5.4, b.d * 0.55)], [frontX + b.side * 0.3, Math.min(8.5, b.h - 2), b.z], 1.2);
	// Parapet, rooftop railing and mechanical plant.
	box(concreteTrim, [b.w + 0.6, 0.7, b.d + 0.6], [x, b.h + 0.25, b.z], 2);
	for (const dx of [-b.w / 2, b.w / 2]) box(darkMetal, [0.08, 1.05, b.d], [x + dx, b.h + 1, b.z], 1.5);
	box(steel, [4.2, 1.6, 3.8], [x - b.side * 2, b.h + 1.25, b.z], 1.2);
	box(steel, [2.6, 1.15, 2.4], [x + b.side * 2, b.h + 1.05, b.z - 4], 1.2);
}

// Repeated poles, bracket arms, daylight luminaires and slim traffic signals.
for (const side of [-1, 1]) for (let z = -42; z <= 42; z += 21) {
	const x = side * 11.4;
	cylinder(darkMetal, 0.11, 6.8, [x, 3.4, z], 24);
	box(darkMetal, [2.1, 0.1, 0.12], [x - side * 0.9, 6.6, z], 1);
	box(lamp, [1.15, 0.12, 0.32], [x - side * 1.65, 6.52, z], 1);
	box(darkMetal, [0.3, 1.35, 0.22], [x - side * 1.1, 5.7, z + 1.2], 1);
	box(display, [0.12, 0.72, 0.42], [x - side * 1.1, 5.9, z + 1.34], 1);
}

for (let material = 0; material < materials.length; material++) addMergedMesh(material);

const binary = Buffer.concat(chunks);
const gltf = {
	asset: { version: '2.0', generator: 'FourJS photoreal daylight cybercity' },
	buffers: [{ byteLength: binary.length }], bufferViews, accessors, images, textures,
	samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }], materials, meshes, nodes,
	scenes: [{ nodes: roots }], scene: 0
};
const json = Buffer.from(JSON.stringify(gltf));
const jsonChunk = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
const binChunk = Buffer.concat([binary, Buffer.alloc((4 - binary.length % 4) % 4)]);
const glb = Buffer.alloc(12 + 8 + jsonChunk.length + 8 + binChunk.length);
glb.writeUInt32LE(0x46546c67, 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8);
glb.writeUInt32LE(jsonChunk.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); jsonChunk.copy(glb, 20);
const binOffset = 20 + jsonChunk.length;
glb.writeUInt32LE(binChunk.length, binOffset); glb.writeUInt32LE(0x004e4942, binOffset + 4); binChunk.copy(glb, binOffset + 8);
const glbPath = path.join(outDir, '07-photoreal-cybercity-day.glb');
fs.writeFileSync(glbPath, glb);
fs.copyFileSync(path.join(here, 'assets', 'hdri', 'kloppenheim_06_puresky_1k.hdr'), path.join(outDir, 'env_1k.hdr'));
console.log(`Wrote ${glbPath} (${(glb.length / 1024 / 1024).toFixed(1)} MB)`);
console.log(`Merged ${meshes.length} PBR draw groups from ${nodes.length} scene nodes.`);
