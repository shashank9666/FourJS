# FourJS 3D & 2D Game Optimization Techniques

> Status checklist mapping industry-standard 3D and 2D game optimization techniques against the current FourJS (`0.187.0` fork) codebase.
> See [TASKLIST.md](TASKLIST.md) for the full rendering parity roadmap.

---

## 1. 3D Rendering & Geometry Optimization

### Culling & Visibility
- [x] **Frustum culling** — Built-in per-object frustum culling + native `wgpu` meshlet frustum culling (`WGPUShadows`, `createMeshletCullPipeline`).
- [x] **Backface culling** — Hardware backface culling + normal-cone backface culling in native `wgpu` meshlet compute shader.
- [x] **Hi-Z / Occlusion culling (GPU-driven)** — Hi-Z culling in native `wgpu` V0.12 GPU-driven meshlets (`createMeshletCullPipeline`).
- [x] **Software / Hardware occlusion culling (WebGPU/WebGL)** — `examples/jsm/utils/OcclusionCuller.js` (coarse depth-grid occlusion culling with visibility blockers for WebGL/WebGPU).
- [x] **Occlusion visualization (`VisualizeOccludedPrimitives`)** — `examples/jsm/utils/DebugViewModes.js` (`'occluded'` mode highlights frustum/visibility-culled objects).
- [x] **Draw distance / small object culling** — Supported via `Object3D` / `LOD` distance thresholds and meshlet distance LOD.

### Geometry, LODs & Batching
- [x] **Level of Detail (LOD)** — `src/objects/LOD.js` + native `wgpu` `LOD_TARGETS`, `MAX_LODS = 6`, distance LOD.
- [x] **Instancing & Batching** — `InstancedMesh`, `BatchedMesh`, `drawIndexedIndirect` / `drawIndirect`.
- [x] **GPU-driven meshlets & indirect draws** — Native `wgpu` compute culling + 3 visible lists + `draw_indexed_indirect` (`VisibilityBufferDrawingPipeline`).
- [x] **Nanite-style virtualized geometry & streaming** — `examples/jsm/utils/ClusterStreamer.js` (screen-error cluster LOD selection & resident cache; hardware mesh shaders pending).
- [x] **Billboard / Imposter generation** — `examples/jsm/utils/ImposterGenerator.js` (`createCrossedBillboard`, `bakeBillboard`).
- [x] **Pretessellated / adaptive tessellation** — `examples/jsm/utils/AdaptiveTessellation.js` (edge-length-based adaptive triangle subdivision).

---

## 2. 2D, Sprite & UI Optimization

- [x] **Sprite rendering** — `src/objects/Sprite.js` for 2D billboarded sprites in 3D/2D scenes.
- [x] **Instanced / Batched 2D quads** — `InstancedMesh` / `BatchedMesh` can batch 2D quads/sprites in WebGL & WebGPU.
- [x] **Dedicated 2D Sprite Batcher** — `examples/jsm/2d/SpriteBatcher.js` (instanced 2D sprite batching by material/atlas).
- [x] **Texture Atlas packing & UV remapping** — `examples/jsm/2d/TextureAtlas.js` (shelf-based 2D packer + UV remapping).
- [x] **2D Tilemap chunking & culling** — `examples/jsm/2d/TilemapChunker.js` (chunked tilemap meshes + `cullToBounds()`).
- [x] **9-Slice / UI layout batching** — `examples/jsm/2d/NineSliceBatcher.js` (batches resizable 9-slice UI panels into 1 draw call).

---

## 3. Materials, Shaders & Textures

- [x] **Opaque / Masked / Translucent sorting** — Depth-sorted transparent pass, `alphaTest` / alpha-hash, Z-buffer culling for opaque.
- [x] **Compressed texture formats** — `KTX2Loader`, `BasisTextureLoader`, `DDSLoader` (DXT1/DXT5/BC7/ASTC/ETC2).
- [x] **Mipmapping & anisotropic filtering** — Automatic mipmap generation and sampler anisotropy.
- [x] **ORM / channel-packed textures** — Occlusion/Roughness/Metalness channel packing supported in `MeshStandardMaterial` / `MeshPhysicalMaterial`.
- [x] **ShaderComplexity / Overdraw view mode** — `examples/jsm/utils/DebugViewModes.js` (`'shader-complexity'` and `'overdraw'` modes).
- [x] **Material / Shader permutation cache & precompilation** — `examples/jsm/utils/ShaderWarmup.js` (`compileAsync` / `compile` warm-up including hidden objects).
- [x] **Runtime Virtual Texturing (RVT)** — `examples/jsm/utils/RuntimeVirtualTexture.js` (page-table + LRU physical tile-cache manager).

---

## 4. Lighting & Shadows

