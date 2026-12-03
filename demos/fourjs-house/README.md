# FourJS House — GLB demos (browser + native wgpu)

`assets/house.glb` is a Blender-authored scene with CC0 Poly Haven PBR textures embedded (see `assets/textures/` and `tools/fetch-textures.mjs`). Two viewers live here:

## 1) Browser viewer (repo WebGPU build)

Renders in the browser via `build/three.webgpu.js` (`WebGPURenderer`) with `GLTFLoader`/`OrbitControls`.

```bash
node demos/fourjs-house/tools/serve.mjs
# http://localhost:8085/demos/fourjs-house/index.html
```

If WebGPU is unavailable, it falls back to WebGL2 (badge shows the backend). This is the **browser WebGPU API** path (not the Node native addon).

## 2) Native wgpu hybrid (goal: run via Rust+wgpu / Vulkan)

Renders on the server using the **FourJS native Rust+wgpu backend** (`native/fourjs_wgpu.node` via `WGPUBackend`) and streams PNG frames to a browser UI that sends camera/lighting controls over HTTP (`POST /render`).

```bash
node demos/fourjs-house/tools/native-server.mjs
# http://localhost:8085/demos/fourjs-house/native.html
```

This is the project direction: demos rendered by the native wgpu backend (Vulkan/Metal/DX12 via wgpu), not the browser’s WebGPU implementation. The page explicitly labels itself **Native Rust+wgpu**.

## Controls

- **Drag** orbit, **right-drag** pan, **wheel/pinch** zoom (OrbitControls with damping).
- **Exterior / Living room / Bedroom** glide the camera and target over ~0.85 s.
  Interior anchors are guessed from mesh names (`living|sofa`, `bedroom|bed`);
  if the GLB has no matching mesh, a relative fallback inside the model bounds
  is used. Any drag cancels an in-flight glide. The ground grid is only visible
  in Exterior view.
- **Time of day** (0–24 h) drives sun direction, sun colour/intensity, hemisphere
  light, sky background and lamp emissive intensity. **Play cycle** advances it
  at 0.9 h/s. **Move lights** gently orbits the three interior point lights.
- **Quality** presets:

  | Preset | Pixel ratio cap | Shadow map | Shadows | Anisotropy | Foliage | MSAA |
  |---|---|---|---|---|---|---|
  | Performance | 1.0 | 512² | off | 1 | hidden | off |
  | Balanced | 1.5 | 1024² | on | 4 | shown | on |
  | Cinematic | 2.0 | 2048² | on | 8 | shown | on |

  Pixel ratio is capped at the device DPR. Pixel ratio, shadow size/enabled,
  anisotropy and foliage apply live. **MSAA is a renderer construction option**;
  the chosen preset is saved, and the panel tells you to reload to apply it.
  You can also force it for a session with `?aa=0` / `?aa=1` in the URL.

## Debug overlay

Top-left, monospace:

- **FPS** — frames counted over a 500 ms window.
- **CPU frame** — exponentially smoothed time spent in our update + `render()`
  call, measured with `performance.now()`. It does not wait for the GPU.
- **GPU frame** — real timestamp-query duration from `GPUTimer` when
  `renderer.backend.hasTimestamp` is true; otherwise `n/a (no query)`. It is
  never estimated or invented. `waiting` means a query was issued but its async
  readback has not returned yet.
- **Draw calls / Triangles** — `renderer.info.render` for the current frame.
- **Visible objs** — meshes/lines/points/sprites whose full ancestor chain is visible.
- **Resolution / Pixel ratio** — actual drawing-buffer size and the renderer ratio.
- **Lights** — visible lights in the scene (sun, hemisphere, three interior points).
- **Texture VRAM** — sum of `width * height * 4` over distinct textures loaded by
  the GLB, in MiB. This is an RGBA8 estimate: mipmaps, compression and GPU
  padding are not included.
- **Quality / Time of day / Backend / Shadows** — current state. Note that
  three.js r188 removed `PCFSoftShadowMap`: it is requested but the renderer
  downgrades it to `PCFShadowMap`, and the HUD reports the actual type.

## Engine feature status

The bottom-left panel distinguishes what this path actually uses from what only
exists in the native `wgpu` benchmarks:

| Feature | Here |
|---|---|
| Frustum culling | **Active** — three.js default for GLB meshes. |
| LOD | Native benchmarks only; GLB has no LOD nodes. |
| Meshlets / material batching | Native GPU-driven path only. |
| CSM (3 cascades) | Native only; here one directional shadow map. |
| Clustered lights | Not wired into this renderer path. |
| TAA / temporal upscaling | Native V0.11 benchmark only. |
| Dynamic resolution | Manual pixel-ratio presets only, no adaptive controller. |
| Occlusion culling | Native Hi-Z/meshlet culling only. |

Nothing in the browser path claims a native-only feature is active.

## Files

Only these files belong to this demo; the GLB and its textures under `assets/`
are produced separately.

```
index.html          import map + UI
app.js              scene, lighting, presets, quality, stats
styles.css          dark glassy panels
tools/serve.mjs     dependency-free static server (repo root)
README.md           this file
```
