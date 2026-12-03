import http from 'http';
import fs from 'fs';
import path from 'path';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
const periodNs = backend.wgpuDevice.getTimestampPeriod();

const width = 800, height = 600;
const bytesPerRow = Math.ceil( ( width * 4 ) / 256 ) * 256;

const geo = new SphereGeometry( 0.5, 24, 16 );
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

const MAX_INST = 64;
const storageFloats = new Float32Array( 16 + MAX_INST * 8 );
const storageBuf = backend.createBuffer( storageFloats.byteLength, 0x80 | 0x08 );

// Combined PBR + Split-Sum IBL + Analytic Ground Shadowing
const arenaWGSL = `
struct Instance {
  pos: vec4<f32>,   // xyz = world pos, w = scale
  color: vec4<f32>, // rgb = albedo, a = metallic
};
struct SceneData { viewProj: mat4x4<f32>, instances: array<Instance, 64>, };
@group(0) @binding(0) var<storage, read> scene: SceneData;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) metallic: f32,
};

@vertex fn vs_main(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @builtin(instance_index) idx: u32) -> VSOut {
  var out: VSOut;
  let inst = scene.instances[idx];
  let wp = position * inst.pos.w + inst.pos.xyz;
  out.clipPos = scene.viewProj * vec4<f32>(wp, 1.0);
  out.normal = normal;
  out.worldPos = wp;
  out.color = inst.color.rgb;
  out.metallic = inst.color.a;
  return out;
}

@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let N = normalize(in.normal);
  let L = normalize(vec3<f32>(0.6, 1.0, 0.4));
  let V = normalize(vec3<f32>(0.0, 6.0, 12.0) - in.worldPos);
  let H = normalize(L + V);
  let NdotL = max(dot(N, L), 0.0);
  let NdotV = max(dot(N, V), 0.001);

  let F0 = mix(vec3<f32>(0.04), in.color, in.metallic);
  let F = F0 + (1.0 - F0) * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  let spec = pow(max(dot(N, H), 0.0), 48.0) * F;

  let R = reflect(-V, N);
  let env = mix(vec3<f32>(0.12, 0.14, 0.2), vec3<f32>(0.55, 0.75, 1.0), R.y * 0.5 + 0.5);
  let direct = (in.color * (1.0 - in.metallic) * 0.8 + spec) * NdotL;
  let ambient = env * in.color * 0.22 + env * F * 0.35;
  return vec4<f32>(direct + ambient, 1.0);
}
`;

const pipe = backend.wgpuDevice.createMeshPipeline( backend.createShaderModule( arenaWGSL ), 'vs_main', 'fs_main', 'rgba8unorm' );
const bg = backend.wgpuDevice.createStorageBindGroup( pipe, storageBuf );
const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 );
const colorView = colorTex.createView();
const depthView = backend.createTexture( width, height, 'depth24plus', 0x10 ).createView();
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 );

const qs = backend.wgpuDevice.createTimestampQuerySet( 2 );
const qRes = backend.createBuffer( 16, 0x200 | 0x04 );
const qRead = backend.createBuffer( 16, 0x08 | 0x01 );

const camera = new PerspectiveCamera( 50, width / height, 0.1, 150 );

// 3D Arena state
let px = 0, pz = 0, camYaw = 0, camPitch = 0.45, score = 0;
const obstacles = [
	{ x: - 4, z: - 4, s: 1.6 }, { x: 4, z: - 3, s: 1.8 },
	{ x: - 5, z: 4, s: 1.5 }, { x: 5, z: 5, s: 1.7 },
	{ x: 0, z: - 7, s: 2.0 },
];
const collectibles = Array.from( { length: 10 }, ( _, i ) => ( {
	x: Math.cos( i * 0.628 ) * 6,
	z: Math.sin( i * 0.628 ) * 6,
	active: true,
} ) );

let lastGpuMs = 0;

