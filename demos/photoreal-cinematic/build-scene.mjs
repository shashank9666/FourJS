import fs from 'node:fs';
import path from 'node:path';

const soldierPath = 'examples/models/gltf/Soldier.glb';
const outPath = 'demos/photoreal-cinematic/scene.glb';

const buf = fs.readFileSync(soldierPath);
const jsonLen = buf.readUInt32LE(12);
const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
const binStart = 20 + jsonLen;
const binLen = buf.readUInt32LE(binStart);
const origBin = buf.subarray(binStart + 8, binStart + 8 + binLen);

const chunks = [origBin];
let binOffset = origBin.length;
const pad4 = (n) => (4 - (n % 4)) % 4;
const appendBin = (b) => {
	const p = pad4(binOffset);
	if (p > 0) { chunks.push(Buffer.alloc(p)); binOffset += p; }
	const off = binOffset;
	chunks.push(b);
	binOffset += b.length;
	return off;
};

const addImage = (filePath) => {
	const data = fs.readFileSync(filePath);
	const off = appendBin(data);
	const bvIdx = gltf.bufferViews.length;
	gltf.bufferViews.push({ buffer: 0, byteOffset: off, byteLength: data.length });
	const imgIdx = gltf.images.length;
	gltf.images.push({ bufferView: bvIdx, mimeType: 'image/png' });
	const texIdx = gltf.textures.length;
	gltf.textures.push({ source: imgIdx });
	return texIdx;
};

const addMat = (name, bc, metallic, roughness, emissive = [0, 0, 0], tex = null) => {
	const m = {
		name,
		pbrMetallicRoughness: {
			baseColorFactor: bc,
			metallicFactor: metallic,
			roughnessFactor: roughness,
		},
		emissiveFactor: emissive,
	};
	if (tex) {
		m.pbrMetallicRoughness.baseColorTexture = { index: tex.bc };
		m.pbrMetallicRoughness.metallicRoughnessTexture = { index: tex.rg };
		m.normalTexture = { index: tex.nm };
	}
	const idx = gltf.materials.length;
	gltf.materials.push(m);
	return idx;
};

