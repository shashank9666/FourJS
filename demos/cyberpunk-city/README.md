# FourJS Cybercity Render Tests

An interactive WebGPU render test scene for daylight PBR materials, HDR lighting, vehicle orientation, skinned character animation, emissive blast effects, focus, and motion vectors. It is a test scene, not an audio or video export.

## Run

From the repository root:

```powershell
node demos/fourjs-house/tools/serve.mjs --port 8085
```

Open `http://localhost:8085/demos/cyberpunk-city/index.html`. The page uses the pinned GSAP 3.15.1 browser build from jsDelivr for camera easing.

## Controls

- `1`: jump to daylight PBR and HDR environment
- `2`: jump to car heading and character root motion
- `3`: jump to skinned character clips and camera focus
- `4`: jump to blast VFX and emissive bloom
- `5`: jump to rack focus, FXAA, and motion vectors
- `Space`: pause or resume playback

The complete 60-second sequence starts automatically and loops continuously. Number keys jump to a test while playback continues. The character tests use the Soldier clips `Idle`, `Walk`, and `Run`, plus RobotExpressive clips including `Wave`, `Running`, `WalkJump`, `Walking`, `Punch`, `Jump`, `Death`, and `ThumbsUp`.

The render path combines WebGPU MSAA, FXAA, emissive bloom, depth of field, and a low-strength velocity-buffer motion blur. No sound effects are included.
