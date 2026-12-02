import http from 'http';
import fs from 'fs';
import path from 'path';
import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';
import { SphereGeometry } from '../src/geometries/SphereGeometry.js';
import { PerspectiveCamera } from '../src/cameras/PerspectiveCamera.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
console.log( 'FourJS wgpu server initialized on:', backend.adapterInfo.name, `(${backend.adapterInfo.backend})` );

const width = 800;
const height = 600;
const bytesPerRow = Math.ceil( ( width * 4 ) / 256 ) * 256;

const geo = new SphereGeometry( 0.48, 32, 24 );
const posAttr = geo.getAttribute( 'position' );
const normAttr = geo.getAttribute( 'normal' );
const idxAttr = geo.getIndex();

const vertexCount = posAttr.count;
const vertexData = new Float32Array( vertexCount * 6 );
for ( let i = 0; i < vertexCount; i ++ ) {

	vertexData[ i * 6 + 0 ] = posAttr.getX( i );
	vertexData[ i * 6 + 1 ] = posAttr.getY( i );
	vertexData[ i * 6 + 2 ] = posAttr.getZ( i );
	vertexData[ i * 6 + 3 ] = normAttr.getX( i );
	vertexData[ i * 6 + 4 ] = normAttr.getY( i );
	vertexData[ i * 6 + 5 ] = normAttr.getZ( i );

}

const indexData = new Uint32Array( idxAttr.array );
const vertexBuffer = backend.createBuffer( vertexData.byteLength, 0x20 | 0x08 );
backend.wgpuDevice.writeBuffer( vertexBuffer, 0, Buffer.from( vertexData.buffer ) );

const indexBuffer = backend.createBuffer( indexData.byteLength, 0x10 | 0x08 );
backend.wgpuDevice.writeBuffer( indexBuffer, 0, Buffer.from( indexData.buffer ) );

const instanceCount = 20;
const storageFloats = new Float32Array( 16 + instanceCount * 8 );

for ( let i = 0; i < instanceCount; i ++ ) {

	const col = i % 5;
	const row = Math.floor( i / 5 );
	const x = ( col - 2 ) * 1.35;
	const y = ( 1.5 - row ) * 1.25;
	const z = Math.sin( i * 0.7 ) * 0.8;

	const hue = i / instanceCount;
	const r = Math.max( 0, Math.min( 1, Math.abs( hue * 6 - 3 ) - 1 ) );
	const g = Math.max( 0, Math.min( 1, 2 - Math.abs( hue * 6 - 2 ) ) );
	const b = Math.max( 0, Math.min( 1, 2 - Math.abs( hue * 6 - 4 ) ) );

	const base = 16 + i * 8;
	storageFloats[ base + 0 ] = x;
	storageFloats[ base + 1 ] = y;
	storageFloats[ base + 2 ] = z;
	storageFloats[ base + 3 ] = 1.0;
	storageFloats[ base + 4 ] = r;
	storageFloats[ base + 5 ] = g;
	storageFloats[ base + 6 ] = b;
	storageFloats[ base + 7 ] = 1.0;

}

const storageBuffer = backend.createBuffer( storageFloats.byteLength, 0x80 | 0x08 );

const wgsl = `
struct Instance {
  pos: vec4<f32>,
  color: vec4<f32>,
};
struct SceneData {
  viewProj: mat4x4<f32>,
  instances: array<Instance, 20>,
};
@group(0) @binding(0) var<storage, read> scene: SceneData;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec3<f32>,
};

@vertex
fn vs_main(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @builtin(instance_index) idx: u32
) -> VSOut {
  var out: VSOut;
  let inst = scene.instances[idx];
  let worldPos = position + inst.pos.xyz;
  out.clipPos = scene.viewProj * vec4<f32>(worldPos, 1.0);
  out.normal = normal;
  out.color = inst.color.rgb;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let lightDir = normalize(vec3<f32>(0.5, 0.8, 1.0));
  let diff = max(dot(n, lightDir), 0.0);
  let viewDir = vec3<f32>(0.0, 0.0, 1.0);
  let halfDir = normalize(lightDir + viewDir);
  let spec = pow(max(dot(n, halfDir), 0.0), 32.0);
  let lit = in.color * (0.15 + 0.85 * diff) + vec3<f32>(0.45) * spec;
  return vec4<f32>(lit, 1.0);
}
`;

