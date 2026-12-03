# FourJS

FourJS is a fork of [three.js](https://github.com/mrdoob/three.js) exploring a **native Rust + wgpu** rendering backend alongside the browser/WebGPU path. Same scene/assets (GLB, PBR textures), two runtimes:

- **Web**: Three.js/WebGPU build (`build/three.webgpu.js`) for browser demos.
- **Native**: Rust `wgpu` backend (`native/fourjs_wgpu.node`, Vulkan/Metal/DX12) for headless benchmarks, tools, and native apps.

## Why

We tested the same house scene (`demos/fourjs-house/assets/house.glb`, 203 primitives, CC0 PBR textures) in two modes:

| Mode | FPS (Quadro P1000, Vulkan) | Notes |
|---|---:|---|
| Browser hybrid (native render streamed to browser) | ~5-30 | GPU renders fast, but per-frame readback + PNG encode + HTTP + decode dominates |
| Native Rust viewer (winit + wgpu swapchain) | ~120-300 | Direct GPU-to-window present, no readback/encode/stream |

**Takeaway**: for accurate native performance, measure in the native windowed path. The browser hybrid is useful for control/UI, but its FPS is limited by transport. This validates shipping native games/tools as a `.exe` on the FourJS native runtime while sharing assets with the web path.

## Demos

- `demos/fourjs-house/` — Blender-authored GLB house with CC0 Poly Haven PBR textures.
  - `index.html` + `app.js`: browser viewer using `build/three.webgpu.js` (OrbitControls, presets, day/night, metrics).
  - `native-server.mjs` + `native.html`: hybrid - renders with native Rust+wgpu, streams frames to browser controls.
  - `native-viewer/`: standalone Rust winit+wgpu viewer for accurate FPS (no browser). Build with `cargo build --release`.
- `demos/architectural-house/` — headless native-wgpu procedural apartment (PNG output).

See `demos/fourjs-house/README.md` for run instructions.

## Native backend

The native addon lives in `native/` (Rust, `wgpu`, napi-rs cdylib) and exposes `WGPUBackend`/device helpers used by `src/renderers/wgpu/`.

```sh
cd native
cargo build --release
# produces native/fourjs_wgpu.node
```

## Upstream three.js

FourJS is based on [mrdoob/three.js](https://github.com/mrdoob/three.js). Upstream docs/examples/manual still apply for the web renderer.

- [three.js Examples](https://threejs.org/examples/) — [Docs](https://threejs.org/docs/) — [Manual](https://threejs.org/manual/)

## Cloning

```sh
git clone https://github.com/shashank9666/FourJS.git
```

### Change log

[Releases](https://github.com/shashank9666/FourJS/releases)
