# FourJS

FourJS is a [three.js fork](https://github.com/mrdoob/three.js) with a native Rust/wgpu rendering backend. It supports browser scenes, a standalone desktop viewer and headless rendering through a Node addon.

## Quick start

```sh
git clone --depth 1 --branch fourjs https://github.com/shashank9666/FourJS.git
cd FourJS
```

**Browser:** Run `node demos/fourjs-house/tools/serve.mjs`, then open http://localhost:8085/demos/fourjs-house/index.html. It uses browser WebGPU with a WebGL2 fallback, not the native addon.

**Native desktop:** With Rust/Cargo, a GPU driver and a desktop session, run:

```sh
cargo run --release --manifest-path demos/fourjs-house/native-viewer/Cargo.toml -- demos/fourjs-house/assets/house.glb
```

**Headless Node.js:** Follow the [native addon setup](native/README.md), then run `node demos/architectural-house/house.mjs` to render the apartment to PNGs.

## Agent skill

The [FourJS skill](.agents/skills/fourjs/SKILL.md) helps coding agents pick a renderer, run the demos, and find the relevant source. In Codex, open this checkout and try **`$fourjs Help me run the native house viewer`**. In other [Agent Skills](https://agentskills.io/specification)-compatible tools, copy the `fourjs` skill folder into the tool's skills directory and use it from this checkout.

## Project map

- [Demos](demos/README.md): browser, native desktop, hybrid and headless.
- [House demo guide](demos/fourjs-house/README.md): controls, launch commands and renderer differences.
- [Optimization techniques](OPTIMIZATION_TECHNIQUES.md): rendering and scene helpers.
- [Three.js manual](https://threejs.org/manual/) and [examples](https://threejs.org/examples/): upstream browser workflows.

FourJS is a rendering project, not a complete game engine.
