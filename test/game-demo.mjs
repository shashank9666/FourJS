import http from 'http';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();

const width = 800, height = 600;
const bytesPerRow = Math.ceil( ( width * 4 ) / 256 ) * 256;

const geo = new SphereGeometry( 0.45, 20, 14 );
const pos = geo.getAttribute( 'position' ), norm = geo.getAttribute( 'normal' ), idx = geo.getIndex();
const vData = new Float32Array( pos.count * 6 );
for ( let i = 0; i < pos.count; i ++ ) {

	vData[ i * 6 ] = pos.getX( i ); vData[ i * 6 + 1 ] = pos.getY( i ); vData[ i * 6 + 2 ] = pos.getZ( i );
	vData[ i * 6 + 3 ] = norm.getX( i ); vData[ i * 6 + 4 ] = norm.getY( i ); vData[ i * 6 + 5 ] = norm.getZ( i );

}
const iData = new Uint32Array( idx.array );
const vb = backend.createBuffer( vData.byteLength, 0x20 | 0x08 );
backend.wgpuDevice.writeBuffer( vb, 0, Buffer.from( vData.buffer ) );
const ib = backend.createBuffer( iData.byteLength, 0x10 | 0x08 );
backend.wgpuDevice.writeBuffer( ib, 0, Buffer.from( iData.buffer ) );

const MAX_INSTANCES = 64;
const storageFloats = new Float32Array( 16 + MAX_INSTANCES * 8 );
const storageBuf = backend.createBuffer( storageFloats.byteLength, 0x80 | 0x08 );

const wgsl = `
struct Instance { pos: vec4<f32>, color: vec4<f32>, };
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance, 64>, };
@group(0) @binding(0) var<storage, read> scene: SceneData;
struct VSOut { @builtin(position) clipPos: vec4<f32>, @location(0) normal: vec3<f32>, @location(1) color: vec3<f32>, };
@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  var out: VSOut;
  let inst = scene.instances[idx];
  out.clipPos = scene.viewProj * vec4<f32>(position * inst.pos.w + inst.pos.xyz, 1.0);
  out.normal = normal; out.color = inst.color.rgb;
  return out;
}
@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let L = normalize(vec3<f32>(0.5, 0.8, 1.0));
  let diff = max(dot(n, L), 0.0);
  let spec = pow(max(dot(n, normalize(L + vec3<f32>(0.0, 0.0, 1.0))), 0.0), 32.0);
  return vec4<f32>(in.color * (0.2 + 0.8 * diff) + vec3<f32>(0.4) * spec, 1.0);
}
`;

const pipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( wgsl ), 'vs_main', 'fs_main', 'rgba8unorm' );
const bg = backend.wgpuDevice.createStorageBindGroup( pipe, storageBuf );
const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 );
const colorView = colorTex.createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 );

const camera = new PerspectiveCamera( 45, width / height, 0.1, 100 );
camera.position.set( 0, 1.5, 14 );
camera.lookAt( 0, 0, 0 );
camera.updateMatrixWorld();
camera.updateProjectionMatrix();
const viewProj = new Float32Array( camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse ).elements );

// Game state
let playerX = 0;
let score = 0;
let bullets = [];
let enemies = [];
for ( let i = 0; i < 18; i ++ ) {

	enemies.push( { x: ( Math.random() - 0.5 ) * 10, y: 2 + Math.random() * 6, vy: 0.04 + Math.random() * 0.04, r: Math.random(), g: Math.random(), b: Math.random() } );

}

