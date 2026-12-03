import {
	ACESFilmicToneMapping,
	Box3,
	Color,
	DirectionalLight,
	GPUTimer,
	GridHelper,
	HemisphereLight,
	MathUtils,
	PCFShadowMap,
	PCFSoftShadowMap,
	PerspectiveCamera,
	PointLight,
	Scene,
	SRGBColorSpace,
	Vector3,
	WebGPURenderer
} from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ---------------------------------------------------------------------------
// Config and DOM
// ---------------------------------------------------------------------------

const QUALITY = {
	performance: { label: 'Performance', ratio: 1, shadows: false, shadowSize: 512, anisotropy: 1, foliage: false, aa: false },
	balanced: { label: 'Balanced', ratio: 1.5, shadows: true, shadowSize: 1024, anisotropy: 4, foliage: true, aa: true },
	cinematic: { label: 'Cinematic', ratio: 2, shadows: true, shadowSize: 2048, anisotropy: 8, foliage: true, aa: true }
};

const MAP_KEYS = [
	'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap',
	'bumpMap', 'displacementMap', 'envMap', 'lightMap', 'clearcoatMap', 'clearcoatNormalMap',
	'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap',
	'thicknessMap', 'iridescenceMap', 'iridescenceThicknessMap', 'specularIntensityMap',
	'specularColorMap'
];

const canvas = document.querySelector('#view');
const loadingEl = document.querySelector('#loading');
const progressFill = document.querySelector('#progress-fill');
const progressText = document.querySelector('#progress-text');
const hudEl = document.querySelector('#hud');
const errorEl = document.querySelector('#error');
const errorText = document.querySelector('#error-text');
const backendBadge = document.querySelector('#backend-badge');
const qualityNote = document.querySelector('#quality-note');
const slider = document.querySelector('#time-slider');
const timeLabel = document.querySelector('#time-label');
const playButton = document.querySelector('#play-toggle');
const lightsButton = document.querySelector('#lights-toggle');

function stored(key, fallback) {
	try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}

function remember(key, value) {
	try { localStorage.setItem(key, value); } catch { /* storage disabled */ }
}

const initialQuality = QUALITY[stored('fourjs-house-quality', 'balanced')] ? stored('fourjs-house-quality', 'balanced') : 'balanced';
const aaParam = new URLSearchParams(location.search).get('aa');
const antialias = aaParam === null ? QUALITY[initialQuality].aa : aaParam !== '0';

// ---------------------------------------------------------------------------
// Renderer, scene, lights
// ---------------------------------------------------------------------------

const renderer = new WebGPURenderer({ canvas, antialias, alpha: false });
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.type = PCFSoftShadowMap; // r188 falls back to PCF; actual value is reported in the HUD.

const scene = new Scene();
scene.background = new Color(0x0b1224);

const camera = new PerspectiveCamera(55, 1, 0.05, 4000);
camera.position.set(9, 6, 11);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.enablePan = true;
controls.enableZoom = true;
controls.minDistance = 0.05;
controls.maxDistance = 3000;
controls.maxPolarAngle = Math.PI * 0.999;

const sun = new DirectionalLight(0xfff0d4, 2.5);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);

const hemi = new HemisphereLight(0xbfd9ff, 0x4a4034, 0.9);
scene.add(hemi);

const interiorLights = [];
for (let i = 0; i < 3; i++) {
	const light = new PointLight(0xffc98a, 0.5, 18, 2);
	light.userData.origin = new Vector3();
	scene.add(light);
	interiorLights.push(light);
}

const grid = new GridHelper(10, 20, 0x5a7a96, 0x2b3b4c);
grid.material.transparent = true;
grid.material.opacity = 0.35;
grid.visible = false;
scene.add(grid);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
	quality: initialQuality,
	view: 'exterior',
	hour: 14,
	cycle: false,
	moveLights: false,
	model: null,
	center: new Vector3(),
	size: new Vector3(1, 1, 1),
	radius: 1,
	presets: {},
	tween: null,
	textures: new Set(),
	foliage: [],
	lamps: new Set(),
	lightCount: 0,
	visibleObjects: 0,
	gpuMs: null,
	gpuTiming: false,
	gpuFirstQuery: 0,
	cpuMs: 0,
	fps: 0,
	frames: 0,
	fpsMark: 0,
	lastFrame: 0,
	statsMark: 0,
	loaded: false,
	antialias,
	shadowType: 'starting'
};