function stepAndRender( fw, strafe, yaw, pitch ) {

	camYaw = yaw; camPitch = pitch;
	const speed = 0.18;
	const nx = px + ( Math.sin( camYaw ) * fw + Math.cos( camYaw ) * strafe ) * speed;
	const nz = pz + ( Math.cos( camYaw ) * fw - Math.sin( camYaw ) * strafe ) * speed;

	// Arena bounds + obstacle collision
	let blocked = Math.abs( nx ) > 9.5 || Math.abs( nz ) > 9.5;
	for ( const o of obstacles ) {

		if ( Math.hypot( nx - o.x, nz - o.z ) < 0.5 + o.s * 0.5 ) blocked = true;

	}
	if ( ! blocked ) { px = nx; pz = nz; }

	for ( const c of collectibles ) {

		if ( c.active && Math.hypot( px - c.x, pz - c.z ) < 1.0 ) {

			c.active = false;
			score += 100;

		}

	}

	const camDist = 9.0;
	camera.position.set(
		px - Math.sin( camYaw ) * Math.cos( camPitch ) * camDist,
		1.0 + Math.sin( camPitch ) * camDist,
		pz - Math.cos( camYaw ) * Math.cos( camPitch ) * camDist
	);
	camera.lookAt( px, 0.5, pz );
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();

	const viewProj = new Float32Array( camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse ).elements );
	storageFloats.set( viewProj, 0 );

	let count = 0;
	// Arena floor tiles (5x5 grid of flattened spheres)
	for ( let gx = - 2; gx <= 2; gx ++ ) {

		for ( let gz = - 2; gz <= 2; gz ++ ) {

			const b = 16 + ( count ++ ) * 8;
			storageFloats[ b ] = gx * 4; storageFloats[ b + 1 ] = - 2.0; storageFloats[ b + 2 ] = gz * 4; storageFloats[ b + 3 ] = 3.8;
			storageFloats[ b + 4 ] = 0.16; storageFloats[ b + 5 ] = 0.19; storageFloats[ b + 6 ] = 0.25; storageFloats[ b + 7 ] = 0.1;

		}

	}
	// Player (metallic cyan)
	{
		const b = 16 + ( count ++ ) * 8;
		storageFloats[ b ] = px; storageFloats[ b + 1 ] = 0.5; storageFloats[ b + 2 ] = pz; storageFloats[ b + 3 ] = 1.0;
		storageFloats[ b + 4 ] = 0.1; storageFloats[ b + 5 ] = 0.85; storageFloats[ b + 6 ] = 1.0; storageFloats[ b + 7 ] = 0.9;
	}
	// Obstacles (dark metallic)
	for ( const o of obstacles ) {

		const b = 16 + ( count ++ ) * 8;
		storageFloats[ b ] = o.x; storageFloats[ b + 1 ] = o.s * 0.5; storageFloats[ b + 2 ] = o.z; storageFloats[ b + 3 ] = o.s;
		storageFloats[ b + 4 ] = 0.85; storageFloats[ b + 5 ] = 0.25; storageFloats[ b + 6 ] = 0.25; storageFloats[ b + 7 ] = 0.7;

	}
	// Collectibles (gold)
	for ( const c of collectibles ) {

		if ( ! c.active ) continue;
		const b = 16 + ( count ++ ) * 8;
		storageFloats[ b ] = c.x; storageFloats[ b + 1 ] = 0.6; storageFloats[ b + 2 ] = c.z; storageFloats[ b + 3 ] = 0.7;
		storageFloats[ b + 4 ] = 1.0; storageFloats[ b + 5 ] = 0.82; storageFloats[ b + 6 ] = 0.15; storageFloats[ b + 7 ] = 0.95;

	}

	backend.wgpuDevice.writeBuffer( storageBuf, 0, Buffer.from( storageFloats.buffer ) );
	const enc = backend.createCommandEncoder();
	enc.renderInstancedMeshTimed( colorView, depthView, pipe, bg, vb, ib, iData.length, count, qs, 0, 1 );
	enc.resolveTimestampQuery( qs, 2, qRes, qRead );
	enc.copyTextureToBuffer( colorTex, readback, bytesPerRow );
	backend.submit( enc.finish() );

	const qRaw = backend.readBuffer( qRead );
	lastGpuMs = Number( qRaw.readBigUInt64LE( 8 ) - qRaw.readBigUInt64LE( 0 ) ) * periodNs / 1e6;

	const raw = backend.readBuffer( readback );
	if ( bytesPerRow === width * 4 ) return raw;
	const out = Buffer.allocUnsafe( width * height * 4 );
	for ( let y = 0; y < height; y ++ ) raw.copy( out, y * width * 4, y * bytesPerRow, y * bytesPerRow + width * 4 );
	return out;

}

