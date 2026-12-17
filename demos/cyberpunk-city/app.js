import * as THREE from 'three/webgpu';
import { emissive, mrt, output, pass, renderOutput, uniform, vec4, velocity } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { DRACOLoader, DRACO_GLTF_CONFIG } from 'three/addons/loaders/DRACOLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const DURATION = 60.0;
const TEST_RANGES = [ [ 0, 10 ], [ 10, 20 ], [ 20, 32 ], [ 32, 45 ], [ 45, 60 ] ];
const { gsap } = window;

const canvas = document.getElementById( 'view' );
const hudEl = document.getElementById( 'hud' );
const loadingEl = document.getElementById( 'loading' );

// ---------------------------------------------------------------------------
// Renderer & Scene
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGPURenderer( {
	canvas,
	antialias: true,
	powerPreference: 'high-performance'
} );
renderer.setPixelRatio( Math.min( window.devicePixelRatio || 1, 1.5 ) );
renderer.setSize( window.innerWidth, window.innerHeight, false );
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setClearColor( 0x9abfd4, 1 );

const scene = new THREE.Scene();
scene.background = new THREE.Color( 0x9abfd4 );
scene.fog = new THREE.FogExp2( 0x9abfd4, 0.00115 );
scene.environmentIntensity = 0.42;

let renderPipeline = null;
let cityEnvironment = null;
const focusDistance = uniform( 18 );
const focalLength = uniform( 44 );
const bokehScale = uniform( 1.6 );
const motionBlurAmount = uniform( 0.1 );

const camera = new THREE.PerspectiveCamera( 52, window.innerWidth / window.innerHeight, 0.2, 400 );
camera.position.set( 0, 28, 70 );

window.addEventListener( 'resize', () => {
	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize( window.innerWidth, window.innerHeight, false );
} );

// ---------------------------------------------------------------------------
// Lighting (Daylight Key, Soft Sky Fill, and Restrained Neon Accents)
// ---------------------------------------------------------------------------
const hemi = new THREE.HemisphereLight( 0xd8efff, 0x59636a, 1.7 );
scene.add( hemi );

const sunLight = new THREE.DirectionalLight( 0xfff1d7, 3.2 );
sunLight.position.set( - 45, 90, 35 );
sunLight.castShadow = true;
sunLight.shadow.mapSize.set( 2048, 2048 );
sunLight.shadow.camera.near = 5;
sunLight.shadow.camera.far = 220;
sunLight.shadow.camera.left = - 90;
sunLight.shadow.camera.right = 90;
sunLight.shadow.camera.top = 90;
sunLight.shadow.camera.bottom = - 90;
sunLight.shadow.bias = - 0.00015;
scene.add( sunLight );

const fillLight = new THREE.DirectionalLight( 0xb5d8ef, 1.0 );
fillLight.position.set( 40, 45, - 35 );
scene.add( fillLight );

const neonCyanLight = new THREE.PointLight( 0x00d9ef, 1.2, 45, 1.8 );
neonCyanLight.position.set( - 10, 8, 12 );
scene.add( neonCyanLight );

const neonMagentaLight = new THREE.PointLight( 0xff8a42, 0.65, 35, 1.8 );
neonMagentaLight.position.set( 10, 8, - 14 );
scene.add( neonMagentaLight );

const actionLight = new THREE.PointLight( 0xffaa00, 0, 28, 1.5 );
actionLight.position.set( 0, 3, 0 );
scene.add( actionLight );

const textureLoader = new THREE.TextureLoader();
const pbrSets = {};
const concreteMat = new THREE.MeshStandardMaterial( { color: 0xc7c4bd, roughness: 0.82, metalness: 0.02 } );
const brickMat = new THREE.MeshStandardMaterial( { color: 0xd6d0c6, roughness: 0.82, metalness: 0.01 } );
const steelMat = new THREE.MeshStandardMaterial( { color: 0x89949a, roughness: 0.46, metalness: 0.52 } );
const glassMat = new THREE.MeshPhysicalMaterial( { color: 0x6894a7, metalness: 0.62, roughness: 0.17, clearcoat: 0.48, clearcoatRoughness: 0.22 } );
const facadeMaterials = [ brickMat, concreteMat, steelMat ];

async function loadPbrSet( id ) {
	const root = `./assets/pbr/${ id }`;
	const [ diffuse, normal, roughness ] = await Promise.all( [
		textureLoader.loadAsync( `${ root }/diffuse.jpg` ),
		textureLoader.loadAsync( `${ root }/normal_gl.png` ),
		textureLoader.loadAsync( `${ root }/roughness.jpg` )
	] );
	diffuse.colorSpace = THREE.SRGBColorSpace;
	for ( const texture of [ diffuse, normal, roughness ] ) {
		texture.wrapS = THREE.RepeatWrapping;
		texture.wrapT = THREE.RepeatWrapping;
		texture.anisotropy = 8;
	}
	return { diffuse, normal, roughness };
}