const colorDay = new Color(0xa9cbe8);
const colorNight = new Color(0x070b16);
const colorDawn = new Color(0xe8a06a);
const colorSunDay = new Color(0xfff4e0);
const colorSunLow = new Color(0xffab6b);
const sunDir = new Vector3();
const tmpBox = new Box3();
const tmpVec = new Vector3();

// ---------------------------------------------------------------------------
// Engine feature panel (no claims about features this path does not use)
// ---------------------------------------------------------------------------

const FEATURES = [
	['Frustum culling', 'active', 'Three.js per-object frustum culling, enabled by default for GLB meshes.'],
	['LOD', 'native', 'Native wgpu benchmark has LOD buckets; the GLB has no LOD nodes and no LOD switching here.'],
	['Meshlets / material batching', 'native', 'GPU-driven meshlet cull and material buckets exist only in the native wgpu path.'],
	['CSM (3 cascades)', 'native', 'This browser path uses one directional shadow map, not cascades.'],
	['Clustered lights', 'native', 'Light clustering is not wired into the WebGPURenderer path used here.'],
	['TAA / temporal upscaling', 'native', 'V0.11 native benchmark only; no temporal pass in this demo.'],
	['Dynamic resolution', 'manual', 'Quality buttons change pixel ratio; there is no adaptive resolution controller.'],
	['Occlusion culling', 'native', 'Hi-Z occlusion / meshlet culling is native-benchmark only.']
];

document.querySelector('#engine-body').innerHTML = FEATURES.map(([name, status, detail]) => {
	const label = status === 'active' ? 'ACTIVE' : status === 'native' ? 'NATIVE ONLY' : 'MANUAL';
	return `<div class="feature"><span class="feature-name">${name}</span><span class="tag ${status}">${label}</span><span class="feature-detail">${detail}</span></div>`;
}).join('');

// ---------------------------------------------------------------------------
// Model inspection
// ---------------------------------------------------------------------------

function materialsOf(object) {
	const list = Array.isArray(object.material) ? object.material : [object.material];
	return list.filter(Boolean);
}

function inspectModel(root) {
	root.traverse((object) => {
		if (object.isMesh || object.isLine || object.isPoints) {
			object.frustumCulled = true;
		}

		const label = `${object.name} ${object.material && object.material.name || ''}`.toLowerCase();
		if (/foliage|leaf|leaves|plant|grass|tree|bush|shrub|hedge/.test(label)) {
			state.foliage.push(object);
		}

		for (const material of materialsOf(object)) {
			for (const key of MAP_KEYS) {
				const texture = material[key];
				if (texture && texture.isTexture) state.textures.add(texture);
			}

			const glow = /lamp|light|bulb|led|emissive|pendant|sconce|glow/.test(label);
			const hasEmissive = material.emissive && material.emissive.r + material.emissive.g + material.emissive.b > 0.01;
			if ((glow || hasEmissive) && material.emissive !== undefined && material.emissiveIntensity !== undefined && !state.lamps.has(material)) {
				material.userData.baseEmissive = material.emissiveIntensity;
				if (glow && material.emissive.getHex() === 0) material.emissive.set(0xffc27a);
				state.lamps.add(material);
			}
		}
	});
}

function anchorFor(root, pattern) {
	tmpBox.makeEmpty();
	root.traverse((object) => {
		if (object.isMesh && pattern.test(object.name)) tmpBox.expandByObject(object);
	});
	if (tmpBox.isEmpty()) return null;
	return { center: tmpBox.getCenter(new Vector3()), size: tmpBox.getSize(new Vector3()) };
}

