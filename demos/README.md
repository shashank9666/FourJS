# FourJS demos

Every demo lives in its own subfolder here:

```
demos/
  architectural-house/     headless native-wgpu procedural apartment
    house.mjs
    png.mjs
    README.md
    house-living.png      (generated)
    house-bedroom.png     (generated)
  fourjs-house/            browser demo: Blender-authored GLB + PBR + orbit controls
    index.html
    app.js
    styles.css
    assets/
      house.glb           Blender export, CC0 textures embedded
      house.blend         editable source
      textures/           Poly Haven CC0 source maps
    tools/                texture fetch, Blender build, preview render, static server
    README.md
```

Conventions:

- `demos/<demo-name>/` contains all source assets for that demo.
- Generated images and other outputs stay inside the demo's own subfolder.
- Demos use the native `fourjs-wgpu` addon, built from `native/` with `cargo build --release` (the resulting DLL is copied to `native/fourjs_wgpu.node` on Windows).
- Run a demo from the repository root, e.g. `node demos/architectural-house/house.mjs`.

Benchmarks and test harnesses remain in `test/`.
