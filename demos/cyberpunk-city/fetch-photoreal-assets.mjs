import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const textureDir = path.join(here, 'assets', 'pbr');
const hdriDir = path.join(here, 'assets', 'hdri');
const materials = ['asphalt_02', 'brick_wall_001', 'concrete_floor_worn_001', 'corrugated_iron_02'];
fs.mkdirSync(textureDir, { recursive: true });
fs.mkdirSync(hdriDir, { recursive: true });

for (const id of materials) {
	const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
	const maps = [
		['Diffuse', 'jpg', 'diffuse.jpg'],
		['nor_gl', 'png', 'normal_gl.png'],
		['Rough', 'jpg', 'roughness.jpg']
	];
	const dir = path.join(textureDir, id);
	fs.mkdirSync(dir, { recursive: true });
	for (const [kind, format, filename] of maps) {
		const url = files[kind]?.['1k']?.[format]?.url;
		if (!url) throw new Error(`Missing 1K ${kind} map for ${id}`);
		const response = await fetch(url);
		if (!response.ok) throw new Error(`${id} ${kind}: HTTP ${response.status}`);
		fs.writeFileSync(path.join(dir, filename), Buffer.from(await response.arrayBuffer()));
	}
	console.log(`Downloaded 1K PBR maps: ${id}`);
}

const hdri = await (await fetch('https://api.polyhaven.com/files/kloppenheim_06_puresky')).json();
const hdriUrl = hdri.hdri?.['1k']?.hdr?.url;
if (!hdriUrl) throw new Error('Missing 1K Kloppenheim 06 HDR');
const hdriResponse = await fetch(hdriUrl);
if (!hdriResponse.ok) throw new Error(`Kloppenheim HDR: HTTP ${hdriResponse.status}`);
fs.writeFileSync(path.join(hdriDir, 'kloppenheim_06_puresky_1k.hdr'), Buffer.from(await hdriResponse.arrayBuffer()));
console.log('Downloaded 1K HDRI: kloppenheim_06_puresky');