function buildPresets(root) {
	const { center, size } = state;
	const wide = Math.max(size.x, size.z, 0.1);
	const tall = Math.max(size.y, 0.1);
	// Frame the building, not the 60 m terrain — otherwise the house is a speck.
	const shell = anchorFor(root, /SHELL_|GLASS_/);
	const houseCenter = shell ? shell.center : center;
	const houseSize = shell ? shell.size : new Vector3(Math.min(size.x, 12), Math.min(size.y, 4), Math.min(size.z, 10));
	const houseWide = Math.max(houseSize.x, houseSize.z, 0.1);
	const houseTall = Math.max(houseSize.y, 0.1);
	const dist = houseWide * 0.9 + 4;

	state.presets.exterior = {
		pos: new Vector3(houseCenter.x + dist * 0.75, houseCenter.y + houseTall * 1.1 + 2, houseCenter.z + dist),
		target: new Vector3(houseCenter.x, houseCenter.y + houseTall * 0.35, houseCenter.z)
	};

	const interior = (anchor, fallbackPos, fallbackTarget) => {
		if (!anchor) return { pos: fallbackPos, target: fallbackTarget };
		const c = anchor.center;
		const s = anchor.size;
		return {
			pos: new Vector3(c.x, c.y + Math.max(s.y * 0.35, houseTall * 0.12), c.z + Math.max(s.z * 0.9, houseWide * 0.14)),
			target: new Vector3(c.x, c.y + s.y * 0.08, c.z)
		};
	};

	state.presets.living = interior(
		anchorFor(root, /living|lounge|sofa|couch|salon/i),
		new Vector3(houseCenter.x - houseWide * 0.24, houseCenter.y + houseTall * 0.5, houseCenter.z + houseSize.z * 0.22),
		new Vector3(houseCenter.x - houseWide * 0.24, houseCenter.y + houseTall * 0.2, houseCenter.z)
	);
	state.presets.bedroom = interior(
		anchorFor(root, /bedroom|bed|sleep/i),
		new Vector3(houseCenter.x + houseWide * 0.24, houseCenter.y + houseTall * 0.5, houseCenter.z - houseSize.z * 0.2),
		new Vector3(houseCenter.x + houseWide * 0.24, houseCenter.y + houseTall * 0.2, houseCenter.z)
	);
}

// ---------------------------------------------------------------------------
// Camera presets
// ---------------------------------------------------------------------------

function markButtons(selector, key, value) {
	for (const button of document.querySelectorAll(selector)) {
		button.classList.toggle('active', button.dataset[key] === value);
	}
}

function goTo(name, instant = false) {
	const preset = state.presets[name];
	state.view = name;
	markButtons('[data-view]', 'view', name);
	grid.visible = name === 'exterior' && state.loaded;
	if (!preset || !state.loaded) return;

	if (instant) {
		camera.position.copy(preset.pos);
		controls.target.copy(preset.target);
		controls.update();
		return;
	}

	controls.enableDamping = false;
	controls.update(); // flush any residual drag before the glide
	state.tween = {
		fromPos: camera.position.clone(),
		toPos: preset.pos.clone(),
		fromTarget: controls.target.clone(),
		toTarget: preset.target.clone(),
		t: 0
	};
}

function updateTween(dt) {
	const tween = state.tween;
	if (!tween) return;
	tween.t = Math.min(1, tween.t + dt / 0.85);
	const e = tween.t < 0.5 ? 4 * tween.t ** 3 : 1 - (-2 * tween.t + 2) ** 3 / 2;
	camera.position.lerpVectors(tween.fromPos, tween.toPos, e);
	controls.target.lerpVectors(tween.fromTarget, tween.toTarget, e);
	camera.lookAt(controls.target);
	if (tween.t >= 1) {
		state.tween = null;
		controls.enableDamping = true;
		controls.update();
	}
}

// ---------------------------------------------------------------------------
// Day / night and lights
// ---------------------------------------------------------------------------

