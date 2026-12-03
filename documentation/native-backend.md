# Native Backend

## Location

- Rust source: `native/src/lib.rs`
- Cargo: `native/Cargo.toml`
- Built addon: `native/fourjs_wgpu.node`
- JS wrapper: `src/renderers/wgpu/WGPUBackend.js`

## Build

```sh
cd native
cargo build --release
# copy target/release/fourjs_wgpu.dll to native/fourjs_wgpu.node on Windows
```

The repo currently expects `native/fourjs_wgpu.node` to be present for Node native demos.

## Exposed capabilities (selected)

The native addon exposes wgpu device/buffer/texture/pipeline/render-pass helpers. Recent additions include:

- `writeTexture` - generic RGBA8 texture upload
- `createTexturedPipeline` / `createTexturedBindGroup` / `createTexturedShadowPipeline` - 32-byte vertex layout (`pos3, normal3, uv2`) for GLB-style textured rendering
- `renderGeometryBatch` / `renderShadowBatch` - multi-draw in a single render pass (major pass-overhead reduction)
- `renderGeometry` / `renderShadowDraw` - per-draw pass with `clear` flag

## JS wrapper

`src/renderers/wgpu/WGPUBackend.js` wraps native device calls and provides convenience methods used by demos/benchmarks.

## Usage patterns

### Headless Node (low-level)

Used by `demos/architectural-house/house.mjs`: create buffers/textures, render, `copyTextureToBuffer`, `readBuffer`, write PNG.

### Hybrid browser control

Used by `demos/fourjs-house/tools/native-server.mjs`: Node renders with native backend, browser sends camera controls, server streams PNG frames. Good for control/UI, not for accurate FPS.

### Native window (accurate FPS)

Used by `demos/fourjs-house/native-viewer/`: winit+wgpu window, direct swapchain present, no readback/encode. This is the accurate performance baseline.