const addBox = (name, sx, sy, sz, tx, ty, tz, matIdx, uvScale = 1) => {
	const hx = sx / 2, hy = sy / 2, hz = sz / 2;
	const faces = [
		{ n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
		{ n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
		{ n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
		{ n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
		{ n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
		{ n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
	];
	const pos = [], nrm = [], uv = [], idx = [];
	faces.forEach((f, fi) => {
		const base = fi * 4;
		f.v.forEach((p) => { pos.push(...p); nrm.push(...f.n); });
		uv.push(0, 0, uvScale, 0, uvScale, uvScale, 0, uvScale);
		idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
	});
	const pBuf = Buffer.from(new Float32Array(pos).buffer);
	const nBuf = Buffer.from(new Float32Array(nrm).buffer);
	const uBuf = Buffer.from(new Float32Array(uv).buffer);
	const iBuf = Buffer.from(new Uint16Array(idx).buffer);

	const pOff = appendBin(pBuf), nOff = appendBin(nBuf), uOff = appendBin(uBuf), iOff = appendBin(iBuf);
	const bvP = gltf.bufferViews.length; gltf.bufferViews.push({ buffer: 0, byteOffset: pOff, byteLength: pBuf.length, target: 34962 });
	const bvN = gltf.bufferViews.length; gltf.bufferViews.push({ buffer: 0, byteOffset: nOff, byteLength: nBuf.length, target: 34962 });
	const bvU = gltf.bufferViews.length; gltf.bufferViews.push({ buffer: 0, byteOffset: uOff, byteLength: uBuf.length, target: 34962 });
	const bvI = gltf.bufferViews.length; gltf.bufferViews.push({ buffer: 0, byteOffset: iOff, byteLength: iBuf.length, target: 34963 });

	const accP = gltf.accessors.length; gltf.accessors.push({ bufferView: bvP, componentType: 5126, count: 24, type: 'VEC3', min: [-hx, -hy, -hz], max: [hx, hy, hz] });
	const accN = gltf.accessors.length; gltf.accessors.push({ bufferView: bvN, componentType: 5126, count: 24, type: 'VEC3' });
	const accU = gltf.accessors.length; gltf.accessors.push({ bufferView: bvU, componentType: 5126, count: 24, type: 'VEC2' });
	const accI = gltf.accessors.length; gltf.accessors.push({ bufferView: bvI, componentType: 5123, count: 36, type: 'SCALAR' });

	const meshIdx = gltf.meshes.length;
	gltf.meshes.push({ name, primitives: [{ attributes: { POSITION: accP, NORMAL: accN, TEXCOORD_0: accU }, indices: accI, material: matIdx }] });
	const nodeIdx = gltf.nodes.length;
	gltf.nodes.push({ name, mesh: meshIdx, translation: [tx, ty, tz] });
	gltf.scenes[0].nodes.push(nodeIdx);
	return nodeIdx;
};

const texRoot = 'demos/photoreal-cinematic/assets/textures';
const concTex = {
	bc: addImage(path.join(texRoot, 'concrete_floor_worn_001/Diffuse.png')),
	nm: addImage(path.join(texRoot, 'concrete_floor_worn_001/nor_gl.png')),
	rg: addImage(path.join(texRoot, 'concrete_floor_worn_001/Rough.png')),
};

const matStreet = addMat('WetAsphalt', [0.04, 0.045, 0.06, 1], 0.25, 0.16);
const matTower = addMat('DarkTower', [0.04, 0.05, 0.07, 1], 0.85, 0.35);
const matNeonCyan = addMat('NeonCyan', [0.0, 0.95, 1.0, 1], 0.1, 0.2, [0.0, 3.5, 4.0]);
const matNeonMag = addMat('NeonMagenta', [1.0, 0.05, 0.65, 1], 0.1, 0.2, [4.0, 0.1, 2.6]);
const matNeonAmber = addMat('NeonAmber', [1.0, 0.55, 0.05, 1], 0.1, 0.2, [4.0, 2.0, 0.1]);
const matBlast = addMat('PlasmaBlast', [1.0, 0.6, 0.1, 1], 0.0, 0.1, [6.0, 2.5, 0.4]);

// Wet Cyberpunk Street (no walls!)
addBox('CyberStreet', 28.0, 0.2, 120.0, 0, -0.1, 0, matStreet, 14.0);
// Glowing street lane strips
for (let z = -45; z <= 45; z += 10) {
	addBox(`LaneStrip_${z}`, 0.25, 0.02, 4.0, 0, 0.01, z, matNeonCyan, 1);
}

// Cyberpunk Skyscrapers & Neon Signs along both sides of the avenue
const neonMats = [matNeonCyan, matNeonMag, matNeonAmber];
for (let i = 0; i < 14; i++) {
	const z = -50 + i * 8;
	const hL = 14 + ((i * 7) % 18);
	const hR = 16 + ((i * 11) % 20);
	addBox(`TowerL_${i}`, 8, hL, 6.5, -14, hL / 2, z, matTower, 2);
	addBox(`TowerR_${i}`, 8, hR, 6.5, 14, hR / 2, z, matTower, 2);
	// Vertical neon light strips & billboards
	const mL = neonMats[i % 3];
	const mR = neonMats[(i + 1) % 3];
	addBox(`NeonStripL_${i}`, 0.35, hL * 0.7, 0.35, -9.8, hL * 0.45, z, mL, 1);
	addBox(`NeonStripR_${i}`, 0.35, hR * 0.7, 0.35, 9.8, hR * 0.45, z, mR, 1);
	if (i % 2 === 0) {
		addBox(`HoloSignL_${i}`, 0.2, 2.2, 4.2, -9.5, 6.5, z + 1.5, mL, 1);
		addBox(`HoloSignR_${i}`, 0.2, 2.4, 4.0, 9.5, 8.0, z - 1.5, mR, 1);
	}
}

// Animated Blast & Energy Bolt VFX nodes
const blastNode = addBox('PlasmaBlastCore', 1.6, 1.6, 1.6, 0, 1.8, -14, matBlast, 1);
const shockNode = addBox('ShockwaveRing', 4.5, 0.15, 4.5, 0, 0.2, -14, matNeonAmber, 1);
const boltNode = addBox('EnergyBolt', 0.25, 0.25, 3.5, -1.8, 1.4, -8, matNeonCyan, 1);

// Add keyframe animation for the Blast VFX (pulsing & flying down the street)
const times = new Float32Array([0.0, 1.5, 3.0, 4.5, 6.0]);
const blastScale = new Float32Array([
	0.2, 0.2, 0.2,
	1.8, 1.8, 1.8,
	0.4, 0.4, 0.4,
	2.4, 2.4, 2.4,
	0.2, 0.2, 0.2,
]);
const boltPos = new Float32Array([
	-1.8, 1.4, -35.0,
	-1.8, 1.4, -10.0,
	-1.8, 1.4, 15.0,
	-1.8, 1.4, -25.0,
	-1.8, 1.4, 20.0,
]);

const tBuf = Buffer.from(times.buffer);
const bsBuf = Buffer.from(blastScale.buffer);
const bpBuf = Buffer.from(boltPos.buffer);
const tOff = appendBin(tBuf), bsOff = appendBin(bsBuf), bpOff = appendBin(bpBuf);
const bvT = gltf.bufferViews.length; gltf.bufferViews.push({ buffer: 0, byteOffset: tOff, byteLength: tBuf.length });
const bvBS = gltf.bufferViews.length; gltf.bufferViews.push({ buffer: 0, byteOffset: bsOff, byteLength: bsBuf.length });
const bvBP = gltf.bufferViews.length; gltf.bufferViews.push({ buffer: 0, byteOffset: bpOff, byteLength: bpBuf.length });
const accT = gltf.accessors.length; gltf.accessors.push({ bufferView: bvT, componentType: 5126, count: 5, type: 'SCALAR', min: [0], max: [6] });
const accBS = gltf.accessors.length; gltf.accessors.push({ bufferView: bvBS, componentType: 5126, count: 5, type: 'VEC3' });
const accBP = gltf.accessors.length; gltf.accessors.push({ bufferView: bvBP, componentType: 5126, count: 5, type: 'VEC3' });

if (gltf.animations && gltf.animations.length > 0) {
	const anim = gltf.animations[0];
	const s1 = anim.samplers.length;
	anim.samplers.push({ input: accT, output: accBS, interpolation: 'LINEAR' });
	anim.channels.push({ sampler: s1, target: { node: blastNode, path: 'scale' } });
	anim.channels.push({ sampler: s1, target: { node: shockNode, path: 'scale' } });
	const s2 = anim.samplers.length;
	anim.samplers.push({ input: accT, output: accBP, interpolation: 'LINEAR' });
	anim.channels.push({ sampler: s2, target: { node: boltNode, path: 'translation' } });
}

const finalBin = Buffer.concat(chunks);
const binPad = pad4(finalBin.length);
const paddedBin = binPad > 0 ? Buffer.concat([finalBin, Buffer.alloc(binPad)]) : finalBin;
gltf.buffers[0].byteLength = paddedBin.length;

const jsonStr = JSON.stringify(gltf);
const jsonBuf = Buffer.from(jsonStr, 'utf8');
const jPad = pad4(jsonBuf.length);
const paddedJson = jPad > 0 ? Buffer.concat([jsonBuf, Buffer.alloc(jPad, 0x20)]) : jsonBuf;

const totalLen = 12 + 8 + paddedJson.length + 8 + paddedBin.length;
const out = Buffer.alloc(totalLen);
out.writeUInt32LE(0x46546C67, 0);
out.writeUInt32LE(2, 4);
out.writeUInt32LE(totalLen, 8);
out.writeUInt32LE(paddedJson.length, 12);
out.writeUInt32LE(0x4E4F534A, 16);
paddedJson.copy(out, 20);
const bOff = 20 + paddedJson.length;
out.writeUInt32LE(paddedBin.length, bOff);
out.writeUInt32LE(0x004E4942, bOff + 4);
paddedBin.copy(out, bOff + 8);

fs.writeFileSync(outPath, out);
console.log(`Wrote ${outPath} (${(out.length / 1024 / 1024).toFixed(2)} MB)`);