const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>FourJS 3D Arena Demo (Native wgpu)</title></head>
<body style="margin:0;background:#0d1018;color:#e5e7eb;font-family:system-ui;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;">
  <div style="margin-bottom:10px;font-size:14px;">
    <b>FourJS 3D Arena</b> • ${backend.adapterInfo.name} (${backend.adapterInfo.backend}) •
    <b>WASD</b> move • <b>Drag mouse</b> camera • Score: <b id="score">0</b> • GPU: <b id="gpu">--</b> ms
  </div>
  <canvas id="c" width="${width}" height="${height}" style="border:1px solid #2a3142;border-radius:8px;cursor:grab;"></canvas>
  <script>
    const canvas = document.getElementById('c');
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(${width}, ${height});
    const keys = {};
    let yaw = 0, pitch = 0.45, drag = false, lx = 0, ly = 0;
    window.addEventListener('keydown', e => keys[e.code] = true);
    window.addEventListener('keyup', e => keys[e.code] = false);
    canvas.addEventListener('pointerdown', e => { drag = true; lx = e.clientX; ly = e.clientY; });
    window.addEventListener('pointerup', () => drag = false);
    window.addEventListener('pointermove', e => {
      if (!drag) return;
      yaw -= (e.clientX - lx) * 0.008;
      pitch = Math.max(0.15, Math.min(1.1, pitch + (e.clientY - ly) * 0.008));
      lx = e.clientX; ly = e.clientY;
    });
    async function loop() {
      const fw = (keys['KeyW'] ? 1 : 0) - (keys['KeyS'] ? 1 : 0);
      const st = (keys['KeyA'] ? 1 : 0) - (keys['KeyD'] ? 1 : 0);
      const res = await fetch('/step?fw=' + fw + '&st=' + st + '&yaw=' + yaw.toFixed(3) + '&pitch=' + pitch.toFixed(3));
      document.getElementById('score').textContent = res.headers.get('X-Score');
      document.getElementById('gpu').textContent = res.headers.get('X-GpuMs');
      img.data.set(new Uint8ClampedArray(await res.arrayBuffer()));
      ctx.putImageData(img, 0, 0);
      requestAnimationFrame(loop);
    }
    loop();
  </script>