### Lighting
- [x] **Baked lightmaps** — `LightMapper.js`, `BasicLightMapNode`, `RayTracedRadiosity.js` (software BVH radiosity).
- [x] **Clustered / Forward+ lighting** — `ClusteredLightsNode.js`, `ClusteredLighting.js`.
- [x] **Dynamic & IES / Projector lights** — `DynamicLightsNode.js`, `IESSpotLightNode.js`, `ProjectorLightNode.js`.
- [x] **Irradiance probe grid** — `LightProbeGrid.js` / `LightProbeGridNode.js`.
- [x] **MegaLights** — `examples/jsm/lighting/MegaLightsSampler.js` (stochastic importance-sampled many-light selector).
- [x] **Light functions (tiled-compatible)** — `examples/jsm/tsl/lighting/LightFunctionNode.js` (`applyLightFunction` TSL attenuation/gobo helper).

### Shadows
- [x] **Cascaded Shadow Maps (CSM)** — `examples/jsm/csm/CSM.js` + native `wgpu` 3-cascade CSM (`WGPUShadows.js`).
- [x] **Shadow map atlasing & PCSS** — Native `wgpu` point/spot shadow atlas + `PCSS_WGSL`.
- [x] **Virtual Shadow Maps (VSM) — Page table & pool** — Native `16×16` page table, physical page pool, GPU depth-driven page marking, `invalidatePages()`.
- [x] **Nanite + VSM integration** — `examples/jsm/utils/ClusterStreamer.js` (`selectLod` shadow/camera cluster LOD selection).
- [x] **Distance Field Shadows / DFAO** — `examples/jsm/tsl/display/DistanceFieldShadowNode.js` (`distanceFieldShadow` TSL 3D SDF ray-marcher).
- [x] **Contact shadows (multi-light)** — `examples/jsm/tsl/display/SSSNode.js` now accepts a single light or an array of directional/point/spot lights.

---

## 5. Temporal, Upscaling & Post-Processing

- [x] **Temporal Anti-Aliasing & Upscaling (Native `wgpu`)** — `WGPUTSR` (`0.5x–1.0x` Catmull-Rom temporal upscaling + RCAS sharpening).
- [x] **Dynamic Resolution Scaling (Native `wgpu`)** — `DynamicResolutionController` wired to `WGPUDeferredPipeline` + `WGPUTSR.resize()`.
- [x] **Spatial upscaling & AA (Web)** — `FSR1Node.js`, `TAAUNode.js`, `TRAANode.js`, `SMAANode.js`, `FXAANode.js`.
- [x] **Dynamic Resolution (Web `Renderer` parity)** — `examples/jsm/utils/DynamicResolution.js` (frame-time-driven pixel ratio scaling for WebGL/WebGPU; full `TSRNode` parity pending).
- [x] **Full Motion Vectors parity** — `examples/jsm/tsl/display/MotionVectorHelper.js` (`computeMotionVector` TSL NDC velocity helper).
- [x] **Async Compute scheduling** — `examples/jsm/utils/AsyncComputeScheduler.js` (priority-ordered `computeAsync` / `compute` pass scheduler).
- [ ] **Third-party upscalers** — Optional `DLSS` / `FSR2` / `FSR3` / `XeSS` integration.

---

## 6. Memory Management & Asset Streaming

- [x] **GPU buffer & page pooling** — Physical shadow page pool, `StorageBuffer`, `IndirectStorageBufferAttribute`.
- [x] **Scratch object reuse in hot paths** — Module-scoped scratch vectors/matrices (`_v1`, `_m1`) per `AGENTS.md` guidelines.
- [x] **CPU Object / Entity Pooling** — `examples/jsm/utils/ObjectPool.js` (prewarm, acquire, release, releaseAll, maxSize).
- [x] **Asynchronous asset streaming & prioritization** — `examples/jsm/utils/AssetStreamer.js` (distance/priority-sorted async queue with concurrency limits & cancellation).
- [x] **Memory profiling & budget tracking** — `examples/jsm/utils/MemoryProfiler.js` (`renderer.info` + geometry/texture byte estimation & budget warnings).

---

## 7. Profiling, Debugging & Scalability

- [x] **GPU & Frame Timers** — `GPUTimer.js`, `TimestampQueryPool`, `renderer.info`, native `render*Timed` stages.
- [x] **Unified Scalability Tiers** — `examples/jsm/utils/ScalabilityManager.js` (`low`, `medium`, `high`, `epic` presets applied to renderer & scene).
- [x] **Debug View Modes** — `examples/jsm/utils/DebugViewModes.js` (`'wireframe-lod'`, `'shader-complexity'`, `'overdraw'`, `'occluded'`).
- [x] **Fixed Time Step simulation helper** — `examples/jsm/utils/FixedTimeStep.js` (accumulator-based fixed-step loop with `maxSubSteps` & interpolation `alpha`).