const shader = backend.createShaderModule( wgsl );
const pipeline = backend.wgpuDevice.createMeshPipeline( shader, 'vs_main', 'fs_main', 'rgba8unorm' );
const bindGroup = backend.wgpuDevice.createStorageBindGroup( pipeline, storageBuffer );

const colorTex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 );
const colorView = colorTex.createView();
const depthTex = backend.createTexture( width, height, 'depth24plus', 0x10 );
const depthView = depthTex.createView();
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 );

const camera = new PerspectiveCamera( 45, width / height, 0.1, 100 );

function renderFrame( yaw, pitch ) {

	const radius = 8.5;
	camera.position.set(
		Math.sin( yaw ) * Math.cos( pitch ) * radius,
		Math.sin( pitch ) * radius,
		Math.cos( yaw ) * Math.cos( pitch ) * radius
	);
	camera.lookAt( 0, 0, 0 );
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();

	const viewProj = camera.projectionMatrix.clone().multiply( camera.matrixWorldInverse );
	storageFloats.set( viewProj.elements, 0 );
	backend.wgpuDevice.writeBuffer( storageBuffer, 0, Buffer.from( storageFloats.buffer ) );

	const encoder = backend.createCommandEncoder();
	encoder.renderInstancedMesh(
		colorView,
		depthView,
		pipeline,
		bindGroup,
		vertexBuffer,
		indexBuffer,
		indexData.length,
		instanceCount
	);
	encoder.copyTextureToBuffer( colorTex, readback, bytesPerRow );
	backend.submit( encoder.finish() );

	const raw = backend.readBuffer( readback );
	// Strip row padding if bytesPerRow > width * 4
	if ( bytesPerRow === width * 4 ) return raw;
	const out = Buffer.allocUnsafe( width * height * 4 );
	for ( let y = 0; y < height; y ++ ) {

		raw.copy( out, y * width * 4, y * bytesPerRow, y * bytesPerRow + width * 4 );

	}
	return out;

}

