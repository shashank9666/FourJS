# FourJS — Session Summary

## 1. Repository & Upstream Sync Setup
- Cloned `mrdoob/three.js` into `d:\FourJS\FourJS` (preserving Three.js's MIT `LICENSE`).
- Configured `upstream` (`https://github.com/mrdoob/three.js.git`) and created public repo `origin` (`https://github.com/shashank9666/FourJS.git`) on branch `fourjs`.
- Added GitHub Actions workflow `.github/workflows/sync-upstream.yml` to automatically sync `upstream/dev` and open a PR into `fourjs` every 6 hours (or manually via `workflow_dispatch`).
- Added `native/target/` and `native/*.node` to `.gitignore` to keep build artifacts out of Git.

## 2. Native `wgpu` Architecture (`fourjs-wgpu`)
- **Rust N-API Addon:** `native/Cargo.toml` + `native/src/lib.rs` (`wgpu` v24, `napi` v2, `pollster`) compiled in `--release` mode to `native/fourjs_wgpu.node`.
- **FourJS JS Layer:** `src/renderers/wgpu/WGPUBackend.js` and `src/renderers/wgpu/WGPURenderer.js`.

## 3. Rendering Milestones

Benchmark and validation scripts remain in `test/`. See [optimization techniques](OPTIMIZATION_TECHNIQUES.md) for the feature inventory.

## 4. Playable Demos & Tests
- `test/wgpu-headless-test.mjs` — Headless triangle render & pixel readback test.
- `test/balls-demo.mjs` — 20 colored 3D spheres rendered to `test/balls-demo.png`.
- `test/balls-server.mjs` — Live orbitable 20-ball frontend (`http://localhost:4444`) + Three.js benchmarks (`/threejs`, `/threejs-suite`).
- `test/arena-game.mjs` — Playable 3D Arena game (`WASD` + mouse orbit, obstacles, 10 collectibles) with side-by-side **FourJS** (`http://localhost:4446`) and **Three.js** (`http://localhost:4446/threejs-arena`) GPU timing HUDs.
- `test/validate-ibl.mjs` — Three IBL validation A/B tests (direct-only vs direct+IBL, metallic/dielectric roughness sweep 0→1, HDR sun/ground across exposures) plus preprocessing-provenance report. All checks pass.
- `test/benchmark-v011-taa.mjs` — Temporal resolve benchmark: Halton jitter, depth-reprojected motion vectors, history buffer, 3×3 neighborhood clamping, disocclusion rejection, `0.75x` temporal upscaling; static and moving camera phases.
- `test/validate-taa.mjs` — Seven-scenario TAA validation (fast objects, camera rotation, disocclusion, thin geometry, camera cuts, moving lights, 0.75x detail) with explicit per-object velocity buffers. All checks pass.
- `test/benchmark-v012-meshlets.mjs` — Combined GPU-driven meshlet cull (normal cone + frustum + LOD + Hi-Z) with three LOD indirect draws, per-stage GPU timings and indirect-count / submitted-triangle readback.
- `test/benchmark-v013-temporal.mjs` — Temporal stability A/B ablations (variance clipping, previous-depth disocclusion, motion weighting) with resolve-pass GPU timing.
- `test/benchmark-v014-dynamic-resolution.mjs` — GPU-timing feedback controller demo with light/heavy/recovery/CPU-bound phases; fixed vs dynamic comparison.
- `src/renderers/wgpu/DynamicResolution.js` — Reusable EMA-smoothed resolution controller with CPU/GPU bottleneck classification, hysteresis dead zone and cooldown.

## 5. V0.10 IBL Validation Findings
- All three requested validation checks pass:
  - Direct + IBL adds energy over direct-only; `envIntensity=0` reproduces direct-only exactly (controlled A/B).
  - Both dielectric and metallic responses vary monotonically-ish across roughness `0→1`; all samples finite and in `[0,1]`; metal vs dielectric clearly differ at low roughness.
  - A bright sun raises the environment response; ground-facing reflections stay dark; exposure scaling `0.25 / 1 / 4` is monotonic with clamp at `1.0`.
- **Preprocessing provenance:** irradiance and prefiltered specular are *analytic WGSL functions evaluated per fragment, every frame*. The BRDF integration is a closed-form Karis fit, **not** a sampled LUT texture. There is no offline bake and no load-time cubemap convolution.
- Consequence: fragment-level IBL still has a runtime cost — the cost is paid in the fragment shader on every frame. A texture-based prefilter path (offline/load-time prefiltered env + sampled BRDF LUT) is required for a meaningful IBL cost A/B.

## 6. V0.11 Temporal Pipeline Details
- Native `fourjs-wgpu` additions: `createFullscreenPipeline`, `createUniformBindGroup`, `createSampler`, `createTaaPipeline`, `createTaaBindGroup`, `renderFullscreen(Timed)`, `renderTaaTimed`, `copyTextureToTexture` (`WgpuSampler` exposed to N-API).
- JS layer: `WGPUBackend` wrappers for all of the above.
- TAA design: jittered WebGPU projection (`z ∈ [0,1]`), world-position reconstruction from depth, reprojection into previous frame for motion vectors, `3×3` color-box history clamping, off-screen/velocity rejection, resolve→history copy, and full-resolution output from a `0.75x` render target.
- V0.11 validation exercises per-object motion vectors, disocclusion, camera cuts and moving lights.
- Next steps: variance clipping, previous-depth disocclusion test, and GPU-timing-driven dynamic resolution.

## 7. V0.12 GPU-Driven Meshlet Details
- Native additions: `createVelocityPipeline`, `renderVelocityTimed`, `createTaaVelocityPipeline`, `createTaaVelocityBindGroup`, `createMeshletCullPipeline`, `createMeshletCullBindGroup`, `copyBufferToBuffer`, plus `rgba16float`/`rg16float` texture formats.
- JS layer: `WGPUBackend` wrappers for the velocity and temporal-velocity APIs.
- One compute pass per frame: normal-cone backface cull → frustum sphere test → distance LOD (3 buckets) → Hi-Z occlusion test, appending survivors to 3 visible lists and incrementing 3 indirect args; three `draw_indexed_indirect` calls render three LOD geometries. No hardware mesh shaders.
- Uniform layout gotcha recorded: `CullParams` has two `vec4`s, so the camera position needs an explicit `w` padding float before thresholds.
- `renderLodIndirectTimedStages` measures culling and indirect drawing separately.

## 8. V0.13 / V0.14 Details
- V0.13 native: `createTaaStablePipeline`, `createTaaStableBindGroup`; binds current color, history, depth, previous depth, velocity, sampler and a padded 304-byte uniform block. World-position comparison between current depth and copied previous depth detects disocclusion; history is YCoCg variance-clipped against a 3×3 neighborhood; alpha increases with velocity magnitude.
- V0.14: `DynamicResolutionController` smooths GPU/CPU/frame time with EMA, classifies bottleneck at a 1.2× ratio, lowers scale only when GPU-bound and over `target + 0.75 ms`, raises only below `target - 1.5 ms`, with an 8-frame cooldown.
- Instrumentation lesson: CPU submission time must exclude the blocking readback, otherwise GPU wait is misclassified as CPU work and the controller never reacts. CPU busy phases confirm the controller holds resolution when CPU-bound.

## 9. Demos
- Convention: every demo lives in its own subfolder under `demos/`; generated outputs stay in that subfolder. See [demos/README.md](demos/README.md).
- `demos/architectural-house/` — FourJS's first architectural rendering demo: a small fully furnished apartment (living room, kitchen/dining, bedroom) built procedurally from primitives, rendered headlessly with the native wgpu backend.
  - Two-sided lit shader (sun + three interior lights + hemisphere ambient), 2048² sun shadow map with 3×3 PCF, ACES tone mapping, PNG output written by a dependency-free encoder.
  - Views: `house-living.png`, `house-bedroom.png` (1024×768).
  - Native additions for the demo: `createLitPipeline`, `createLitBindGroup`, `createShadowPipeline`, `createComparisonSampler`, `renderShadow`, `renderGeometryTimed`.
- `demos/fourjs-house/` — browser demo built around a **Blender-authored GLB** (real developer workflow) with CC0 Poly Haven PBR textures (diffuse/normal/roughness at 1K, embedded in the GLB). Source scene `assets/house.blend`, export `assets/house.glb`: exterior terrain/foliage/driveway, full interior (living, kitchen, bedroom, bath), glazed windows. Rebuild with `tools/fetch-textures.mjs` and `tools/build_house.py` (Blender 5.3 headless).
  - Browser viewer: orbit controls, exterior/living/bedroom camera presets, day/night cycle, quality presets, live metrics overlay and an honest engine-feature status panel. Start with `tools/serve.mjs` (repo-root static server).