function updateTimeUI() {
	slider.value = String(state.hour);
	const h = Math.floor(state.hour) % 24;
	const m = Math.floor((state.hour - Math.floor(state.hour)) * 60);
	timeLabel.value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function updateLighting() {
	const angle = (state.hour - 6) / 12 * Math.PI;
	const elevation = Math.sin(angle);
	const day = MathUtils.clamp((elevation + 0.12) / 0.9, 0, 1);
	const night = 1 - day;
	const golden = MathUtils.clamp(1 - Math.abs(elevation) / 0.55, 0, 1);

	sunDir.set(Math.cos(angle) * 0.9, Math.max(0.05, elevation), -0.55).normalize();
	sun.position.copy(state.center).addScaledVector(sunDir, state.radius * 4 + 3);
	sun.target.position.copy(state.center);
	sun.color.copy(colorSunDay).lerp(colorSunLow, golden * 0.85);
	sun.intensity = day * 3.1;

	hemi.intensity = 0.09 + day * 0.95;
	hemi.color.set(0xbfd9ff).lerp(colorDawn, golden * 0.35);

	scene.background.copy(colorNight).lerp(colorDay, day).lerp(colorDawn, golden * 0.18 * day);

	for (const light of interiorLights) {
		light.intensity = 0.35 + night * 2.6;
	}
	for (const material of state.lamps) {
		material.emissiveIntensity = (material.userData.baseEmissive ?? 1) * (0.12 + night * 3.4);
	}
}

function moveInteriorLights(elapsed) {
	const amp = MathUtils.clamp(state.radius * 0.12, 0.2, 2.5);
	interiorLights.forEach((light, i) => {
		light.position.set(
			light.userData.origin.x + Math.sin(elapsed * 0.55 + i * 2.1) * amp,
			light.userData.origin.y + Math.sin(elapsed * 0.4 + i) * amp * 0.25,
			light.userData.origin.z + Math.cos(elapsed * 0.45 + i * 1.7) * amp
		);
	});
}

// ---------------------------------------------------------------------------
// Quality
// ---------------------------------------------------------------------------

function resize() {
	const w = Math.max(1, window.innerWidth);
	const h = Math.max(1, window.innerHeight);
	camera.aspect = w / h;
	camera.updateProjectionMatrix();
	renderer.setSize(w, h, false);
}

function setAnisotropy(value) {
	for (const texture of state.textures) {
		if (texture.anisotropy !== value) {
			texture.anisotropy = value;
			texture.needsUpdate = true;
		}
	}
}

function applyQuality(name) {
	const q = QUALITY[name] || QUALITY.balanced;
	state.quality = QUALITY[name] ? name : 'balanced';
	markButtons('[data-quality]', 'quality', state.quality);

	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.ratio));
	resize();
	renderer.shadowMap.enabled = q.shadows;
	sun.castShadow = q.shadows;
	if (sun.shadow.mapSize.x !== q.shadowSize) {
		sun.shadow.mapSize.set(q.shadowSize, q.shadowSize);
		if (sun.shadow.map) {
			sun.shadow.map.dispose();
			sun.shadow.map = null;
		}
	}
	setAnisotropy(q.anisotropy);
	for (const object of state.foliage) object.visible = q.foliage && object.userData.baseVisible !== false;

	const aaMatches = (renderer.samples > 0) === q.aa;
	qualityNote.textContent = aaMatches
		? `MSAA ${q.aa ? 'on' : 'off'} · shadows ${q.shadows ? `${q.shadowSize}²` : 'off'} · anisotropy ${q.anisotropy}.`
		: `Saved: MSAA ${q.aa ? 'on' : 'off'}. Renderer MSAA is fixed at startup — reload to apply.`;
	remember('fourjs-house-quality', state.quality);
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

function countVisible() {
	let objects = 0;
	let lights = 0;
	scene.traverse((object) => {
		let node = object;
		while (node && node.visible) node = node.parent;
		if (node) return; // hidden somewhere up the chain
		if (object.isMesh || object.isLine || object.isPoints || object.isSprite) objects++;
		if (object.isLight) lights++;
	});
	return { objects, lights };
}

function textureBytes() {
	let bytes = 0;
	for (const texture of state.textures) {
		const image = texture.image || (texture.source && texture.source.data);
		const w = image && (image.width || image.videoWidth) || 0;
		const h = image && (image.height || image.videoHeight) || 0;
		bytes += w * h * 4; // RGBA8 estimate; excludes mipmaps and compression
	}
	return bytes;
}

