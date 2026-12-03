# Architecture

## Overview

FourJS is a three.js fork with two runtime targets:

1. **Web runtime** - standard three.js/WebGPU build (`build/three.webgpu.js`) running in browsers via `navigator.gpu`.
2. **Native runtime** - Rust `wgpu` backend (`native/fourjs_wgpu.node`) running in Node or native apps via Vulkan/Metal/DX12.

The goal is to share scene/assets and engine concepts while allowing native execution without browser WebGPU limits.

## Key paths

| Path | Role |
|---|---|
| `build/` | Three.js/FourJS browser builds |
| `src/renderers/wgpu/` | JS-side native wgpu renderer/backend wrappers |
| `native/` | Rust napi-rs cdylib (`fourjs_wgpu.node`) |
| `demos/` | Demo apps and assets |
| `test/` | Benchmarks and validation scripts |
| `documentation/` | FourJS-maintained documentation |

## Native rendering stack

```
App / Demo (Node or Rust)
  -> src/renderers/wgpu/WGPUBackend.js (JS wrapper) or direct Rust
  -> native/fourjs_wgpu.node (napi-rs)
  -> wgpu (Rust)
  -> Vulkan / Metal / DX12 / GL
```

## Browser rendering stack

```
Browser HTML demo
  -> build/three.webgpu.js
  -> WebGPURenderer
  -> navigator.gpu (browser WebGPU API)
  -> browser GPU backend
```

## Important distinction

- **Browser WebGPU API** is not the same as FourJS's **native Rust wgpu addon**.
- `build/three.webgpu.js` is correct for browser demos.
- `native/fourjs_wgpu.node` is correct for Node/headless/native performance paths.

## Asset workflow

Preferred demo workflow:

1. Author scene in Blender.
2. Export GLB with PBR textures.
3. Load in browser demo (WebGPU build) or native demo (wgpu backend).
4. Measure with honest metrics and note backend/runtime.