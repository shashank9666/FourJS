# Demos

## demos/fourjs-house

Blender-authored house with CC0 Poly Haven PBR textures.

### Assets

- `assets/house.glb` - exported GLB (203 meshes, 16 materials, 18 textures)
- `assets/house.blend` - Blender source
- `assets/textures/` - CC0 source maps
- `assets/TEXTURE_CREDITS.md` - texture credits
- `tools/fetch-textures.mjs` - downloads Poly Haven textures
- `tools/build_house.py` - Blender 5.3 headless build/export

### 1. Browser WebGPU viewer

```sh
node demos/fourjs-house/tools/serve.mjs
# http://localhost:8085/demos/fourjs-house/index.html
```

Uses `build/three.webgpu.js` + `GLTFLoader` + `OrbitControls`. Shows FPS, draw calls, triangles, resolution, lights, texture VRAM estimate. Has day/night, quality presets, camera presets. Reports browser WebGPU API honestly.

### 2. Native wgpu hybrid

```sh
node demos/fourjs-house/tools/native-server.mjs
# http://localhost:8085/demos/fourjs-house/native.html
```

Renders on Node with `native/fourjs_wgpu.node` (Rust+wgpu). Browser sends controls over HTTP; server streams PNG frames. Useful for proving native backend, but FPS is limited by readback/encode/stream.

### 3. Native Rust viewer (accurate FPS)

```sh
cd demos/fourjs-house/native-viewer
cargo build --release
.\target\release\fourjs-house-viewer.exe ..\assets\house.glb
```

Direct winit+wgpu window. No browser, no readback. Observed ~120-300 FPS on same scene (Quadro P1000, Vulkan).

## demos/architectural-house

Headless native-wgpu procedural apartment rendered to PNGs.

```sh
node demos/architectural-house/house.mjs
```

Outputs `house-living.png` and `house-bedroom.png`. Uses WGPUBackend directly with custom geometry and lighting shader.