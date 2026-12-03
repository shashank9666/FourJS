# FourJS — Session Summary

## 1. Repository & Upstream Sync Setup
- Cloned `mrdoob/three.js` into `d:\FourJS\FourJS` (preserving Three.js's MIT `LICENSE`).
- Configured `upstream` (`https://github.com/mrdoob/three.js.git`) and created public repo `origin` (`https://github.com/shashank9666/FourJS.git`) on branch `fourjs`.
- Added GitHub Actions workflow `.github/workflows/sync-upstream.yml` to automatically sync `upstream/dev` and open a PR into `fourjs` every 6 hours (or manually via `workflow_dispatch`).
- Added `native/target/` and `native/*.node` to `.gitignore` to keep build artifacts out of Git.

## 2. Native `wgpu` Architecture (`fourjs-wgpu`)
- **Rust N-API Addon:** `native/Cargo.toml` + `native/src/lib.rs` (`wgpu` v24, `napi` v2, `pollster`) compiled in `--release` mode to `native/fourjs_wgpu.node`.
- **FourJS JS Layer:** `src/renderers/wgpu/WGPUBackend.js` and `src/renderers/wgpu/WGPURenderer.js`.
- **Hardware Verified:** `Quadro P1000` (`DiscreteGpu`, `Vulkan` backend).

## 3. Milestones & Hardware GPU Timestamp Benchmarks (`Quadro P1000 / Vulkan`)
- **V0.1 — GPU Timestamp Queries (`wgpu::Features::TIMESTAMP_QUERY`):**
  - `1K` spheres (`16×12`): Median `0.225 ms` (`4,439 FPS`) | P95 `0.227 ms`
  - `10K` spheres (`16×12`): Median `2.212 ms` (`452 FPS`) | P95 `2.216 ms`
  - `100K` spheres (`8×6`): Median `5.514 ms` (`181 FPS`) | P95 `5.532 ms`
  - `1M` instances (`8×6`): Median `47.532 ms` (`21 FPS`) | P95 `47.541 ms`
- **V0.2 — Batched Rendering (`render_batched_timed`):**
  - `100×100` draws in 1 render pass: Median `2.152 ms` (`465 FPS`) | P95 `2.220 ms` (vs `5.61 ms` multi-draw).
- **V0.3 — GPU-Driven Compute Frustum Culling + `draw_indexed_indirect`:**
  - `100K` instances: Median `0.389 ms` (`2,570 FPS`) | P95 `0.391 ms` (`14.2×` faster)
  - `1M` instances: Median `3.859 ms` (`259 FPS`) | P95 `3.862 ms` (`12.3×` faster)
- **V0.4 — GPU-Driven 3-Level LOD (`benchmark-v04-gpu-lod.mjs`):**
  - `100K` instances (LOD0/LOD1/LOD2): Median `1.976 ms` (`506 FPS`) | P95 `1.977 ms`
- **V0.5 — Hi-Z Occlusion Culling (`1M` instances, `benchmark-v05-hiz-culling.mjs`):**
  - Open field (`0%` occluded): Median `44.152 ms` (`23 FPS`) | P95 `44.162 ms`
  - Forest (`40%` occluded): Median `26.320 ms` (`38 FPS`) | P95 `26.326 ms`
  - Dense city (`80%` occluded): Median `8.117 ms` (`123 FPS`) | P95 `8.120 ms` (`5.44×` speedup)
- **V0.6 — Portable Meshlet Pipeline (`benchmark-v06-meshlets.mjs`):**
  - `10K` meshlets (`640K` tris, normal-cone + frustum culled): Median `0.142 ms` (`7,026 FPS`) | P95 `0.144 ms`
- **V0.7 — GPU-Driven Batching & Material Sorting (`benchmark-v07-gpu-batching.mjs`):**
  - `100K` instances sorted into 3 material buckets: Median `11.017 ms` (`91 FPS`) | P95 `11.021 ms`
- **V0.8 — 3-Cascade Shadow Maps (`benchmark-v08-csm.mjs`):**
  - `100K` instances (`3× 1024×1024` cascades + `800×600` main pass): Median `6.338 ms` (`158 FPS`) | P95 `6.341 ms`
- **V0.9 — Advanced PBR (`benchmark-v09-pbr.mjs`):**
  - `50K` visible / `100K` scene (GGX + Clearcoat + Normal Perturbation): Median `10.000 ms` (`100 FPS`) | P95 `10.006 ms`
- **V0.10 — Split-Sum IBL + BRDF LUT (`benchmark-v010-ibl.mjs`):**
  - `50K` visible / `100K` scene: Median `10.004 ms` (`100 FPS`) | P95 `10.010 ms`
- **V0.11 — TAA + Temporal Upscaling foundations (`benchmark-v011-taa.mjs`):**
  - Scene only (jittered): Median `9.935 ms`
  - Scene + temporal resolve: Median `10.110 ms` (`99 FPS`); resolve pass `0.164 ms`; overhead `0.175 ms` (~1.8%)
  - Static-scene flicker (mean consecutive-frame luma delta): `0.52652` → `0.12272` = `4.29x` improvement at `alpha=0.10`
  - `0.75x` internal render scale (`600x450`) resolved to `800x600`
- **V0.12 — GPU-Driven Meshlets (`benchmark-v012-meshlets.mjs`, `100K` meshlets):**
  - Cone + frustum only (V0.6-style): Median `2.286 ms` (`437 FPS`); cull `0.102 ms` / draw `2.171 ms`; `39,890` visible, `3,191K` submitted triangles
  - Cone + frustum + LOD + Hi-Z: Median `0.534 ms` (`1,873 FPS`); cull `0.097 ms` / draw `0.424 ms`; `27,850` visible (`0 / 2,460 / 25,390`), `495K` submitted triangles — **4.28x faster overall**
  - Qualification: the gain comes from workload reduction (LOD + Hi-Z cut submitted triangles ~6.4x), not from faster meshlet processing — the compute cull stage is ~`0.1 ms` in both configs. This is compute + indirect indexed draws, not hardware mesh shaders.
  - Configuration/hardware: Quadro P1000, Vulkan, `800×600`, `100K` meshlets, three LOD geometries, `64×64` R32Float Hi-Z, `20` warmup / `100` measured frames, GPU timestamp queries.
- **V0.13 — Temporal Stability (`benchmark-v013-temporal.mjs`, `256×192` output / `0.75x` render):**
  - Resolve pass `0.029–0.030 ms`; YCoCg variance clipping, previous-depth disocclusion and motion-dependent weighting all beat their ablations on MAE.
  - Static jitter flicker `0.0393` (full) vs `0.0506` (no variance clipping); MAE `1.6692` vs `2.2616` (byte levels).
- **V0.14 — Dynamic Resolution (`benchmark-v014-dynamic-resolution.mjs`, Quadro P1000):**
  - Fixed `1.0x`: GPU median `0.79 ms`, p95 `15.15 ms`, `36.0%` of frames over budget.
  - Dynamic: GPU median `0.76 ms`, p95 `13.66 ms`, `9.6%` over budget; scale falls `1.00 → 0.80` under heavy fill load, recovers to `1.00`, stays `1.00` during CPU-bound load.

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
- Consequence: near-identical V0.9/V0.10 timings do **not** prove IBL is free — the cost is paid in the fragment shader on every frame. A texture-based prefilter path (offline/load-time prefiltered env + sampled BRDF LUT) is required for a meaningful IBL cost A/B.

## 6. V0.11 Temporal Pipeline Details
- Native `fourjs-wgpu` additions: `createFullscreenPipeline`, `createUniformBindGroup`, `createSampler`, `createTaaPipeline`, `createTaaBindGroup`, `renderFullscreen(Timed)`, `renderTaaTimed`, `copyTextureToTexture` (`WgpuSampler` exposed to N-API).
- JS layer: `WGPUBackend` wrappers for all of the above.
- TAA design: jittered WebGPU projection (`z ∈ [0,1]`), world-position reconstruction from depth, reprojection into previous frame for motion vectors, `3×3` color-box history clamping, off-screen/velocity rejection, resolve→history copy, and full-resolution output from a `0.75x` render target.
- V0.11 validation (`test/validate-taa.mjs`): all seven checklist scenarios pass. Explicit per-object velocity (current + previous transforms in a second render target, `rgba16float`) cuts fast-object ghosting MAE from `1.4629` (depth-only) to `0.6491`; disocclusion MAE `0.8210` vs `1.4313`; camera cut MAE `0.0000` with `reset=1`; moving-light flicker `0.2633` vs raw `0.4084`; 0.75x edge retention `0.95` with flicker `0.0665` vs raw `0.0845`. Note: low-alpha TAA intentionally lags a rotating camera, so mean-luma flicker is reported but not gated for that case.
- Next steps: variance clipping, previous-depth disocclusion test, and GPU-timing-driven dynamic resolution.

## 7. V0.12 GPU-Driven Meshlet Details
- Native additions: `createVelocityPipeline`, `renderVelocityTimed`, `createTaaVelocityPipeline`, `createTaaVelocityBindGroup`, `createMeshletCullPipeline`, `createMeshletCullBindGroup`, `copyBufferToBuffer`, plus `rgba16float`/`rg16float` texture formats.
- JS layer: `WGPUBackend` wrappers for the velocity and temporal-velocity APIs.
- One compute pass per frame: normal-cone backface cull → frustum sphere test → distance LOD (3 buckets) → Hi-Z occlusion test, appending survivors to 3 visible lists and incrementing 3 indirect args; three `draw_indexed_indirect` calls render three LOD geometries. No hardware mesh shaders (Quadro P1000 compatible).
- Uniform layout gotcha recorded: `CullParams` has two `vec4`s, so the camera position needs an explicit `w` padding float before thresholds.
- Per-stage GPU timing added (`renderLodIndirectTimedStages`): queries 0/1 = compute cull (~`0.1 ms` in both configs), 2/3 = indirect draw (`2.171 ms` → `0.424 ms`).

## 8. V0.13 / V0.14 Details
- V0.13 native: `createTaaStablePipeline`, `createTaaStableBindGroup`; binds current color, history, depth, previous depth, velocity, sampler and a padded 304-byte uniform block. World-position comparison between current depth and copied previous depth detects disocclusion; history is YCoCg variance-clipped against a 3×3 neighborhood; alpha increases with velocity magnitude.
- V0.14: `DynamicResolutionController` smooths GPU/CPU/frame time with EMA, classifies bottleneck at a 1.2× ratio, lowers scale only when GPU-bound and over `target + 0.75 ms`, raises only below `target - 1.5 ms`, with an 8-frame cooldown.
- Instrumentation lesson: CPU submission time must exclude the blocking readback, otherwise GPU wait is misclassified as CPU work and the controller never reacts. CPU busy phases confirm the controller holds resolution when CPU-bound.

## 9. Demos
- Convention: every demo lives in its own subfolder under `demos/`; generated outputs stay in that subfolder. See [demos/README.md](demos/README.md).
- `demos/architectural-house/` — FourJS's first architectural rendering demo: a small fully furnished apartment (living room, kitchen/dining, bedroom) built procedurally from primitives, rendered headlessly with the native wgpu backend.
  - 3,232 triangles, two-sided lit shader (sun + three interior lights + hemisphere ambient), 2048² sun shadow map with 3×3 PCF, ACES tone mapping, PNG output written by a dependency-free encoder.
  - Views: `house-living.png`, `house-bedroom.png` (1024×768); ~0.55–0.77 ms GPU per view on Quadro P1000.
  - Native additions for the demo: `createLitPipeline`, `createLitBindGroup`, `createShadowPipeline`, `createComparisonSampler`, `renderShadow`, `renderGeometryTimed`.
- `demos/fourjs-house/` — browser demo built around a **Blender-authored GLB** (real developer workflow) with CC0 Poly Haven PBR textures (diffuse/normal/roughness at 1K, embedded in the GLB). Source scene `assets/house.blend`, export `assets/house.glb`: 203 meshes, 16 PBR materials, 18 embedded textures, exterior terrain/foliage/driveway, full interior (living, kitchen, bedroom, bath), glazed windows. Rebuild with `tools/fetch-textures.mjs` and `tools/build_house.py` (Blender 5.3 headless).
  - Browser viewer: orbit controls, exterior/living/bedroom camera presets, day/night cycle, quality presets, live metrics overlay and an honest engine-feature status panel. Start with `tools/serve.mjs` (repo-root static server).