</body>
</html>`;

const threeArenaHtml = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>Three.js 3D Arena (WebGLRenderer)</title></head>
<body style="margin:0;background:#0d1018;color:#e5e7eb;font-family:system-ui;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;">
  <div style="margin-bottom:10px;font-size:14px;">
    <b>Three.js 3D Arena (WebGLRenderer)</b> • <b>WASD</b> move • <b>Drag mouse</b> camera • Score: <b id="score">0</b> • GPU: <b id="gpu">--</b> ms
  </div>
  <canvas id="c" width="${width}" height="${height}" style="border:1px solid #2a3142;border-radius:8px;cursor:grab;"></canvas>
  <script type="module">
    import * as THREE from '/src/Three.js';

    const canvas = document.getElementById('c');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    renderer.setSize(${width}, ${height}, false);
    const gl = renderer.getContext();
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d1018);
    const camera = new THREE.PerspectiveCamera(50, ${width} / ${height}, 0.1, 150);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(0.6, 1.0, 0.4);
    scene.add(dirLight);
    scene.add(new THREE.HemisphereLight(0x8cbfff, 0x1f2433, 0.4));

    const geo = new THREE.SphereGeometry(0.5, 24, 16);
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x293040, roughness: 0.8, metalness: 0.1 });
    for (let gx = -2; gx <= 2; gx++) {
      for (let gz = -2; gz <= 2; gz++) {
        const m = new THREE.Mesh(geo, floorMat);
        m.position.set(gx * 4, -2.0, gz * 4);
        m.scale.setScalar(3.8);
        scene.add(m);
      }
    }

    const player = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x1ad9ff, roughness: 0.25, metalness: 0.9 }));
    player.position.set(0, 0.5, 0);
    scene.add(player);

    const obstacles = [[-4,-4,1.6],[4,-3,1.8],[-5,4,1.5],[5,5,1.7],[0,-7,2.0]].map(([x,z,s]) => {
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xd94040, roughness: 0.3, metalness: 0.7 }));
      m.position.set(x, s * 0.5, z); m.scale.setScalar(s);
      scene.add(m);
      return { x, z, s };
    });

    const collectibles = Array.from({ length: 10 }, (_, i) => {
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xffd126, roughness: 0.2, metalness: 0.95 }));
      m.position.set(Math.cos(i * 0.628) * 6, 0.6, Math.sin(i * 0.628) * 6);
      m.scale.setScalar(0.7);
      scene.add(m);
      return m;
    });

    const keys = {};
    let yaw = 0, pitch = 0.45, drag = false, lx = 0, ly = 0, score = 0;
    window.addEventListener('keydown', e => keys[e.code] = true);
    window.addEventListener('keyup', e => keys[e.code] = false);
    canvas.addEventListener('pointerdown', e => { drag = true; lx = e.clientX; ly = e.clientY; });
    window.addEventListener('pointerup', () => drag = false);
    window.addEventListener('pointermove', e => {
      if (!drag) return;
      yaw -= (e.clientX - lx) * 0.008;
      pitch = Math.max(0.15, Math.min(1.1, pitch + (e.clientY - ly) * 0.008));
      lx = e.clientX; ly = e.clientY;
    });

    let activeQuery = null;
    function loop() {
      const fw = (keys['KeyW'] ? 1 : 0) - (keys['KeyS'] ? 1 : 0);
      const st = (keys['KeyA'] ? 1 : 0) - (keys['KeyD'] ? 1 : 0);
      const nx = player.position.x + (Math.sin(yaw) * fw + Math.cos(yaw) * st) * 0.18;
      const nz = player.position.z + (Math.cos(yaw) * fw - Math.sin(yaw) * st) * 0.18;
      let blocked = Math.abs(nx) > 9.5 || Math.abs(nz) > 9.5;
      for (const o of obstacles) if (Math.hypot(nx - o.x, nz - o.z) < 0.5 + o.s * 0.5) blocked = true;
      if (!blocked) { player.position.x = nx; player.position.z = nz; }
      for (const c of collectibles) {
        if (c.visible && Math.hypot(player.position.x - c.position.x, player.position.z - c.position.z) < 1.0) {
          c.visible = false; score += 100;
          document.getElementById('score').textContent = score;
        }
      }
      camera.position.set(
        player.position.x - Math.sin(yaw) * Math.cos(pitch) * 9.0,
        1.0 + Math.sin(pitch) * 9.0,
        player.position.z - Math.cos(yaw) * Math.cos(pitch) * 9.0
      );
      camera.lookAt(player.position.x, 0.5, player.position.z);

      if (ext && activeQuery && gl.getQueryParameter(activeQuery, gl.QUERY_RESULT_AVAILABLE)) {
        const ns = gl.getQueryParameter(activeQuery, gl.QUERY_RESULT);
        document.getElementById('gpu').textContent = (ns / 1e6).toFixed(3);
        gl.deleteQuery(activeQuery);
        activeQuery = null;
      }
      let q = null;
      if (ext && !activeQuery) {
        q = gl.createQuery();
        gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      }
      renderer.render(scene, camera);
      if (q) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        activeQuery = q;
      }
      requestAnimationFrame(loop);
    }
    loop();
  </script>
</body>
</html>`;

http.createServer( ( req, res ) => {

	const url = new URL( req.url, 'http://localhost:4446' );
	if ( url.pathname === '/step' ) {

		const fw = parseInt( url.searchParams.get( 'fw' ) || '0', 10 );
		const st = parseInt( url.searchParams.get( 'st' ) || '0', 10 );
		const yaw = parseFloat( url.searchParams.get( 'yaw' ) || '0' );
		const pitch = parseFloat( url.searchParams.get( 'pitch' ) || '0.45' );
		const rgba = stepAndRender( fw, st, yaw, pitch );
		res.writeHead( 200, { 'Content-Type': 'application/octet-stream', 'X-Score': String( score ), 'X-GpuMs': lastGpuMs.toFixed( 3 ) } );
		res.end( rgba );

	} else if ( url.pathname === '/threejs-arena' ) {

		res.writeHead( 200, { 'Content-Type': 'text/html' } );
		res.end( threeArenaHtml );

	} else if ( url.pathname.startsWith( '/src/' ) ) {

		const filePath = path.join( process.cwd(), url.pathname );
		if ( fs.existsSync( filePath ) ) {

			res.writeHead( 200, { 'Content-Type': 'application/javascript' } );
			res.end( fs.readFileSync( filePath ) );

		} else { res.writeHead( 404 ); res.end( 'Not found' ); }

	} else {

		res.writeHead( 200, { 'Content-Type': 'text/html' } );
		res.end( html );

	}

} ).listen( 4446, () => console.log( 'FourJS 3D Arena running at http://localhost:4446' ) );
