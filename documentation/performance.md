# Performance Notes

## Key measurement (FourJS house scene)

Scene: `demos/fourjs-house/assets/house.glb` (203 meshes, 16 PBR materials, 18 embedded textures), Quadro P1000, Vulkan.

| Runtime | Observed FPS | Why |
|---|---:|---|
| Native Rust viewer (winit + wgpu swapchain) | ~120-300 | Direct GPU present, no readback/encode/network |
| Browser hybrid (native render + PNG stream to browser) | ~5-30 | Per-frame readback + PNG encode + HTTP + browser decode |

## What the hybrid proved

- The native Rust+wgpu backend can render the GLB correctly through Vulkan.
- Batching render passes mattered: ~406 passes/frame -> 2 passes/frame.
- After batching, the remaining limit was transport, not scene submission.

## Bottlenecks found

1. **Per-draw render pass overhead** - fixed by `renderGeometryBatch`/`renderShadowBatch`.
2. **Readback + CPU encode** - `copyTextureToBuffer` + `readBuffer` + PNG deflate.
3. **HTTP/stream latency** - request/response or multipart transfer and browser decode.
4. **Per-primitive uniform updates** - 203 small writes/frame; can be packed into dynamic buffer.

## Guidance

- Use **native windowed path** for accurate FPS/perf claims.
- Use **browser path** for accessibility/demos; label backend honestly.
- For realtime native-to-browser, use video/low-latency transport or native-embedded surface, not PNG over HTTP.