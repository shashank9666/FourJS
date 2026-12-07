import { BoxGeometry, BufferGeometry, DirectionalLight, Float32BufferAttribute, LOD, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, PerspectiveCamera, Scene } from 'three';
import { FixedTimeStep } from '../../../../examples/jsm/utils/FixedTimeStep.js';
import { ObjectPool } from '../../../../examples/jsm/utils/ObjectPool.js';
import { ScalabilityManager } from '../../../../examples/jsm/utils/ScalabilityManager.js';
import { MemoryProfiler } from '../../../../examples/jsm/utils/MemoryProfiler.js';
import { AssetStreamer } from '../../../../examples/jsm/utils/AssetStreamer.js';
import { DebugViewModes } from '../../../../examples/jsm/utils/DebugViewModes.js';
import { DynamicResolution } from '../../../../examples/jsm/utils/DynamicResolution.js';
import { ImposterGenerator } from '../../../../examples/jsm/utils/ImposterGenerator.js';
import { ShaderWarmup } from '../../../../examples/jsm/utils/ShaderWarmup.js';
import { OcclusionCuller } from '../../../../examples/jsm/utils/OcclusionCuller.js';
import { AdaptiveTessellation } from '../../../../examples/jsm/utils/AdaptiveTessellation.js';
import { RuntimeVirtualTexture } from '../../../../examples/jsm/utils/RuntimeVirtualTexture.js';
import { AsyncComputeScheduler } from '../../../../examples/jsm/utils/AsyncComputeScheduler.js';
import { MegaLightsSampler } from '../../../../examples/jsm/lighting/MegaLightsSampler.js';
import { ClusterStreamer } from '../../../../examples/jsm/utils/ClusterStreamer.js';