function usePbrSet( material, maps, repeatX, repeatY ) {
	for ( const key of [ 'diffuse', 'normal', 'roughness' ] ) {
		const texture = maps[ key ].clone();
		texture.repeat.set( repeatX, repeatY );
		texture.needsUpdate = true;
		if ( key === 'diffuse' ) material.map = texture;
		else if ( key === 'normal' ) material.normalMap = texture;
		else material.roughnessMap = texture;
	}
	material.normalScale.set( 0.7, 0.7 );
	material.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Ground & Wet Cyberpunk Street
// ---------------------------------------------------------------------------
const groundGeo = new THREE.PlaneGeometry( 320, 320 );
const groundMat = new THREE.MeshStandardMaterial( { color: 0xc4c3bd, roughness: 0.92, metalness: 0.01 } );
const ground = new THREE.Mesh( groundGeo, groundMat );
ground.rotation.x = - Math.PI / 2;
ground.receiveShadow = true;
scene.add( ground );

// Main avenue asphalt
const roadGeo = new THREE.PlaneGeometry( 18, 260 );
const roadMat = new THREE.MeshStandardMaterial( {
	color: 0xb8b8b3,
	roughness: 0.78,
	metalness: 0.02
} );
const road = new THREE.Mesh( roadGeo, roadMat );
road.rotation.x = - Math.PI / 2;
road.position.y = 0.02;
road.receiveShadow = true;
scene.add( road );
groundMat.color.setHex( 0x8d8e89 );
roadMat.color.setHex( 0x9a9a95 );

// Painted lane guides with restrained future-city light accents.
const stripMatCyan = new THREE.MeshStandardMaterial( { color: 0xffffff, emissive: 0x00aabe, emissiveIntensity: 0.45, roughness: 0.35 } );
const stripMatPink = new THREE.MeshStandardMaterial( { color: 0xffffff, emissive: 0xff8e24, emissiveIntensity: 0.25, roughness: 0.4 } );
for ( let z = - 120; z <= 120; z += 8 ) {
	const dash = new THREE.Mesh( new THREE.PlaneGeometry( 0.16, 3.0 ), stripMatPink );
	dash.rotation.x = - Math.PI / 2;
	dash.position.set( 0, 0.04, z );
	scene.add( dash );
}
for ( const side of [ - 8.6, 8.6 ] ) {
	const edge = new THREE.Mesh( new THREE.PlaneGeometry( 0.12, 260 ), stripMatCyan );
	edge.rotation.x = - Math.PI / 2;
	edge.position.set( side, 0.04, 0 );
	scene.add( edge );
}

// Elevated Overpass
const overpassMat = new THREE.MeshStandardMaterial( { color: 0xb1b7b7, roughness: 0.68, metalness: 0.24 } );
const overpass = new THREE.Mesh( new THREE.BoxGeometry( 90, 1.2, 8 ), overpassMat );
overpass.position.set( 0, 7.5, - 26 );
overpass.castShadow = true;
overpass.receiveShadow = true;
scene.add( overpass );

const overpassRail = new THREE.Mesh( new THREE.BoxGeometry( 90, 0.16, 0.16 ), stripMatCyan );
overpassRail.position.set( 0, 8.2, - 22.1 );
scene.add( overpassRail );

// ---------------------------------------------------------------------------
// Dense facade blocks use real brick, concrete, and corrugated-steel PBR maps.
// ---------------------------------------------------------------------------
const neonColors = [ 0x00b9d2, 0xf39838, 0x3d80a6, 0xffffff ];

const cityGroup = new THREE.Group();
scene.add( cityGroup );

let seed = 1337;
function rand() {
	seed = ( seed * 16807 ) % 2147483647;
	return ( seed - 1 ) / 2147483646;
}

const holoSigns = [];
const windowMatrices = [];
const floorBandMatrices = [];
const facadeDummy = new THREE.Object3D();

for ( let i = 0; i < 64; i ++ ) {
	const side = i % 2 === 0 ? - 1 : 1;
	const x = side * ( 15 + rand() * 52 );
	const z = - 115 + rand() * 230;
	const w = 7 + rand() * 11;
	const d = 7 + rand() * 11;
	const h = 18 + rand() * 58;

	const bMat = facadeMaterials[ Math.floor( rand() * facadeMaterials.length ) ];
	const bMesh = new THREE.Mesh( new THREE.BoxGeometry( w, h, d ), bMat );
	bMesh.position.set( x, h / 2, z );
	bMesh.castShadow = true;
	bMesh.receiveShadow = true;
	cityGroup.add( bMesh );
	const streetFaceX = x - side * w / 2;
	const floorCount = Math.floor( ( h - 3 ) / 4.2 );
	const columns = Math.max( 2, Math.floor( d / 3.2 ) );
	for ( let floor = 0; floor < floorCount; floor ++ ) {
		const y = 2.8 + floor * 4.2;
		facadeDummy.position.set( x, y + 1.95, z );
		facadeDummy.rotation.set( 0, 0, 0 );
		facadeDummy.scale.set( w + 0.22, 0.14, d + 0.22 );
		facadeDummy.updateMatrix();
		floorBandMatrices.push( facadeDummy.matrix.clone() );
		for ( let col = 0; col < columns; col ++ ) {
			const wz = z - d / 2 + 1.7 + col * ( d - 3.4 ) / Math.max( 1, columns - 1 );
			facadeDummy.position.set( streetFaceX + side * 0.09, y, wz );
			facadeDummy.rotation.set( 0, - side * Math.PI / 2, 0 );
			facadeDummy.scale.set( 1, 1, 1 );
			facadeDummy.updateMatrix();
			windowMatrices.push( facadeDummy.matrix.clone() );
		}
	}

	// Architectural setback upper tier for realism
	if ( h > 30 ) {
		const tierH = h * 0.28;
		const tier = new THREE.Mesh( new THREE.BoxGeometry( w * 0.72, tierH, d * 0.72 ), bMat );
		tier.position.set( x, h + tierH / 2, z );
		tier.castShadow = true;
		cityGroup.add( tier );
	}

	// Neon vertical strip
	const col = neonColors[ Math.floor( rand() * neonColors.length ) ];
	const strip = new THREE.Mesh(
		new THREE.BoxGeometry( 0.12, h * 0.92, 0.12 ),
		new THREE.MeshStandardMaterial( { color: 0xffffff, emissive: col, emissiveIntensity: 0.45, roughness: 0.35 } )
	);
	strip.position.set( x - side * ( w / 2 + 0.05 ), h * 0.48, z + ( rand() - 0.5 ) * d * 0.6 );
	cityGroup.add( strip );

	// Rooftop beacon
	if ( h > 42 ) {
		const antenna = new THREE.Mesh(
			new THREE.CylinderGeometry( 0.06, 0.1, 7, 12 ),
			new THREE.MeshStandardMaterial( { color: 0xffffff, emissive: col, emissiveIntensity: 0.4, roughness: 0.35 } )
		);
		antenna.position.set( x, h + 4, z );
		cityGroup.add( antenna );
	}

	// Holographic billboard on street-facing buildings
	if ( Math.abs( x ) < 30 && rand() > 0.45 ) {
		const holoMat = new THREE.MeshBasicMaterial( {
			color: col,
			transparent: true,
			opacity: 0.65,
			side: THREE.DoubleSide
		} );
		const holo = new THREE.Mesh( new THREE.PlaneGeometry( 5.5, 2.8 ), holoMat );
		holo.position.set( x - side * ( w / 2 + 1.2 ), 10 + rand() * 16, z );
		holo.rotation.y = side * Math.PI / 2;
		cityGroup.add( holo );
		holoSigns.push( holo );
	}
}

const windowInstances = new THREE.InstancedMesh( new THREE.BoxGeometry( 2.0, 2.3, 0.1 ), glassMat, windowMatrices.length );
for ( let i = 0; i < windowMatrices.length; i ++ ) windowInstances.setMatrixAt( i, windowMatrices[ i ] );
windowInstances.castShadow = false;
windowInstances.receiveShadow = true;
cityGroup.add( windowInstances );

const floorBands = new THREE.InstancedMesh( new THREE.BoxGeometry( 1, 1, 1 ), concreteMat, floorBandMatrices.length );
for ( let i = 0; i < floorBandMatrices.length; i ++ ) floorBands.setMatrixAt( i, floorBandMatrices[ i ] );
floorBands.castShadow = true;
floorBands.receiveShadow = true;
cityGroup.add( floorBands );

async function initPbrCity() {
	const [ asphalt, brick, concrete, corrugated ] = await Promise.all( [
		loadPbrSet( 'asphalt_02' ),
		loadPbrSet( 'brick_wall_001' ),
		loadPbrSet( 'concrete_floor_worn_001' ),
		loadPbrSet( 'corrugated_iron_02' )
	] );
	pbrSets.asphalt = asphalt;
	pbrSets.brick = brick;
	pbrSets.concrete = concrete;
	pbrSets.corrugated = corrugated;
	usePbrSet( groundMat, asphalt, 46, 46 );
	usePbrSet( roadMat, asphalt, 4, 68 );
	usePbrSet( brickMat, brick, 2.5, 10 );
	usePbrSet( concreteMat, concrete, 3, 10 );
	usePbrSet( steelMat, corrugated, 3, 9 );
}

async function initDayEnvironment() {
	cityEnvironment = await new HDRLoader().loadAsync( './assets/hdri/kloppenheim_06_puresky_1k.hdr' );
	cityEnvironment.mapping = THREE.EquirectangularReflectionMapping;
	scene.environment = cityEnvironment;
	scene.background = cityEnvironment;
	scene.backgroundIntensity = 0.72;
	scene.environmentIntensity = 0.38;
}

function initRenderPipeline() {
	renderPipeline = new THREE.RenderPipeline( renderer );
	renderPipeline.outputColorTransform = false;

	const scenePass = pass( scene, camera );
	scenePass.setMRT( mrt( {
		output,
		emissive: vec4( emissive, output.a ),
		velocity
	} ) );
	const colorNode = scenePass.getTextureNode();
	const emissiveNode = scenePass.getTextureNode( 'emissive' );
	const velocityNode = scenePass.getTextureNode( 'velocity' ).mul( motionBlurAmount );
	const bloomNode = bloom( emissiveNode, 1.15, 0.42 );
	const toneMappedOutput = renderOutput( colorNode.add( bloomNode ) );
	const dofNode = dof( toneMappedOutput, scenePass.getViewZNode(), focusDistance, focalLength, bokehScale );
	renderPipeline.outputNode = fxaa( motionBlur( dofNode, velocityNode, 12 ) );
}

const heroCar = new THREE.Group();
scene.add( heroCar );
const trafficCars = [];

// ---------------------------------------------------------------------------
// Searchlights
// ---------------------------------------------------------------------------
const searchlights = [];
for ( let i = 0; i < 4; i ++ ) {
	const coneGeo = new THREE.ConeGeometry( 6, 55, 16, 1, true );
	coneGeo.translate( 0, - 27.5, 0 );
	const coneMat = new THREE.MeshBasicMaterial( {
		color: i % 2 === 0 ? 0x00f0ff : 0xff007f,
		transparent: true,
		opacity: 0.08,
		side: THREE.DoubleSide,
		depthWrite: false
	} );
	const cone = new THREE.Mesh( coneGeo, coneMat );
	cone.position.set( ( i - 1.5 ) * 18, 0, - 20 + ( i % 2 ) * 30 );
	cone.rotation.x = Math.PI;
	scene.add( cone );
	searchlights.push( cone );
}

// ---------------------------------------------------------------------------
// Rain Particles
// ---------------------------------------------------------------------------
const rainCount = 1500;
const rainPositions = new Float32Array( rainCount * 3 );
for ( let i = 0; i < rainCount; i ++ ) {
	rainPositions[ i * 3 ] = ( rand() - 0.5 ) * 90;
	rainPositions[ i * 3 + 1 ] = rand() * 55;
	rainPositions[ i * 3 + 2 ] = ( rand() - 0.5 ) * 120;
}
const rainGeo = new THREE.BufferGeometry();
rainGeo.setAttribute( 'position', new THREE.BufferAttribute( rainPositions, 3 ) );
const rainMat = new THREE.PointsMaterial( {
	color: 0x88ddff,
	size: 0.18,
	transparent: true,
	opacity: 0.55
} );
const rain = new THREE.Points( rainGeo, rainMat );
rain.visible = false;
scene.add( rain );
for ( const searchlight of searchlights ) searchlight.visible = false;

// ---------------------------------------------------------------------------
// Action Sparks
// ---------------------------------------------------------------------------
const sparkCount = 120;
const sparkPos = new Float32Array( sparkCount * 3 );
const sparkVel = [];
for ( let i = 0; i < sparkCount; i ++ ) {
	sparkVel.push( new THREE.Vector3( ( rand() - 0.5 ) * 14, rand() * 10 + 2, ( rand() - 0.5 ) * 14 ) );
}
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute( 'position', new THREE.BufferAttribute( sparkPos, 3 ) );
const sparkMat = new THREE.PointsMaterial( { color: 0xffaa22, size: 0.28, transparent: true, opacity: 0.0 } );
const sparks = new THREE.Points( sparkGeo, sparkMat );
scene.add( sparks );

// Layered fireball, expanding shock ring, smoke and sparks. Emissive layers feed bloom.
const explosionGroup = new THREE.Group();
const fireball = new THREE.Mesh( new THREE.SphereGeometry( 1, 32, 20 ), new THREE.MeshStandardMaterial( {
	color: 0xff8a24, emissive: 0xff4b08, emissiveIntensity: 4.0, roughness: 0.35,
	transparent: true, opacity: 0, depthWrite: false
} ) );
fireball.scale.set( 1.1, 0.82, 1.1 );
explosionGroup.add( fireball );
const fireballCore = new THREE.Mesh( new THREE.SphereGeometry( 0.52, 24, 16 ), new THREE.MeshStandardMaterial( {
	color: 0xffe9a0, emissive: 0xffba30, emissiveIntensity: 5.0, roughness: 0.25,
	transparent: true, opacity: 0, depthWrite: false
} ) );
explosionGroup.add( fireballCore );
const shockRing = new THREE.Mesh( new THREE.TorusGeometry( 1, 0.075, 10, 64 ), new THREE.MeshStandardMaterial( {
	color: 0xffbb4c, emissive: 0xff6814, emissiveIntensity: 2.2, roughness: 0.4,
	transparent: true, opacity: 0, depthWrite: false
} ) );
shockRing.rotation.x = Math.PI / 2;
explosionGroup.add( shockRing );
const smokeCount = 42;
const smokePositions = new Float32Array( smokeCount * 3 );
const smokeSeeds = Array.from( { length: smokeCount }, () => new THREE.Vector3( ( rand() - 0.5 ) * 3.2, rand() * 4.5, ( rand() - 0.5 ) * 3.2 ) );
const smokeGeometry = new THREE.BufferGeometry();
smokeGeometry.setAttribute( 'position', new THREE.BufferAttribute( smokePositions, 3 ) );
const smokeMaterial = new THREE.PointsMaterial( {
	color: 0x59666a, size: 1.25, sizeAttenuation: true, transparent: true, opacity: 0,
	depthWrite: false, blending: THREE.NormalBlending
} );
const smoke = new THREE.Points( smokeGeometry, smokeMaterial );
explosionGroup.add( smoke );
explosionGroup.visible = false;
scene.add( explosionGroup );

// ---------------------------------------------------------------------------
// Load Free GLB Assets (Characters & Vehicle)
// ---------------------------------------------------------------------------
const loader = new GLTFLoader();
loader.setDRACOLoader( new DRACOLoader().setDecoderPath( DRACO_GLTF_CONFIG ) );
let soldier = null;
let soldierMixer = null;
let soldierActions = {};
const soldierAnimationState = { action: null };

let robot = null;
let robotMixer = null;
let robotActions = {};
const robotAnimationState = { action: null };

let cyberTruck = null;

function loadGLB( url ) {
	return new Promise( ( resolve, reject ) => {
		loader.load( url, resolve, undefined, reject );
	} );
}

function playCharacterClip( actions, state, mixer, clipName, time ) {
	const action = actions[ clipName ];
	if ( ! action ) return;

	if ( state.action !== action ) {
		if ( state.action ) state.action.crossFadeTo( action, 0.28, true );
		else action.reset();
		action.setLoop( clipName === 'Death' ? THREE.LoopOnce : THREE.LoopRepeat, clipName === 'Death' ? 1 : Infinity );
		action.clampWhenFinished = clipName === 'Death';
		action.reset().play();
		state.action = action;
	}

	mixer.setTime( time );
}

async function initAssets() {
	const [ soldierGltf, robotGltf, truckGltf, carGltf ] = await Promise.all( [
		loadGLB( './assets/Soldier.glb' ),
		loadGLB( './assets/RobotExpressive.glb' ),
		loadGLB( './assets/CesiumMilkTruck.glb' ),
		loadGLB( '../../examples/models/gltf/ferrari.glb' )
	] );

	// 1. Cyber Soldier
	soldier = soldierGltf.scene;
	soldier.scale.setScalar( 1.15 );
	soldier.traverse( ( o ) => {
		if ( o.isMesh ) {
			o.castShadow = true;
			o.receiveShadow = true;
		}
	} );
	scene.add( soldier );
	soldierMixer = new THREE.AnimationMixer( soldier );
	for ( const clip of soldierGltf.animations ) {
		soldierActions[ clip.name ] = soldierMixer.clipAction( clip );
	}

	// 2. Cyber Mech / Enforcer (RobotExpressive)
	robot = robotGltf.scene;
	robot.scale.setScalar( 0.72 );
	robot.traverse( ( o ) => {
		if ( o.isMesh ) {
			o.castShadow = true;
			o.receiveShadow = true;
		}
	} );
	scene.add( robot );
	robotMixer = new THREE.AnimationMixer( robot );
	for ( const clip of robotGltf.animations ) {
		robotActions[ clip.name ] = robotMixer.clipAction( clip );
	}

	// 3. PBR sports-car instances provide the hero vehicle and moving traffic.
	const carColors = [ 0x0baec7, 0xd29346, 0x7a9aab, 0x7e8582, 0xd4d4d0, 0x52788c ];
	const heroModel = createFutureCar( carGltf.scene, carColors[ 0 ] );
	heroCar.add( heroModel );
	for ( let i = 0; i < 7; i ++ ) {
		const isHover = i >= 5;
		const car = createFutureCar( carGltf.scene, carColors[ i % carColors.length ], isHover );
		scene.add( car );
		trafficCars.push( {
			mesh: car,
			laneX: isHover ? ( i % 2 === 0 ? - 13 : 13 ) : ( i % 2 === 0 ? - 4.4 : 4.4 ),
			baseY: isHover ? 10 + ( i % 2 ) * 4 : 0,
			speed: ( isHover ? 12 : 10 + i * 1.4 ) * ( i % 2 === 0 ? 1 : - 1 ),
			offsetZ: ( - 96 + i * 29 )
		} );
	}

	// 4. Textured electric delivery truck remains as a recognizable city vehicle.
	cyberTruck = truckGltf.scene;
	cyberTruck.scale.setScalar( 0.95 );
	cyberTruck.traverse( ( o ) => {
		if ( o.isMesh ) {
			o.castShadow = true;
			o.receiveShadow = true;
		}
	} );
	const truckBeacon = new THREE.Mesh(
		new THREE.BoxGeometry( 1.2, 0.1, 0.16 ),
		new THREE.MeshStandardMaterial( { color: 0xffffff, emissive: 0x00b9d2, emissiveIntensity: 0.65, roughness: 0.35 } )
	);
	truckBeacon.position.set( 0, 2.7, 0.5 );
	cyberTruck.add( truckBeacon );
	scene.add( cyberTruck );
}

function createFutureCar( source, colorHex, isHover = false ) {
	const car = new THREE.Group();
	const model = source.clone( true );
	const initialBounds = new THREE.Box3().setFromObject( model );
	const initialSize = initialBounds.getSize( new THREE.Vector3() );
	if ( initialSize.x > initialSize.z ) model.rotation.y = Math.PI / 2;
	model.rotation.y += Math.PI;
	model.updateMatrixWorld( true );
	let bounds = new THREE.Box3().setFromObject( model );
	const size = bounds.getSize( new THREE.Vector3() );
	model.scale.setScalar( 4.8 / Math.max( size.x, size.z ) );
	model.updateMatrixWorld( true );
	bounds = new THREE.Box3().setFromObject( model );
	const center = bounds.getCenter( new THREE.Vector3() );
	model.position.set( - center.x, - bounds.min.y, - center.z );
	model.traverse( ( object ) => {
		if ( object.isMesh ) {
			object.castShadow = true;
			object.receiveShadow = true;
			object.material = Array.isArray( object.material ) ? object.material.map( ( material ) => material.clone() ) : object.material.clone();
			for ( const material of ( Array.isArray( object.material ) ? object.material : [ object.material ] ) ) {
				material.color.multiply( new THREE.Color( colorHex ) );
				if ( material.isMeshStandardMaterial ) material.metalness = Math.max( material.metalness, 0.38 );
			}
		}
	} );
	car.add( model );
	const underglow = new THREE.Mesh( new THREE.PlaneGeometry( 2.0, 4.0 ), new THREE.MeshStandardMaterial( {
		color: 0xffffff, emissive: colorHex, emissiveIntensity: 0.55,
		transparent: true, opacity: 0.32, depthWrite: false
	} ) );
	underglow.rotation.x = - Math.PI / 2;
	underglow.position.y = 0.22;
	car.add( underglow );
	car.userData.hoverHeight = isHover ? 10 : 0;
	return car;
}

// ---------------------------------------------------------------------------
// 60-Second Cinematic Choreography
// ---------------------------------------------------------------------------
const _camLook = new THREE.Vector3();
const cameraRig = { x: 0, y: 34, z: 68, tx: 0, ty: 10, tz: - 20, focus: 90 };
const cameraTimeline = gsap.timeline( { paused: true } );
cameraTimeline
	.to( cameraRig, { x: 0, y: 15, z: 5, tx: 0, ty: 1.5, tz: - 20, focus: 52, duration: 10, ease: 'sine.inOut' }, 0 )
	.to( cameraRig, { x: - 3.2, y: 1.8, z: - 32, tx: 0, ty: 1.1, tz: 107, focus: 8, duration: 10, ease: 'sine.inOut' }, 10 )
	.to( cameraRig, { x: - 14.5, y: 10, z: - 18.5, tx: - 19.5, ty: 9.1, tz: - 26, focus: 8, duration: 12, ease: 'sine.inOut' }, 20 )
	.to( cameraRig, { x: 0, y: 2.9, z: 21, tx: 0.5, ty: 1.5, tz: 10, focus: 11, duration: 6.5, ease: 'sine.inOut' }, 32 )
	.to( cameraRig, { x: 10, y: 2.9, z: 10, tx: 0.5, ty: 1.5, tz: 10, focus: 10, duration: 6.5, ease: 'sine.inOut' }, 38.5 )
	.to( cameraRig, { x: - 4, y: 3, z: 18, tx: 0, ty: 4, tz: 0, focus: 19, duration: 6.5, ease: 'sine.inOut' }, 45 )
	.to( cameraRig, { x: 8, y: 39, z: 70, tx: 0, ty: 12, tz: 0, focus: 80, duration: 8.5, ease: 'sine.inOut' }, 51.5 );

function updateSceneAtTime( t ) {
	const time = Math.max( 0, Math.min( DURATION, t ) );
	cameraTimeline.time( time, false );
	if ( soldierMixer ) soldierMixer.timeScale = 1;
	if ( robotMixer ) robotMixer.timeScale = 1;

	// Holograms pulse
	for ( let i = 0; i < holoSigns.length; i ++ ) {
		holoSigns[ i ].material.opacity = 0.45 + 0.25 * Math.sin( time * 4 + i );
	}

	// Traffic cars
	for ( const tc of trafficCars ) {
		const z = ( ( tc.offsetZ + tc.speed * time + 120 ) % 240 + 240 ) % 240 - 120;
		tc.mesh.position.set( tc.laneX, tc.baseY + ( tc.mesh.userData.hoverHeight ? Math.sin( time * 1.1 + tc.offsetZ ) * 0.18 : 0 ), z );
		tc.mesh.rotation.y = tc.speed >= 0 ? 0 : Math.PI;
	}

	// Armored CyberTruck cruising
	if ( cyberTruck ) {
		const tz = ( ( - 60 + time * 11 ) % 160 ) - 60;
		cyberTruck.position.set( - 4.5, 0, tz );
	}

	actionLight.intensity = 0;
	sparkMat.opacity = 0;
	explosionGroup.visible = false;

	// -----------------------------------------------------------------------
	// SHOT 1 (0 - 10s): Establishing Flyover
	// -----------------------------------------------------------------------
	if ( time < 10.0 ) {
		heroCar.position.set( 2.2, 0, - 30 + time * 8 );
		heroCar.rotation.y = 0;

		if ( soldier ) {
			soldier.position.set( - 2.5, 0, - 26 );
			soldier.rotation.y = 0;
			playCharacterClip( soldierActions, soldierAnimationState, soldierMixer, 'Idle', time );
		}
		if ( robot ) {
			robot.position.set( 6, 0, 10 );
			playCharacterClip( robotActions, robotAnimationState, robotMixer, 'Wave', time );
		}
		hudEl.textContent = `TEST 01 // DAYLIGHT PBR + HDR ENVIRONMENT  [${time.toFixed( 2 )}s]`;
	}
	// -----------------------------------------------------------------------
	// SHOT 2 (10 - 20s): Low-Angle Street Racer Chase
	// -----------------------------------------------------------------------
	else if ( time < 20.0 ) {
		const lt = time - 10.0;
		const carZ = - 25 + lt * 12;
		const weaveX = Math.sin( lt * 0.62 ) * 1.6;
		heroCar.position.set( weaveX, 0, carZ );
		heroCar.rotation.y = Math.cos( lt * 0.62 ) * 0.12;

		if ( soldier ) {
			soldier.position.set( - 7, 0, carZ - 35 + lt * 6 );
			playCharacterClip( soldierActions, soldierAnimationState, soldierMixer, 'Run', lt );
		}
		if ( robot ) {
			robot.position.set( 6 + Math.sin( lt * 0.35 ) * 0.45, 0, carZ - 22 + lt * 2.1 );
			playCharacterClip( robotActions, robotAnimationState, robotMixer, 'Running', lt );
		}
		hudEl.textContent = `TEST 02 // CAR HEADING + CHARACTER ROOT MOTION  [${time.toFixed( 2 )}s]`;
	}
	// -----------------------------------------------------------------------
	// SHOT 3 (20 - 32s): Overpass Rooftop Sprint & Pursuit
	// -----------------------------------------------------------------------
	else if ( time < 32.0 ) {
		const lt = time - 20.0;
		const sx = - 18 + lt * 3.2;
		if ( soldier ) {
			soldier.position.set( sx, 8.1, - 26 );
			soldier.rotation.y = Math.PI / 2;
			playCharacterClip( soldierActions, soldierAnimationState, soldierMixer, 'Walk', lt );
		}
		if ( robot ) {
			robot.position.set( sx - 5.5, 8.1, - 26 );
			robot.rotation.y = Math.PI / 2;
			playCharacterClip( robotActions, robotAnimationState, robotMixer, lt < 4 ? 'WalkJump' : 'Walking', lt );
		}
		heroCar.position.set( 3.5, 0, 15 );

		hudEl.textContent = `TEST 03 // SKINNED CLIPS + CAMERA FOCUS  [${time.toFixed( 2 )}s]`;
	}
	// -----------------------------------------------------------------------
	// SHOT 4 (32 - 45s): Street Showdown & Sparks
	// -----------------------------------------------------------------------
	else if ( time < 45.0 ) {
		const lt = time - 32.0;
		const burstT = lt;
		heroCar.position.set( - 3.5, 0, 6 );
		heroCar.rotation.y = 0.45;

		if ( soldier ) {
		soldier.position.set( - 5 + Math.min( burstT, 7 ) * 0.22, 0, 14 );
			soldier.rotation.y = Math.PI / 2;
			playCharacterClip( soldierActions, soldierAnimationState, soldierMixer, 'Run', burstT );
		}
		if ( robot ) {
			robot.position.set( 5 - Math.min( burstT, 3.5 ) * 1.25, 0, 14 - Math.min( burstT, 3.5 ) * 0.7 );
			robot.rotation.y = - Math.PI / 2;
			const robotClip = burstT < 1.0 ? 'Punch' : ( burstT < 2.4 ? 'Jump' : 'Death' );
			playCharacterClip( robotActions, robotAnimationState, robotMixer, robotClip, burstT );
		}

		// Timed impact: flash, expanding fireball, shockwave, smoke, then sparks.
		const fireOpacity = Math.max( 0, 1.0 - burstT / 1.25 );
		explosionGroup.visible = burstT < 2.65;
		explosionGroup.position.set( 0.5, 1.2, 10 );
		fireball.material.opacity = fireOpacity * 0.74;
		fireball.scale.set( 0.45 + burstT * 1.75, 0.38 + burstT * 1.2, 0.45 + burstT * 1.75 );
		fireballCore.material.opacity = Math.max( 0, 1.0 - burstT / 0.42 ) * 0.95;
		fireballCore.scale.setScalar( 0.35 + burstT * 0.8 );
		shockRing.material.opacity = Math.max( 0, 1.0 - burstT / 1.8 ) * 0.9;
		shockRing.scale.setScalar( 0.25 + burstT * 3.8 );
		smokeMaterial.opacity = Math.max( 0, 0.45 - burstT * 0.17 );
		const smokePositionsAttr = smokeGeometry.attributes.position;
		for ( let i = 0; i < smokeCount; i ++ ) {
			const seed = smokeSeeds[ i ];
			smokePositionsAttr.array[ i * 3 ] = seed.x * ( 0.45 + burstT * 0.65 );
			smokePositionsAttr.array[ i * 3 + 1 ] = seed.y * burstT * 0.78;
			smokePositionsAttr.array[ i * 3 + 2 ] = seed.z * ( 0.45 + burstT * 0.65 );
		}
		smokePositionsAttr.needsUpdate = true;
		sparkMat.opacity = Math.max( 0, 1.0 - burstT * 0.72 );
		actionLight.position.set( 0.5, 2.2, 10 );
		actionLight.intensity = fireOpacity * 52;
		const sAttr = sparkGeo.attributes.position;
		for ( let i = 0; i < sparkCount; i ++ ) {
		sAttr.array[ i * 3 ] = 0.5 + sparkVel[ i ].x * Math.min( burstT, 1.6 );
		sAttr.array[ i * 3 + 1 ] = 1.4 + sparkVel[ i ].y * Math.min( burstT, 1.6 ) - 2.8 * burstT * burstT;
		sAttr.array[ i * 3 + 2 ] = 10 + sparkVel[ i ].z * Math.min( burstT, 1.6 );
		}
		sAttr.needsUpdate = true;

		hudEl.textContent = `TEST 04 // BLAST VFX + EMISSIVE BLOOM  [${time.toFixed( 2 )}s]`;
	}
	// -----------------------------------------------------------------------
	// SHOT 5 (45 - 60s): Heroic Crane Pull-Back & Finale
	// -----------------------------------------------------------------------
	else {
		const lt = time - 45.0;
		heroCar.position.set( - 3.5, 0, 6 );
		heroCar.rotation.y = 0.45;
		if ( soldier ) {
			soldier.position.set( - 4, 0, 11 );
			soldier.rotation.y = 0;
			playCharacterClip( soldierActions, soldierAnimationState, soldierMixer, 'Idle', lt );
		}
		if ( robot ) {
			robot.position.set( 4, 0, 11 );
			robot.rotation.y = 0;
			playCharacterClip( robotActions, robotAnimationState, robotMixer, 'ThumbsUp', lt );
		}

		hudEl.textContent = `TEST 05 // RACK FOCUS + FXAA + MOTION VECTORS  [${time.toFixed( 2 )}s]`;
	}

	camera.position.set( cameraRig.x, cameraRig.y, cameraRig.z );
	_camLook.set( cameraRig.tx, cameraRig.ty, cameraRig.tz );
	camera.lookAt( _camLook );
	focusDistance.value = cameraRig.focus;
	focalLength.value = time < 10 ? 70 : ( time < 32 ? 32 : 50 );
}

// ---------------------------------------------------------------------------
// Boot & Deterministic Frame API
// ---------------------------------------------------------------------------
let isPlaying = true;
let startMs = performance.now();
let pausedTime = 0;
let currentTime = 0;

window.setFrameTime = async ( t ) => {
	isPlaying = false;
	pausedTime = Math.max( 0, Math.min( DURATION, t ) );
	currentTime = pausedTime;
	updateSceneAtTime( t );
	renderPipeline.render();
};

window.sceneReady = false;

async function start() {
	await renderer.init();
	await initPbrCity();
	await initDayEnvironment();
	await initAssets();
	initRenderPipeline();
	loadingEl.style.display = 'none';
	startMs = performance.now();
	pausedTime = 0;
	currentTime = 0;
	updateSceneAtTime( 0 );
	renderPipeline.render();
	window.sceneReady = true;

	const loop = async () => {
		if ( isPlaying ) {
			currentTime = ( ( performance.now() - startMs ) / 1000 ) % DURATION;
			pausedTime = currentTime;
			updateSceneAtTime( currentTime );
			renderPipeline.render();
		}
		requestAnimationFrame( loop );
	};
	requestAnimationFrame( loop );
}

window.addEventListener( 'keydown', ( event ) => {
	if ( event.code === 'Space' ) {
		event.preventDefault();
		isPlaying = ! isPlaying;
		if ( isPlaying ) startMs = performance.now() - pausedTime * 1000;
	} else if ( /^[1-5]$/.test( event.key ) ) {
		pausedTime = TEST_RANGES[ Number( event.key ) - 1 ][ 0 ];
		currentTime = pausedTime;
		startMs = performance.now() - pausedTime * 1000;
		isPlaying = true;
		updateSceneAtTime( currentTime );
		renderPipeline.render();
	}
} );

start().catch( ( err ) => {
	console.error( err );
	loadingEl.textContent = 'ERROR: ' + err.message;
} );
