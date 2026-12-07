---
name: fourjs
description: Run, troubleshoot, or extend FourJS browser, native desktop, hybrid, and headless rendering demos. Use for GLB scenes, FourJS Rust/wgpu setup, and locating renderer-specific optimization code.
---

# FourJS

Work from the FourJS checkout, not upstream three.js. Look for `native/Cargo.toml` and `demos/fourjs-house/`; run from the repo root.

| Target | Run | Verify |
| --- | --- | --- |
| Browser | `node demos/fourjs-house/tools/serve.mjs`; open `http://localhost:8085/demos/fourjs-house/index.html` | GLB loads; backend badge shows WebGPU or WebGL2. |
| Native desktop | `cargo run --release --manifest-path demos/fourjs-house/native-viewer/Cargo.toml -- demos/fourjs-house/assets/house.glb` | The viewer opens a window and draws the scene. No Node addon is needed. |
| Headless Node.js | Follow [native addon setup](../../../native/README.md); run `node test/wgpu-headless-test.mjs`, then `node demos/architectural-house/house.mjs` | The smoke test prints an adapter and orange center pixel; the demo writes PNGs. |
| Native with browser controls | Build the addon; run `node demos/fourjs-house/tools/native-server.mjs` and open `http://localhost:8085/demos/fourjs-house/native.html` | Camera input changes the streamed image. Its frame rate includes PNG readback, encoding and delivery. |

- Verify the bundled GLB first, then substitute the new asset. Pass an explicit GLB path to the native viewer when launching from the repo root. Browser camera presets may depend on mesh names in the house model.
- Edit `demos/fourjs-house/app.js` for the browser scene or `demos/fourjs-house/native-viewer/src/main.rs` for the desktop viewer. For headless Node features, follow `src/renderers/wgpu/WGPUBackend.js` into `native/src/lib.rs`.
- Consult the [optimization inventory](../../../OPTIMIZATION_TECHNIQUES.md) to find code. Verify that a feature runs in the chosen path before claiming it is active. For comparisons, keep scene, renderer, resolution and quality fixed; distinguish GPU timings from whole-frame latency.
- Run the affected demo after changes. Report any check blocked by a missing adapter, display or asset; don't claim the render worked without seeing it.
