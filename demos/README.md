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
  fourjs-house/            browser, native desktop and hybrid GLB viewers
    index.html
    app.js
    styles.css
    native-viewer/         standalone Rust/wgpu viewer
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
- Only the headless and hybrid Node.js demos need the [native addon](../native/README.md). The browser and standalone desktop viewers do not.
- Run a demo from the repository root, e.g. `node demos/architectural-house/house.mjs`.

Benchmarks and test harnesses remain in `test/`.
