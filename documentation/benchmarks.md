# Benchmarks

## V0.10 - Split-Sum IBL

- `test/validate-ibl.mjs`
- Native wgpu backend, BRDF LUT / IBL validation

## V0.11 - TAA + Temporal Upscaling

- `test/benchmark-v011-taa.mjs`
- `test/validate-taa.mjs`
- Halton jitter, depth-based reprojection, history clamp, neighborhood clamp, disocclusion rejection, temporal upscaling

## V0.12 - GPU-Driven Meshlets

- `test/benchmark-v012-meshlets.mjs`
- GPU culling/meshlet path, draw reduction, frustum/occlusion style tests

## V0.13 - Temporal Stability

- `test/benchmark-v013-temporal.mjs`
- Focus on stability/flicker behavior in temporal pipeline

## V0.14 - Dynamic Resolution

- `test/benchmark-v014-dynamic-resolution.mjs`
- `src/renderers/wgpu/DynamicResolution.js`
- Adaptive render scale / dynamic resolution behavior

## Running

Run from repo root with Node. Many benchmarks require `native/fourjs_wgpu.node` and a working GPU adapter.

```sh
node test/benchmark-v011-taa.mjs
node test/benchmark-v013-temporal.mjs
node test/benchmark-v014-dynamic-resolution.mjs
```