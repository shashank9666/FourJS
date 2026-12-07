# Native Node addon

The headless and hybrid Node.js demos use the Rust/wgpu addon. The standalone Rust desktop viewer does not.

From the repo root, with Rust/Cargo and Node.js installed, build the library:

```sh
cargo build --release --manifest-path native/Cargo.toml
```

Copy the output to `native/fourjs_wgpu.node`. Cargo keeps its normal shared-library extension; the commands below assume the default target directory.

**Windows (PowerShell)**
```powershell
Copy-Item native/target/release/fourjs_wgpu.dll native/fourjs_wgpu.node
```

**Linux**
```sh
cp native/target/release/libfourjs_wgpu.so native/fourjs_wgpu.node
```

**macOS**
```sh
cp native/target/release/libfourjs_wgpu.dylib native/fourjs_wgpu.node
```

Use matching Node.js and addon architectures. If Cargo's target directory is overridden, copy from that directory instead.

```sh
node test/wgpu-headless-test.mjs
```

The smoke test should print the selected adapter and an orange center pixel (approximately `[255, 51, 0, 255]`). If the addon cannot load, check its location and architecture; if the adapter cannot initialize, check GPU and driver availability. Leave the generated binary out of Git.
