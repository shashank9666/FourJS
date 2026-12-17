# Native Render Test Scenes

This pack isolates the standalone Rust/wgpu viewer. The GLBs and a fixed studio HDR environment are generated into a temporary output folder, so no binary fixtures need to be checked in.

## Build and launch

From the repository root in PowerShell:

```powershell
node demos/fourjs-house/native-viewer/test-scenes/build-scenes.mjs .tmp-render-tests

$env:FOURJS_CINEMATIC_CAMERA_ENABLED = '0'
$env:FOURJS_CHARACTER_ANIMATION_ENABLED = '0'
$env:FOURJS_SSR_ENABLED = '0'
$env:FOURJS_SSGI_ENABLED = '0'
$env:FOURJS_SSAO_ENABLED = '0'
$env:FOURJS_BLOOM_ENABLED = '0'
$env:FOURJS_SHADOWS_ENABLED = '0'
$env:FOURJS_TAA_ENABLED = '0'
$env:FOURJS_FXAA_ENABLED = '0'
$env:FOURJS_EXPOSURE = '1'

cargo run --release --manifest-path demos/fourjs-house/native-viewer/Cargo.toml -- .tmp-render-tests/01-geometry-background.glb
```

Close the viewer between runs. Use the same window size and camera for comparisons. The environment file is found beside each GLB.

## Cases

| Scene | Isolates | What to inspect |
| --- | --- | --- |
| `01-geometry-background.glb` | Geometry, depth, culling, and empty background | All three cubes should be solid and the floor should cover the lower view. Empty pixels beyond the floor are intentional background. |
| `02-pbr-roughness-metalness.glb` | Metallic and roughness response | Compare the five spheres from smooth dielectric to rough metal. Changes should be gradual and ordered. |
| `03-texture-color-space.glb` | Base color texture sampling and image reuse | Compare the same four-color image on both panels. The right panel deliberately reuses it as a metallic-roughness map to expose per-image color-space handling. |
| `04-emission-bloom-exposure.glb` | Emissive response, exposure, and bloom | First use the baseline above. Then enable bloom alone and compare the three emissive levels. |
| `05-alpha-modes.glb` | MASK cutoff and BLEND compositing/depth | Check that the masked panel preserves its cutout and that the blended panel shows the backing through it. |
| `06-skinned-animation.glb` | Skinning, animation, TAA, and animated shadows | Enable character animation, then compare TAA and shadows independently. |

The character fixture is copied from the repository's `Soldier.glb` when the generator runs.

## One-variable comparisons

Run a scene once with all effects disabled, then change only the setting being investigated. For example, for the animated character:

```powershell
$env:FOURJS_CHARACTER_ANIMATION_ENABLED = '1'
cargo run --release --manifest-path demos/fourjs-house/native-viewer/Cargo.toml -- .tmp-render-tests/06-skinned-animation.glb

$env:FOURJS_TAA_ENABLED = '1'
cargo run --release --manifest-path demos/fourjs-house/native-viewer/Cargo.toml -- .tmp-render-tests/06-skinned-animation.glb
```

Reset each variable to `'0'` before changing to a different effect. Available test controls are `FOURJS_CINEMATIC_CAMERA_ENABLED`, `FOURJS_CHARACTER_ANIMATION_ENABLED`, `FOURJS_SSAO_ENABLED`, `FOURJS_SSR_ENABLED`, `FOURJS_SSGI_ENABLED`, `FOURJS_SHADOWS_ENABLED`, `FOURJS_TAA_ENABLED`, `FOURJS_FXAA_ENABLED`, `FOURJS_BLOOM_ENABLED`, `FOURJS_EXPOSURE`, `FOURJS_AGX_ENABLED`, `FOURJS_SATURATION`, and `FOURJS_CONTRAST`. Use `FOURJS_AGX_ENABLED=0`, `FOURJS_SATURATION=1`, and `FOURJS_CONTRAST=1` to compare the direct tone mapper output without the extra color adjustments.

Record the scene, enabled effect, and whether the artifact appears. A defect visible in the geometry or base-color cases with post effects disabled points earlier in the pipeline; one that appears only after enabling a single effect narrows the cause to that stage.