function stepAndRender( moveDir, shoot ) {

	playerX = Math.max( - 5.5, Math.min( 5.5, playerX + moveDir * 0.22 ) );
	if ( shoot && bullets.length < 12 ) bullets.push( { x: playerX, y: - 3.2 } );

	for ( const b of bullets ) b.y += 0.35;
	bullets = bullets.filter( b => b.y < 6.5 );

	for ( const e of enemies ) {

		e.y -= e.vy;
		if ( e.y < - 4.5 ) { e.y = 6.0; e.x = ( Math.random() - 0.5 ) * 10; }
		for ( const b of bullets ) {

			if ( Math.hypot( b.x - e.x, b.y - e.y ) < 0.75 ) {

				score += 10;
				e.y = 6.5; e.x = ( Math.random() - 0.5 ) * 10;
				b.y = 99;

			}

		}

	}

	storageFloats.set( viewProj, 0 );
	let count = 0;

	// Player
	const pb = 16 + ( count ++ ) * 8;
	storageFloats[ pb ] = playerX; storageFloats[ pb + 1 ] = - 3.8; storageFloats[ pb + 2 ] = 0; storageFloats[ pb + 3 ] = 1.1;
	storageFloats[ pb + 4 ] = 0.1; storageFloats[ pb + 5 ] = 0.9; storageFloats[ pb + 6 ] = 1.0; storageFloats[ pb + 7 ] = 1;

	for ( const b of bullets ) {

		if ( count >= MAX_INSTANCES ) break;
		const idx = 16 + ( count ++ ) * 8;
		storageFloats[ idx ] = b.x; storageFloats[ idx + 1 ] = b.y; storageFloats[ idx + 2 ] = 0; storageFloats[ idx + 3 ] = 0.35;
		storageFloats[ idx + 4 ] = 1.0; storageFloats[ idx + 5 ] = 0.95; storageFloats[ idx + 6 ] = 0.2; storageFloats[ idx + 7 ] = 1;

	}
	for ( const e of enemies ) {

		if ( count >= MAX_INSTANCES ) break;
		const idx = 16 + ( count ++ ) * 8;
		storageFloats[ idx ] = e.x; storageFloats[ idx + 1 ] = e.y; storageFloats[ idx + 2 ] = 0; storageFloats[ idx + 3 ] = 0.9;
		storageFloats[ idx + 4 ] = e.r; storageFloats[ idx + 5 ] = e.g; storageFloats[ idx + 6 ] = e.b; storageFloats[ idx + 7 ] = 1;

	}

	backend.wgpuDevice.writeBuffer( storageBuf, 0, Buffer.from( storageFloats.buffer ) );
	const enc = backend.createCommandEncoder();
	enc.renderInstancedMesh( colorView, depthView, pipe, bg, vb, ib, iData.length, count );
	enc.copyTextureToBuffer( colorTex, readback, bytesPerRow );
	backend.submit( enc.finish() );

	const raw = backend.readBuffer( readback );
	if ( bytesPerRow === width * 4 ) return raw;
	const out = Buffer.allocUnsafe( width * height * 4 );
	for ( let y = 0; y < height; y ++ ) raw.copy( out, y * width * 4, y * bytesPerRow, y * bytesPerRow + width * 4 );
	return out;

}

const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>FourJS Space Blaster (Native wgpu)</title></head>
<body style="margin:0;background:#0d1018;color:#e5e7eb;font-family:system-ui;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;">
  <div style="margin-bottom:10px;font-size:15px;">
    <b>FourJS Space Blaster</b> • ${backend.adapterInfo.name} (${backend.adapterInfo.backend}) •
    <b>A/D</b> or <b>←/→</b> to move • <b>Space</b> to shoot • Score: <b id="score">0</b>
  </div>
  <canvas id="c" width="${width}" height="${height}" style="border:1px solid #2a3142;border-radius:8px;"></canvas>
  <script>
    const ctx = document.getElementById('c').getContext('2d');
    const img = ctx.createImageData(${width}, ${height});
    const keys = {};
    window.addEventListener('keydown', e => keys[e.code] = true);
    window.addEventListener('keyup', e => keys[e.code] = false);
    async function loop() {
      const dir = (keys['ArrowRight'] || keys['KeyD'] ? 1 : 0) - (keys['ArrowLeft'] || keys['KeyA'] ? 1 : 0);
      const shoot = keys['Space'] ? 1 : 0;
      const res = await fetch('/step?dir=' + dir + '&shoot=' + shoot);
      document.getElementById('score').textContent = res.headers.get('X-Score');
      img.data.set(new Uint8ClampedArray(await res.arrayBuffer()));
      ctx.putImageData(img, 0, 0);
      requestAnimationFrame(loop);
    }
    loop();
  </script>
</body>
</html>`;

http.createServer( ( req, res ) => {

	const url = new URL( req.url, 'http://localhost:4445' );
	if ( url.pathname === '/step' ) {

		const dir = parseInt( url.searchParams.get( 'dir' ) || '0', 10 );
		const shoot = url.searchParams.get( 'shoot' ) === '1';
		const rgba = stepAndRender( dir, shoot );
		res.writeHead( 200, { 'Content-Type': 'application/octet-stream', 'X-Score': String( score ) } );
		res.end( rgba );

	} else {

		res.writeHead( 200, { 'Content-Type': 'text/html' } );
		res.end( html );

	}

} ).listen( 4445, () => console.log( 'FourJS Space Blaster running at http://localhost:4445' ) );
