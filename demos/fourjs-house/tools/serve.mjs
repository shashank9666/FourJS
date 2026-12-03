import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Dependency-free static server rooted at the repository root.
 * The import map in index.html resolves ../../build/three.webgpu.js, so the
 * server root must be two levels above demos/fourjs-house/.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');

const argPort = process.argv.find((value, index) => index > 0 && process.argv[index - 1] === '--port');
const port = Number(argPort || process.env.PORT || 8085);

const TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.glb': 'model/gltf-binary',
	'.gltf': 'model/gltf+json',
	'.bin': 'application/octet-stream',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.ktx2': 'image/ktx2',
	'.wasm': 'application/wasm'
};

createServer(async (request, response) => {
	let pathname;
	try {
		pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
	} catch {
		response.writeHead(400).end('Bad request');
		return;
	}

	let target = resolve(root, '.' + normalize(pathname));
	if (target !== root && !target.startsWith(root + sep)) {
		response.writeHead(403).end('Forbidden');
		return;
	}

	try {
		const info = await stat(target);
		if (info.isDirectory()) target = join(target, 'index.html');
		const file = await stat(target);
		if (!file.isFile()) throw new Error('Not a file');
		response.writeHead(200, {
			'Content-Type': TYPES[extname(target).toLowerCase()] || 'application/octet-stream',
			'Content-Length': file.size,
			'Cache-Control': 'no-cache'
		});
		createReadStream(target).pipe(response);
	} catch {
		response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
		response.end(`404 ${pathname}`);
	}
}).listen(port, () => {
	console.log(`FourJS house demo root: ${root}`);
	console.log(`Open http://localhost:${port}/demos/fourjs-house/index.html`);
});