const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>FourJS — Native wgpu 3D Demo</title>
  <style>
    body { margin: 0; background: #0d1018; color: #e5e7eb; font-family: system-ui, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; }
    canvas { border: 1px solid #2a3142; border-radius: 8px; cursor: grab; box-shadow: 0 20px 50px rgba(0,0,0,0.6); }
    canvas:active { cursor: grabbing; }
    .hud { margin-bottom: 12px; font-size: 14px; color: #9ca3af; }
    .hud b { color: #f3f4f6; }
  </style>
</head>
<body>
  <div class="hud">
    <b>FourJS</b> • Native <code>wgpu</code> on <b>${backend.adapterInfo.name}</b> (${backend.adapterInfo.backend}) • Drag to orbit • <span id="fps">--</span> fps
  </div>
  <canvas id="c" width="${width}" height="${height}"></canvas>
  <script>
    const canvas = document.getElementById('c');
    const ctx = canvas.getContext('2d');
    const fpsEl = document.getElementById('fps');
    const imgData = ctx.createImageData(${width}, ${height});

    let yaw = 0, pitch = 0.15, dragging = false, lastX = 0, lastY = 0;
    let frames = 0, lastTime = performance.now();

    canvas.addEventListener('pointerdown', e => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
    window.addEventListener('pointerup', () => dragging = false);
    window.addEventListener('pointermove', e => {
      if (!dragging) return;
      yaw -= (e.clientX - lastX) * 0.008;
      pitch = Math.max(-1.2, Math.min(1.2, pitch + (e.clientY - lastY) * 0.008));
      lastX = e.clientX; lastY = e.clientY;
    });

    async function loop() {
      if (!dragging) yaw += 0.015;
      const res = await fetch('/frame?yaw=' + yaw.toFixed(4) + '&pitch=' + pitch.toFixed(4));
      const buf = new Uint8ClampedArray(await res.arrayBuffer());
      imgData.data.set(buf);
      ctx.putImageData(imgData, 0, 0);

      frames++;
      const now = performance.now();
      if (now - lastTime >= 500) {
        fpsEl.textContent = Math.round((frames * 1000) / (now - lastTime));
        frames = 0; lastTime = now;
      }
      requestAnimationFrame(loop);
    }
    loop();
  </script>
</body>
</html>`;

const threeSuiteHtml = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>Three.js 10-Benchmark Suite</title></head>
<body style="background:#0d1018;color:#e5e7eb;font-family:monospace;white-space:pre;">
  <div id="out">Running Three.js 10-benchmark suite...</div>
  <canvas id="c" width="${width}" height="${height}"></canvas>
  <script type="module">
    import * as THREE from '/src/Three.js';

    const canvas = document.getElementById('c');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    renderer.setSize(${width}, ${height}, false);
    const gl = renderer.getContext();

    const camera = new THREE.PerspectiveCamera(45, ${width} / ${height}, 0.1, 500);
    camera.position.set(0, 5, 45);
    camera.lookAt(0, 0, 0);

    const geoMed = new THREE.SphereGeometry(0.25, 16, 12);
    const geoLow = new THREE.SphereGeometry(0.25, 8, 6);
    const stdMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const pbrMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.0 });

    function makeScene(count, geo, mat) {
      const scene = new THREE.Scene();
      const light = new THREE.DirectionalLight(0xffffff, 1.0);
      light.position.set(0.5, 0.8, 1.0);
      scene.add(light);
      scene.add(new THREE.AmbientLight(0xffffff, 0.15));

      const mesh = new THREE.InstancedMesh(geo, mat, count);
      const dummy = new THREE.Object3D();
      const color = new THREE.Color();
      const side = Math.ceil(Math.cbrt(count));
      for (let i = 0; i < count; i++) {
        dummy.position.set(
          ((i % side) - side / 2) * 0.8,
          ((Math.floor(i / side) % side) - side / 2) * 0.8,
          (Math.floor(i / (side * side)) - side / 2) * 0.8
        );
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, color.setRGB((i % 7) / 7, ((i * 3) % 7) / 7, ((i * 5) % 7) / 7));
      }
      scene.add(mesh);
      return { scene, mesh };
    }

    function bench(name, frames, fn) {
      fn();
      gl.finish();
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) fn(i);
      gl.finish();
      const ms = (performance.now() - t0) / frames;
      return name + ': ' + ms.toFixed(2) + ' ms (' + Math.round(1000 / ms) + ' FPS)';
    }

    const lines = [];
    for (const [label, count, geo, frames] of [
      ['1. 1K spheres', 1000, geoMed, 30],
      ['2. 10K spheres', 10000, geoMed, 20],
      ['3. 100K spheres', 100000, geoLow, 10],
      ['4. 1M instances', 1000000, geoLow, 3],
    ]) {
      const { scene } = makeScene(count, geo, stdMat);
      lines.push(bench(label, frames, () => renderer.render(scene, camera)));
    }

    // 5. Dynamic transforms (10K)
    {
      const { scene, mesh } = makeScene(10000, geoMed, stdMat);
      const m = new THREE.Matrix4();
      lines.push(bench('5. Dynamic transforms (10K)', 15, () => {
        for (let i = 0; i < 10000; i++) {
          mesh.getMatrixAt(i, m);
          m.elements[13] += 0.01;
          mesh.setMatrixAt(i, m);
        }
        mesh.instanceMatrix.needsUpdate = true;
        renderer.render(scene, camera);
      }));
    }

    // 6. Frustum culling (10K->5K)
    {
      const { scene, mesh } = makeScene(10000, geoMed, stdMat);
      mesh.count = 5000;
      lines.push(bench('6. Frustum culling (10K->5K)', 20, () => renderer.render(scene, camera)));
    }

    // 7. Multi-draw (100x100)
    {
      const scene = new THREE.Scene();
      scene.add(new THREE.DirectionalLight(0xffffff, 1.0));
      for (let d = 0; d < 100; d++) {
        const m = new THREE.InstancedMesh(geoMed, stdMat, 100);
        scene.add(m);
      }
      lines.push(bench('7. Multi-draw (100x100)', 15, () => renderer.render(scene, camera)));
    }

    // 8. Shadow 2-pass (10K)
    {
      renderer.shadowMap.enabled = true;
      const { scene, mesh } = makeScene(10000, geoMed, stdMat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      scene.children[0].castShadow = true;
      lines.push(bench('8. Shadow 2-pass (10K)', 10, () => renderer.render(scene, camera)));
      renderer.shadowMap.enabled = false;
    }

    // 9. PBR shader (10K)
    {
      const { scene } = makeScene(10000, geoMed, pbrMat);
      lines.push(bench('9. PBR GGX shader (10K)', 20, () => renderer.render(scene, camera)));
    }

    // 10. GPU particles (100K)
    {
      const { scene } = makeScene(100000, geoLow, stdMat);
      lines.push(bench('10. GPU particles (100K)', 10, () => renderer.render(scene, camera)));
    }

    document.getElementById('out').textContent = lines.join('\\n');
  </script>
</body>
</html>`;

const threeBenchHtml = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>Three.js 20-Ball Benchmark</title></head>
<body style="background:#0d1018;color:#e5e7eb;font-family:system-ui,sans-serif;">
  <div id="out">Running 100-frame Three.js benchmark...</div>
  <canvas id="c" width="${width}" height="${height}"></canvas>
  <script type="module">
    import * as THREE from '/src/Three.js';

    const canvas = document.getElementById('c');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    renderer.setSize(${width}, ${height}, false);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d0f1a);
    const camera = new THREE.PerspectiveCamera(45, ${width} / ${height}, 0.1, 100);
    camera.position.set(0, 1.2, 8.5);
    camera.lookAt(0, 0, 0);

    const light = new THREE.DirectionalLight(0xffffff, 1.0);
    light.position.set(0.5, 0.8, 1.0);
    scene.add(light);
    scene.add(new THREE.AmbientLight(0xffffff, 0.15));

    const geo = new THREE.SphereGeometry(0.48, 32, 24);
    for (let i = 0; i < 20; i++) {
      const col = i % 5, row = Math.floor(i / 5);
      const hue = i / 20;
      const r = Math.max(0, Math.min(1, Math.abs(hue * 6 - 3) - 1));
      const g = Math.max(0, Math.min(1, 2 - Math.abs(hue * 6 - 2)));
      const b = Math.max(0, Math.min(1, 2 - Math.abs(hue * 6 - 4)));
      const mat = new THREE.MeshPhongMaterial({ color: new THREE.Color(r, g, b), shininess: 32 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set((col - 2) * 1.35, (1.5 - row) * 1.25, Math.sin(i * 0.7) * 0.8);
      scene.add(mesh);
    }

    // Warmup
    for (let i = 0; i < 10; i++) renderer.render(scene, camera);

    const FRAMES = 100;
    const t0 = performance.now();
    for (let i = 0; i < FRAMES; i++) {
      renderer.render(scene, camera);
    }
    const gl = renderer.getContext();
    gl.finish();
    const ms = (performance.now() - t0) / FRAMES;
    document.getElementById('out').textContent =
      'Three.js (WebGLRenderer): ' + ms.toFixed(2) + ' ms/frame (' + Math.round(1000 / ms) + ' FPS)';
  </script>
</body>
</html>`;

const server = http.createServer( ( req, res ) => {

	const url = new URL( req.url, 'http://localhost:4444' );
	if ( url.pathname === '/frame' ) {

		const yaw = parseFloat( url.searchParams.get( 'yaw' ) || '0' );
		const pitch = parseFloat( url.searchParams.get( 'pitch' ) || '0.15' );
		const rgba = renderFrame( yaw, pitch );
		res.writeHead( 200, { 'Content-Type': 'application/octet-stream' } );
		res.end( rgba );

	} else if ( url.pathname === '/threejs' ) {

		res.writeHead( 200, { 'Content-Type': 'text/html' } );
		res.end( threeBenchHtml );

	} else if ( url.pathname === '/threejs-suite' ) {

		res.writeHead( 200, { 'Content-Type': 'text/html' } );
		res.end( threeSuiteHtml );

	} else if ( url.pathname.startsWith( '/src/' ) ) {

		const filePath = path.join( process.cwd(), url.pathname );
		if ( fs.existsSync( filePath ) ) {

			res.writeHead( 200, { 'Content-Type': 'application/javascript' } );
			res.end( fs.readFileSync( filePath ) );

		} else {

			res.writeHead( 404 );
			res.end( 'Not found' );

		}

	} else {

		res.writeHead( 200, { 'Content-Type': 'text/html' } );
		res.end( html );

	}

} );

server.listen( 4444, () => {

	console.log( 'FourJS frontend running at http://localhost:4444' );

} );
