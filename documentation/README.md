# FourJS Documentation

This folder contains FourJS-specific documentation. Upstream three.js docs remain in `docs/`.

## Contents

| Document | Description |
|---|---|
| [Architecture](./architecture.md) | FourJS runtime targets, repo layout, and how native/web paths fit together |
| [Native Backend](./native-backend.md) | Rust+wgpu native addon, WGPUBackend API, build/rebuild, native rendering path |
| [Demos](./demos.md) | All demos, how to run them, what they prove |
| [Benchmarks](./benchmarks.md) | V0.10-V0.14 benchmarks and test scripts |
| [Performance](./performance.md) | Measured results, browser vs native, bottlenecks, optimization notes |

## Project status

- Branch: `fourjs`
- Upstream: `mrdoob/three.js`
- Native backend: `native/fourjs_wgpu.node` (Rust, wgpu, napi-rs)
- Current validated native finding: same house scene ~120-300 FPS in native winit+wgpu viewer vs ~5-30 FPS in browser-stream hybrid (Quadro P1000, Vulkan).