function updateHud() {
	const info = renderer.info.render;
	const ratio = renderer.getPixelRatio();
	const shadow = renderer.shadowMap.enabled ? `${state.shadowType === PCFShadowMap ? 'PCF' : 'PCFSoft'} ${sun.shadow.mapSize.x}²` : 'off';
	const gpu = state.gpuTiming
		? state.gpuMs === null ? 'waiting' : `${state.gpuMs.toFixed(2)} ms`
		: 'n/a (no query)';
	const lines = [
		`FPS             ${state.fps ? state.fps.toFixed(1) : '—'}`,
		`CPU frame       ${state.cpuMs.toFixed(2)} ms`,
		`GPU frame       ${gpu}`,
		`Draw calls      ${info.drawCalls}`,
		`Triangles       ${info.triangles.toLocaleString()}`,
		`Visible objs    ${state.visibleObjects}`,
		`Resolution      ${canvas.width} x ${canvas.height}`,
		`Pixel ratio     ${ratio.toFixed(2)} (device ${(window.devicePixelRatio || 1).toFixed(2)})`,
		`Lights          ${state.lightCount}`,
		`Texture VRAM    ${(textureBytes() / 1048576).toFixed(1)} MiB est. RGBA8`,
		`Quality         ${QUALITY[state.quality].label}${(renderer.samples > 0) === QUALITY[state.quality].aa ? '' : ' (AA pending)'}`,
		`Time of day     ${timeLabel.value}`,
		`Backend         ${backendBadge.textContent}`,
		`Shadows         ${shadow}`
	];
	hudEl.textContent = lines.join('\n');
}

// ---------------------------------------------------------------------------
// Loading and errors
// ---------------------------------------------------------------------------

function fail(message) {
	loadingEl.hidden = true;
	errorText.textContent = message;
	errorEl.hidden = false;
}

function onLoaded(gltf) {
	state.model = gltf.scene;
	state.model.traverse((object) => {
		if (object.isMesh || object.isLine || object.isPoints) object.frustumCulled = true;
	});
	scene.add(state.model);

	tmpBox.setFromObject(state.model);
	tmpBox.getCenter(tmpVec);
	state.model.position.sub(tmpVec);
	state.model.updateMatrixWorld(true);

	tmpBox.setFromObject(state.model);
	tmpBox.getSize(state.size);
	state.center.copy(tmpBox.getCenter(new Vector3()));
	state.radius = Math.max(0.1, state.size.length() * 0.5);

	inspectModel(state.model);
	state.foliage.forEach((object) => { object.userData.baseVisible = object.visible; });

	const extent = Math.max(state.size.x, state.size.z, 1) * 1.8;
	grid.scale.setScalar(extent / 10);
	grid.position.set(state.center.x, tmpBox.min.y - 0.01, state.center.z);
	grid.visible = state.view === 'exterior';

	const near = Math.max(0.05, state.radius * 0.002);
	const far = Math.max(100, state.radius * 12);
	camera.near = near;
	camera.far = far;
	camera.updateProjectionMatrix();

	const shadowExtent = state.radius * 1.5;
	sun.shadow.camera.left = -shadowExtent;
	sun.shadow.camera.right = shadowExtent;
	sun.shadow.camera.top = shadowExtent;
	sun.shadow.camera.bottom = -shadowExtent;
	sun.shadow.camera.near = Math.max(0.05, state.radius * 0.01);
	sun.shadow.camera.far = state.radius * 10 + 10;
	sun.shadow.camera.updateProjectionMatrix();

	interiorLights.forEach((light, i) => {
		light.userData.origin.set(
			state.center.x + (i - 1) * state.size.x * 0.24,
			tmpBox.min.y + state.size.y * 0.65,
			state.center.z + (i % 2 ? -0.2 : 0.2) * state.size.z
		);
		light.distance = Math.max(4, state.radius * 3);
		light.position.copy(light.userData.origin);
	});

	buildPresets(state.model);
	state.loaded = true;
	updateLighting();
	goTo(state.view, true);
	loadingEl.hidden = true;
}

const loader = new GLTFLoader();
loader.load(
	'./assets/house.glb',
	onLoaded,
	(event) => {
		if (event.lengthComputable) {
			const pct = Math.min(100, event.loaded / event.total * 100);
			progressFill.style.width = `${pct.toFixed(1)}%`;
			progressText.textContent = `${pct.toFixed(0)}% · ${(event.loaded / 1048576).toFixed(1)} MiB`;
		} else {
			progressFill.style.width = '70%';
			progressText.textContent = `${(event.loaded / 1048576).toFixed(1)} MiB received`;
		}
	},
	(err) => fail(`house.glb could not be loaded: ${err && err.message ? err.message : err}`)
);

