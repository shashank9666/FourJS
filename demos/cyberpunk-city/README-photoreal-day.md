# Photoreal Daytime Cybercity (native FourJS)

This is a renderer test scene for the Rust/wgpu viewer. It uses tiled 1K base-color, OpenGL normal, and roughness maps from Poly Haven, a real outdoor sky HDRI, and a detailed street block with recessed glazing, metal mullions, balconies, facade bands, rooftop mechanical equipment, curbs, crosswalks, streetlights, and a skyline that continues toward the horizon. Geometry is merged by material to keep the diagnostic scene light enough to iterate.

## Build and run

From the repository root in PowerShell:

```powershell
node demos/cyberpunk-city/fetch-photoreal-assets.mjs
node demos/cyberpunk-city/build-photoreal-day.mjs

$env:FOURJS_CINEMATIC_CAMERA_ENABLED = '0'
$env:FOURJS_TIME_OF_DAY = '13'
$env:FOURJS_SUN_INTENSITY = '0.9'
$env:FOURJS_AMBIENT_INTENSITY = '0.65'
$env:FOURJS_EXPOSURE = '1.0'
$env:FOURJS_VIGNETTE = '0'
$env:FOURJS_AGX_ENABLED = '0'
$env:FOURJS_SATURATION = '1'
$env:FOURJS_CONTRAST = '1'
$env:FOURJS_SHADOWS_ENABLED = '1'
$env:FOURJS_BLOOM_ENABLED = '1'
$env:FOURJS_TAA_ENABLED = '0'
$env:FOURJS_FXAA_ENABLED = '1'
$env:FOURJS_SSAO_ENABLED = '0'
$env:FOURJS_SSR_ENABLED = '0'
$env:FOURJS_SSGI_ENABLED = '0'

cargo run --release --manifest-path demos/fourjs-house/native-viewer/Cargo.toml -- .tmp-photoreal-cybercity/07-photoreal-cybercity-day.glb
```

The default camera points at the intersection. Drag to orbit and scroll to zoom. The stable baseline uses FXAA; TAA is off because its current temporal resolve causes visible subpixel camera jitter in this scene. To check that artifact, toggle `FOURJS_TAA_ENABLED` to `1` with the same camera and compare. Bloom remains on for the daylight post-processing baseline; toggle `FOURJS_BLOOM_ENABLED` separately when measuring its contribution. `FOURJS_TIME_OF_DAY` uses a 24-hour value. The native viewer reads the HDRI from beside the GLB as `env_1k.hdr`.

## Asset sources

The four 1K PBR sets and daylight HDRI are CC0 assets from Poly Haven:

- [Asphalt 02](https://polyhaven.com/a/asphalt_02)
- [Brick Wall 001](https://polyhaven.com/a/brick_wall_001)
- [Concrete Floor Worn 001](https://polyhaven.com/a/concrete_floor_worn_001)
- [Corrugated Iron 02](https://polyhaven.com/a/corrugated_iron_02)
- [Kloppenheim 06 Pure Sky](https://polyhaven.com/a/kloppenheim_06_puresky)

The maps are embedded into the generated GLB. The downloaded source maps and HDRI stay under `assets/` so the scene can be rebuilt without modifying other demos.