export default QUnit.module( 'Addons', () => {

	QUnit.module( 'Utils', () => {

		QUnit.module( 'OptimizationHelpers', () => {

			QUnit.test( 'FixedTimeStep', ( assert ) => {

				const fts = new FixedTimeStep( { fixedDelta: 0.02, maxSubSteps: 3 } );
				let updates = 0;
				let lastAlpha = - 1;

				const res1 = fts.step( 0.05, () => updates ++, ( a ) => {

					lastAlpha = a;

				} );

				assert.strictEqual( res1.steps, 2, 'Executes 2 fixed steps for 0.05s at 0.02s step' );
				assert.strictEqual( updates, 2, 'Callback invoked twice' );
				assert.ok( Math.abs( lastAlpha - 0.5 ) < 1e-6, 'Alpha is ~0.5' );

				const res2 = fts.step( 1.0, () => updates ++ );
				assert.strictEqual( res2.steps, 3, 'Clamps to maxSubSteps=3' );

				fts.reset();
				assert.strictEqual( fts.totalFixedSteps, 0, 'Reset clears totalFixedSteps' );

			} );

			QUnit.test( 'ObjectPool', ( assert ) => {

				let created = 0;
				const pool = new ObjectPool( () => ( { id: ++ created, active: false } ), {
					initialSize: 2,
					maxSize: 3,
					reset: ( o ) => {

						o.active = false;

					}
				} );

				assert.strictEqual( pool.available, 2, 'Prewarmed 2 items' );

				const a = pool.acquire();
				const b = pool.acquire();
				const c = pool.acquire();

				assert.strictEqual( pool.activeCount, 3, '3 active items' );
				assert.strictEqual( created, 3, 'Created 1 extra beyond prewarm' );

				a.active = true;
				assert.ok( pool.release( a ), 'Releases active item' );
				assert.strictEqual( a.active, false, 'Reset callback ran' );
				assert.strictEqual( pool.available, 1, '1 available after release' );

				pool.releaseAll();
				assert.strictEqual( pool.activeCount, 0, 'releaseAll clears activeCount' );
				assert.strictEqual( pool.available, 3, 'All 3 returned within maxSize' );

				b.active = false;
				c.active = false;

			} );

			QUnit.test( 'ScalabilityManager', ( assert ) => {

				const mgr = new ScalabilityManager( 'low' );
				assert.strictEqual( mgr.getSettings().shadowsEnabled, false, 'Low preset disables shadows' );

				mgr.setPreset( 'epic', { shadowMapSize: 2048 } );
				assert.strictEqual( mgr.getSettings().shadowMapSize, 2048, 'Override applied on epic preset' );

				const mockRenderer = {
					dpr: 1,
					shadowMap: { enabled: false },
					setPixelRatio( v ) {

						this.dpr = v;

					}
				};

				mgr.applyToRenderer( mockRenderer, 2 );
				assert.strictEqual( mockRenderer.dpr, 2, 'Applies pixel ratio' );
				assert.strictEqual( mockRenderer.shadowMap.enabled, true, 'Enables shadowMap' );

				const scene = new Scene();
				const light = new DirectionalLight();
				scene.add( light );
				mgr.applyToScene( scene );
				assert.strictEqual( light.shadow.mapSize.x, 2048, 'Applies shadowMapSize to lights' );

			} );

			QUnit.test( 'MemoryProfiler', ( assert ) => {

				const profiler = new MemoryProfiler( { maxGeometries: 0 } );
				const scene = new Scene();
				const geom = new BufferGeometry();
				geom.setAttribute( 'position', new Float32BufferAttribute( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ], 3 ) );
				scene.add( new Mesh( geom, new MeshBasicMaterial() ) );

				const mockRenderer = {
					info: {
						memory: { geometries: 1, textures: 0 },
						render: { calls: 1, triangles: 1, points: 0, lines: 0 },
						programs: [ {} ]
					}
				};

				const snap = profiler.capture( mockRenderer, scene );
				assert.strictEqual( snap.geometries, 1, 'Captures geometry count' );
				assert.strictEqual( snap.estimatedGeometryBytes, 36, 'Estimates 36 bytes for 9 floats' );
				assert.strictEqual( snap.warnings.length, 1, 'Flags budget warning when geometries > 0' );

				geom.dispose();

			} );

			QUnit.test( 'AssetStreamer', async ( assert ) => {

				const streamer = new AssetStreamer( { maxConcurrent: 2 } );
				const loaded = [];

				streamer.enqueue( 'far', async () => {

					loaded.push( 'far' );
					return 'far';

				}, { priority: 1, position: { x: 100, y: 0, z: 0 } } );

				streamer.enqueue( 'near', async () => {

					loaded.push( 'near' );
					return 'near';

				}, { priority: 1, position: { x: 1, y: 0, z: 0 } } );

				streamer.update( { x: 0, y: 0, z: 0 } );

				await new Promise( ( r ) => setTimeout( r, 10 ) );

				assert.strictEqual( loaded[ 0 ], 'near', 'Near asset loads before far asset' );
				assert.strictEqual( streamer.getStats().completed, 2, 'Both assets completed' );

			} );

			QUnit.test( 'DebugViewModes', ( assert ) => {

				const debug = new DebugViewModes();
				const scene = new Scene();
				const lod = new LOD();
				const origMat0 = new MeshBasicMaterial( { color: 0xffffff } );
				const origMat1 = new MeshPhysicalMaterial( { clearcoat: 1 } );
				const mesh0 = new Mesh( new BoxGeometry( 1, 1, 1 ), origMat0 );
				const mesh1 = new Mesh( new BoxGeometry( 1, 1, 1 ), origMat1 );
				lod.addLevel( mesh0, 0 );
				lod.addLevel( mesh1, 20 );
				scene.add( lod );

				debug.apply( scene, 'wireframe-lod' );
				assert.notStrictEqual( mesh0.material, origMat0, 'Replaces material in wireframe-lod mode' );
				assert.notStrictEqual( mesh1.material, origMat1, 'Replaces LOD1 material' );
				assert.notStrictEqual( mesh0.material, mesh1.material, 'Uses distinct LOD colors' );

				debug.apply( scene, 'shader-complexity' );
				assert.notStrictEqual( mesh0.material, mesh1.material, 'Complex physical material gets different color than basic' );

				debug.restore( scene );
				assert.strictEqual( mesh0.material, origMat0, 'Restores original material 0' );
				assert.strictEqual( mesh1.material, origMat1, 'Restores original material 1' );

				debug.dispose();
				origMat0.dispose();
				origMat1.dispose();

			} );

			QUnit.test( 'DynamicResolution', ( assert ) => {

				const dynRes = new DynamicResolution( {
					targetFps: 60,
					minScale: 0.5,
					maxScale: 1.0,
					stepDown: 0.1,
					basePixelRatio: 2
				} );

				const mockRenderer = {
					dpr: 2,
					setPixelRatio( v ) {

						this.dpr = v;

					}
				};

				for ( let i = 0; i < 6; i ++ ) {

					dynRes.update( 30, mockRenderer ); // 30ms >> 16.67ms budget

				}

				assert.ok( dynRes.currentScale < 1.0, 'Scales down when over frame budget' );
				assert.strictEqual( mockRenderer.dpr, 2 * dynRes.currentScale, 'Applies scaled pixel ratio' );

				dynRes.reset( mockRenderer );
				assert.strictEqual( dynRes.currentScale, 1.0, 'Reset restores maxScale' );
				assert.strictEqual( mockRenderer.dpr, 2, 'Reset restores basePixelRatio' );

			} );

			QUnit.test( 'ImposterGenerator', ( assert ) => {

				const mesh = new Mesh( new BoxGeometry( 2, 4, 2 ), new MeshBasicMaterial() );
				const imposter = ImposterGenerator.createCrossedBillboard( mesh );

				assert.strictEqual( imposter.children.length, 2, 'Creates 2 crossed billboard planes' );
				assert.ok( Math.abs( imposter.children[ 1 ].rotation.y - Math.PI * 0.5 ) < 1e-6, 'Second plane rotated 90 degrees' );

			} );

			QUnit.test( 'ShaderWarmup', async ( assert ) => {

				const scene = new Scene();
				const hiddenMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshBasicMaterial() );
				hiddenMesh.visible = false;
				scene.add( hiddenMesh );

				const camera = new PerspectiveCamera();
				let compiled = false;
				let visibleDuringCompile = false;

				const mockRenderer = {
					async compileAsync() {

						compiled = true;
						visibleDuringCompile = hiddenMesh.visible;

					}
				};

				await ShaderWarmup.warmup( mockRenderer, scene, camera, { includeHidden: true } );
				assert.ok( compiled, 'Calls compileAsync' );
				assert.strictEqual( visibleDuringCompile, true, 'Temporarily reveals hidden mesh during compile' );
				assert.strictEqual( hiddenMesh.visible, false, 'Restores hidden mesh visibility after compile' );

			} );

			QUnit.test( 'OcclusionCuller', ( assert ) => {

				const culler = new OcclusionCuller( { gridWidth: 32, gridHeight: 16 } );
				const scene = new Scene();
				const camera = new PerspectiveCamera( 60, 1, 0.1, 100 );
				camera.position.set( 0, 0, 10 );
				camera.lookAt( 0, 0, 0 );
				camera.updateMatrixWorld();

				const blocker = new Mesh( new BoxGeometry( 20, 20, 1 ), new MeshBasicMaterial() );
				blocker.position.set( 0, 0, 5 );
				blocker.updateMatrixWorld();

				const hiddenBehind = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshBasicMaterial() );
				hiddenBehind.position.set( 0, 0, - 5 );
				hiddenBehind.updateMatrixWorld();

				const inFront = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshBasicMaterial() );
				inFront.position.set( 0, 0, 7 );
				inFront.updateMatrixWorld();

				scene.add( blocker, hiddenBehind, inFront );
				culler.addBlocker( blocker );

				const stats = culler.cull( scene, camera );
				assert.strictEqual( stats.total, 3, 'Evaluated 3 meshes' );
				assert.strictEqual( hiddenBehind.visible, false, 'Culled mesh behind blocker' );
				assert.strictEqual( inFront.visible, true, 'Kept mesh in front of blocker visible' );

			} );

			QUnit.test( 'AdaptiveTessellation', ( assert ) => {

				const geom = new BufferGeometry();
				geom.setAttribute( 'position', new Float32BufferAttribute( [ 0, 0, 0, 2, 0, 0, 0, 2, 0 ], 3 ) );

				const sub = AdaptiveTessellation.subdivide( geom, { maxEdgeLength: 1.1, maxIterations: 1 } );
				assert.strictEqual( sub.getAttribute( 'position' ).count, 12, '1 triangle split into 4 (12 vertices)' );

				geom.dispose();
				sub.dispose();

			} );

			QUnit.test( 'RuntimeVirtualTexture', ( assert ) => {

				const rvt = new RuntimeVirtualTexture( { virtualSize: 512, pageSize: 128, physicalPages: 2 } );
				rvt.beginFrame();
				const p1 = rvt.requestPage( 0, 0, 0 );
				assert.strictEqual( p1.hit, false, 'First request is a miss' );

				rvt.beginFrame();
				const p1Hit = rvt.requestPage( 0, 0, 0 );
				assert.strictEqual( p1Hit.hit, true, 'Second request is a hit' );

				rvt.requestPage( 1, 0, 0 );
				rvt.requestPage( 2, 0, 0 ); // triggers LRU eviction
				assert.strictEqual( rvt.getStats().evictions, 1, 'Evicted 1 LRU page when pool full' );

			} );

			QUnit.test( 'AsyncComputeScheduler', async ( assert ) => {

				const scheduler = new AsyncComputeScheduler();
				const order = [];

				scheduler.enqueue( 'low', async () => order.push( 'low' ), { priority: 1 } );
				scheduler.enqueue( 'high', async () => order.push( 'high' ), { priority: 10 } );

				const count = await scheduler.flush( {} );
				assert.strictEqual( count, 2, 'Flushed 2 compute tasks' );
				assert.deepEqual( order, [ 'high', 'low' ], 'Executed in priority order' );

			} );

			QUnit.test( 'MegaLightsSampler', ( assert ) => {

				const sampler = new MegaLightsSampler( { maxSamples: 2 } );
				const lights = [
					{ position: { x: 0, y: 0, z: 0 }, intensity: 10 },
					{ position: { x: 100, y: 0, z: 0 }, intensity: 1 },
					{ position: { x: 1, y: 0, z: 0 }, intensity: 5 }
				];

				const samples = sampler.sample( lights, { x: 0, y: 0, z: 0 }, () => 0.1 );
				assert.strictEqual( samples.length, 2, 'Samples up to maxSamples=2' );
				assert.ok( samples[ 0 ].pdf > 0, 'Computes positive PDF' );

			} );

			QUnit.test( 'ClusterStreamer', ( assert ) => {

				const streamer = new ClusterStreamer( { maxResidentClusters: 2 } );
				assert.strictEqual( streamer.selectLod( 'c1', 5, 5, 10 ), 0, 'Near cluster gets LOD 0' );
				assert.strictEqual( streamer.selectLod( 'c2', 35, 5, 10 ), 3, 'Far cluster gets LOD 3' );
				assert.strictEqual( streamer.selectLod( 'c3', 15, 5, 10 ), 1, 'Evicts oldest when exceeding maxResidentClusters' );
				assert.strictEqual( streamer.residentCount, 2, 'Maintains maxResidentClusters=2' );

			} );

		} );

	} );

} );