// ---------------------------------------------------------------------------
// UI events
// ---------------------------------------------------------------------------

for (const button of document.querySelectorAll('[data-view]')) {
	button.addEventListener('click', () => {
		const name = button.dataset.view;
		if (state.tween) {
			state.tween = null;
			controls.enableDamping = true;
		}
		goTo(name);
	});
}
for (const button of document.querySelectorAll('[data-quality]')) {
	button.addEventListener('click', () => applyQuality(button.dataset.quality));
}

slider.addEventListener('input', () => {
	state.hour = MathUtils.clamp(parseFloat(slider.value) || 0, 0, 24);
	state.cycle = false;
	playButton.setAttribute('aria-pressed', 'false');
	playButton.textContent = '▶ Play cycle';
	updateTimeUI();
	updateLighting();
});

playButton.addEventListener('click', () => {
	state.cycle = !state.cycle;
	playButton.setAttribute('aria-pressed', String(state.cycle));
	playButton.textContent = state.cycle ? '❚❚ Pause cycle' : '▶ Play cycle';
});

lightsButton.addEventListener('click', () => {
	state.moveLights = !state.moveLights;
	lightsButton.setAttribute('aria-pressed', String(state.moveLights));
	lightsButton.textContent = `Move lights: ${state.moveLights ? 'on' : 'off'}`;
});

controls.addEventListener('start', () => {
	if (state.tween) {
		state.tween = null;
		controls.enableDamping = true;
	}
});

window.addEventListener('resize', resize);

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------

let gpuTimer = null;

async function start() {
	try {
		await renderer.init();
	} catch (err) {
		fail(`Renderer initialisation failed: ${err && err.message ? err.message : err}`);
		return;
	}

	backendBadge.textContent = renderer.backend.isWebGPUBackend ? 'WebGPU (browser API)' : 'WebGL2 fallback';
	applyQuality(state.quality);
	updateTimeUI();
	updateLighting();
	resize();

	if (typeof GPUTimer === 'function' && renderer.backend.hasTimestamp === true) {
		try {
			gpuTimer = new GPUTimer(renderer);
			state.gpuTiming = true;
		} catch {
			gpuTimer = null;
		}
	}

	state.lastFrame = performance.now();
	state.fpsMark = state.lastFrame;
	renderer.setAnimationLoop(frame);
}

function frame(now) {
	const t0 = performance.now();
	const dt = Math.min(0.1, Math.max(0, (now - state.lastFrame) / 1000));
	state.lastFrame = now;

	if (state.cycle) {
		state.hour = (state.hour + dt * 0.9) % 24;
		updateTimeUI();
		updateLighting();
	}

	updateTween(dt);
	if (state.moveLights) moveInteriorLights(now / 1000);
	if (!state.tween) controls.update();

	if (gpuTimer) {
		try {
			gpuTimer.begin();
			renderer.render(scene, camera);
			if (!state.gpuFirstQuery) state.gpuFirstQuery = now;
			gpuTimer.end().then((result) => {
				if (!state.gpuTiming) return;
				state.gpuMs = result && Number.isFinite(result.delta) ? result.delta : null;
			}).catch(() => {
				state.gpuTiming = false;
				gpuTimer = null;
				state.gpuMs = null;
			});
		} catch {
			renderer.render(scene, camera);
		}
		if (state.gpuMs === null && now - state.gpuFirstQuery > 5000) {
			state.gpuTiming = false;
			gpuTimer = null;
		}
	} else {
		renderer.render(scene, camera);
	}

	const cpu = performance.now() - t0;
	state.cpuMs = state.cpuMs ? state.cpuMs * 0.9 + cpu * 0.1 : cpu;
	state.frames++;
	if (now - state.fpsMark >= 500) {
		state.fps = state.frames * 1000 / (now - state.fpsMark);
		state.frames = 0;
		state.fpsMark = now;
	}
	if (state.shadowType === 'starting') state.shadowType = renderer.shadowMap.type;
	if (now - state.statsMark >= 250) {
		state.statsMark = now;
		const counts = countVisible();
		state.visibleObjects = counts.objects;
		state.lightCount = counts.lights;
		updateHud();
	}
}

start();
