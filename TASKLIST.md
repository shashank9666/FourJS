# FourJS → UE5-Level Realism: Huge Tasklist

> Status: **tasklist created; no rendering work has been implemented by this file.**  
> Repo: FourJS fork of three.js `0.187.0`, WebGPU + WebGL + native Rust `wgpu`.  
> Goal: attain **UE5-level realism**, not merely rename existing features.  
> Keep diffs minimal, match repo style, don't commit `build/` or `docs/` (see `AGENTS.md`).

---

## 0. Ground truth / inventory

### 0.1 What FourJS/three.js r187 already has (completed baseline)

These are **not** missing tasks. They are the current baseline to build on. Every future task should reference these files instead of reimplementing from scratch.

#### Physically based materials

- [x] `src/materials/MeshPhysicalMaterial.js`
- [x] `src/materials/nodes/MeshPhysicalNodeMaterial.js`
- [x] `src/materials/MeshStandardMaterial.js`
- [x] `src/materials/nodes/MeshStandardNodeMaterial.js`
- [x] `src/materials/nodes/MeshSSSNodeMaterial.js`
- [x] `src/materials/nodes/MeshToonMaterial.js` / `MeshToonNodeMaterial`
- [x] `src/materials/nodes/VolumeNodeMaterial.js`
- [x] `src/nodes/functions/PhysicalLightingModel.js`
- [x] `src/nodes/functions/ToonLightingModel.js`
- [x] `src/nodes/functions/VolumetricLightingModel.js`
- [x] `src/nodes/functions/BSDF/*`: `BRDF_GGX`, `D_GGX`, `D_GGX_Anisotropic`, `F_Schlick`, `Schlick_to_F0`, `BRDF_Lambert`, `BRDF_Sheen`, `BRDF_EON`, `V_GGX_SmithCorrelated`, `V_GGX_SmithCorrelated_Anisotropic`, `DFGLUT`, `EnvironmentBRDF`, `EnvironmentBRDF_MultiScattering`, `LTC_Evaluate`, `LTC_Evaluate_Volume`, `LTC_Uv`, `ShadowMaskModel`, etc.
- [x] Metalness / roughness
- [x] Clearcoat + clearcoat roughness + clearcoat normal
- [x] Sheen + sheen color + sheen roughness
- [x] Transmission + thickness + IOR + attenuation color + attenuation distance
- [x] Specular color + specular intensity
- [x] Anisotropy + anisotropy rotation + anisotropy map
- [x] Iridescence + iridescence IOR + iridescence thickness + iridescence thickness map
- [x] Dispersion
- [x] Retroreflectivity / retroreflection
- [x] Diffuse roughness + diffuse roughness map
- [x] Normal maps + bump maps + displacement maps
- [x] ORM-style texture maps (user-provided channels)
- [x] `envMapIntensity`
- [x] `side`, `transparent`, alpha test / alpha hash style material controls where present in base `Material`
- [x] TSL / node graph custom shading: `three/tsl`, `src/nodes/`, `NodeMaterial`, `Mesh*NodeMaterial`
- [x] `examples/jsm/shaders/SubsurfaceScatteringShader.js`
- [x] Approximate subsurface scattering in `MeshSSSNodeMaterial`: `thicknessColorNode`, `thicknessDistortionNode`, `thicknessAmbientNode`, `thicknessAttenuationNode`, `thicknessPowerNode`, `thicknessScaleNode`
- [x] **Correction:** `examples/jsm/tsl/display/SSSNode.js` is **Screen-Space Shadows / contact shadows**, not subsurface scattering.
- [x] **Correction:** subsurface scattering is `MeshSSSNodeMaterial` + `SubsurfaceScatteringShader`, not `SSSNode`.

#### Image-based lighting / environment

- [x] `src/nodes/pmrem`
- [x] `src/renderers/common/PMREMGenerator.js`
- [x] `src/nodes/lighting/EnvironmentNode.js`
- [x] `src/nodes/lighting/BasicEnvironmentNode.js`
- [x] `src/nodes/lighting/BasicLightMapNode.js`
- [x] `src/nodes/lighting/BasicLightMapNode` lightmap support
- [x] `src/cameras/CubeCamera.js`
- [x] `examples/jsm/environments/RoomEnvironment.js`
- [x] `examples/jsm/environments/ColorEnvironment.js`
- [x] `examples/jsm/environments/DebugEnvironment.js`
- [x] `examples/jsm/utils/GroundedSkybox.js` / `src/... GroundedSkybox`
- [x] `examples/jsm/objects/GroundedSkybox.js`
- [x] HDR environment maps
- [x] Equirectangular / cubemap environment maps
- [x] `scene.background`, `scene.environment`, `scene.backgroundIntensity`, `scene.environmentIntensity` where present
- [x] Split-sum IBL in FourJS native `src/renderers/wgpu/WGPUIBL.js`
- [x] `BRDF_LUT_WGSL`
- [x] `EQUIRECT_TO_CUBE_WGSL`
- [x] `IRRADIANCE_CONV_WGSL`
- [x] `PREFILTER_WGSL`
- [x] Native session note: original V0.10 IBL was analytic per-fragment; later `WGPUIBL.js` adds texture-prefilter path, BRDF LUT, irradiance convolution, prefiltered specular; still verify runtime cost.

#### Lights

- [x] `src/lights/AmbientLight.js`
- [x] `src/lights/HemisphereLight.js`
- [x] `src/lights/DirectionalLight.js`
- [x] `src/lights/PointLight.js`
- [x] `src/lights/SpotLight.js`
- [x] `src/lights/RectAreaLight.js`
- [x] `src/lights/LightProbe.js`
- [x] `src/lights/webgpu/*`
- [x] `src/nodes/lighting/AmbientLightNode.js`
- [x] `src/nodes/lighting/DirectionalLightNode.js`
- [x] `src/nodes/lighting/PointLightNode.js`
- [x] `src/nodes/lighting/SpotLightNode.js`
- [x] `src/nodes/lighting/RectAreaLightNode.js`
- [x] `src/nodes/lighting/HemisphereLightNode.js`
- [x] `src/nodes/lighting/LightProbeNode.js`
- [x] `src/nodes/lighting/IrradianceNode.js`
- [x] `src/nodes/lighting/OcclusionAwareIrradianceNode.js`
- [x] `src/nodes/lighting/IESSpotLightNode.js`
- [x] `src/nodes/lighting/ProjectorLightNode.js`
- [x] `src/nodes/lighting/AONode.js`
- [x] IES profiles
- [x] Projector lights
- [x] LTC area lights
- [x] Clustered / Forward+ lighting: `examples/jsm/tsl/lighting/ClusteredLightsNode.js`, `examples/jsm/lighting/ClusteredLighting.js`
- [x] Dynamic lights: `examples/jsm/tsl/lighting/DynamicLightsNode.js`, `examples/jsm/lighting/DynamicLighting.js`
- [x] `examples/jsm/tsl/lighting/LightProbeGridNode.js`
- [x] `examples/jsm/lighting/LightProbeGrid.js`
- [x] `examples/jsm/lighting/LightProbeGridWebGL.js`
- [x] `examples/jsm/lighting/LightProbeGridUtils.js`
- [x] **Correction:** `LightProbeGrid` is an **irradiance probe grid**, not a UE5 Lumen radiance cache.
- [x] **Correction:** no `SkyLight` object; `scene.environment` + `CubeCamera` + `PMREM` + `HemisphereLight` can approximate.

#### Global illumination / reflections / AO

- [x] `examples/jsm/tsl/display/SSGINode.js`: screen-space GI, temporal rotations, `sliceCount`, `stepCount`, recommended presets
- [x] `examples/jsm/tsl/display/SSRNode.js`: screen-space reflections
- [x] `examples/jsm/tsl/display/SSAONode.js`
- [x] `examples/jsm/tsl/display/GTAONode.js`
- [x] `examples/jsm/tsl/display/SSSNode.js`: screen-space shadows / contact shadows, single directional light, max ~1m recommended
- [x] `examples/jsm/tsl/display/DenoiseNode.js`
- [x] `examples/jsm/tsl/display/RecurrentDenoiseNode.js`
- [x] `examples/jsm/tsl/display/TemporalReprojectNode.js`
- [x] `examples/jsm/tsl/display/ReprojectedBeautyNode.js`
- [x] `examples/jsm/tsl/display/BilateralBlurNode.js`
- [x] `examples/jsm/tsl/display/GaussianBlurNode.js`
- [x] `examples/jsm/tsl/display/boxBlur.js`
- [x] `examples/jsm/tsl/display/depthAwareBlend.js`
- [x] `examples/jsm/tsl/display/depthAwareBlur.js`
- [x] `examples/jsm/tsl/utils/traceLinear.js`
- [x] `examples/jsm/postprocessing/SSRPass.js`
- [x] `examples/jsm/postprocessing/SSAOPass.js`
- [x] `examples/jsm/postprocessing/GTAOPass.js`
- [x] `examples/jsm/shaders/SSRShader.js`
- [x] `examples/jsm/shaders/SSAOShader.js`
- [x] `examples/jsm/shaders/GTAOShader.js`
- [x] `examples/jsm/shaders/PoissonDenoiseShader.js`
- [x] `examples/jsm/shaders/SubsurfaceScatteringShader.js`
- [x] `examples/jsm/objects/Reflector.js`
- [x] `examples/jsm/objects/ReflectorForSSRPass.js`
- [x] `examples/jsm/objects/Refractor.js`
- [x] `src/nodes/lighting/AONode.js`
- [x] `src/nodes/lighting/OcclusionAwareIrradianceNode.js`
- [x] `src/nodes/functions/ShadowMaskModel.js`
- [x] **Correction:** no core `SkyLight`, no UE5 Lumen.

#### Baked lighting / probes / voxel GI / ray tracing-lite

- [x] `examples/jsm/lighting/LightMapper.js`: baked lightmap pipeline, lightmap UVs (`uv1`), irradiance sources
- [x] `examples/jsm/lighting/RayTracedRadiosity.js`: **software BVH ray-traced radiosity** approximating diffuse GI as irradiance for `LightMapper`
- [x] `RayTracedRadiosity` uses `three-mesh-bvh/webgpu`: `BVHComputeData`, `rayIntersectionResultStruct`, `rayStruct`, `wgslTagFn`
- [x] `RayTracedRadiosity` details: cosine-distributed rays, BVH scene, cached bounces in lightmap, iterative solve, emissive surfaces + sky sampled with shadow rays, direct light left to materials, directional/point/spot indirect baked, emissive baked, background equirect/cube scaled by `scene.backgroundIntensity`, background colors ignored, texture maps ignored, all surfaces opaque, skinned/instanced/batched ignored for bounced color, meshes without `uv1` block light but don't reflect, lightmap UVs e.g. `unwrapUVs`
- [x] **Correction:** `RayTracedRadiosity` is **not real-time Lumen**; it's iterative lightmap/radiosity for `LightMapper`.
- [x] `examples/jsm/lighting/vxgi/VXGINode.js`
- [x] `examples/jsm/lighting/vxgi/VXGIVolume.js`
- [x] `examples/jsm/lighting/vxgi/VXGIConeTracer.js`
- [x] `examples/jsm/lighting/vxgi/VXGISceneCollector.js`
- [x] `VXGI` = voxel global illumination / voxel cone tracing style GI
- [x] `examples/jsm/utils/Raymarching.js`
- [x] `examples/jsm/tsl/utils/traceLinear.js`
- [x] `examples/jsm/tsl/utils/Raymarching.js`
- [x] `examples/jsm/utils/BufferGeometryUtils.js` raytracing/decals helpers
- [x] `src/nodes/gpgpu/*`
- [x] `src/renderers/common/ComputePipeline.js`, `StorageBuffer`, `StorageTexture`, `Storage3DTexture`, `StorageArrayTexture`, `StorageBufferAttribute`, `IndirectStorageBufferAttribute`, `atomicAdd`, `atomicMax`, `atomicStore`, `atomicLoad`, `atomicExchange`, `workgroupArray`, `workgroupBarrier`, etc.
- [x] **Correction:** no hardware ray tracing in core; `src/` has no `RayTracing`/`RTX` backend; WebGPU has no RT API here; `native/` uses `wgpu = "24"` but doesn't implement RT. Software BVH is the current fallback.
- [x] Community/example path tracing: `webgpu_renderer_pathtracer`, `three-gpu-pathtracer`, `three-mesh-bvh`
- [x] `GaussianSplat` / `examples/jsm/objects/GaussianSplat.js`
- [x] **Correction:** no `ReSTIR`, no `ReSTIR GI`, no `NFOR`, no `MegaLights`, no `DistanceField`, no `SDF`, no `DFAO`, no `DFGI`.

#### Shadows

- [x] `src/constants.js`: `BasicShadowMap = 0`, `PCFShadowMap = 1`, `PCFSoftShadowMap = 2`, `VSMShadowMap = 3`
- [x] `src/lights/LightShadow.js`, `DirectionalLightShadow`, `SpotLightShadow`, `PointLightShadow`
- [x] `src/nodes/lighting/ShadowNode.js`
- [x] `src/nodes/lighting/ShadowBaseNode.js`
- [x] `src/nodes/lighting/ShadowFilterNode.js`
- [x] `src/nodes/lighting/PointShadowNode.js`
- [x] `src/nodes/lighting/AnalyticLightNode.js`
- [x] `src/nodes/functions/ShadowMaskModel.js`
- [x] `src/materials/ShadowMaterial.js`, `MeshDepthMaterial`, `MeshDistanceMaterial`
- [x] Per-light shadow maps
- [x] PCF / PCFSoft / VSM
- [x] `examples/jsm/csm/CSM.js`: cascaded shadow maps
- [x] `examples/jsm/tsl/shadows/TileShadowNode.js`
- [x] `examples/jsm/tsl/shadows/TileShadowNodeHelper.js`
- [x] `examples/jsm/tsl/display/SSSNode.js`: contact shadows
- [x] `examples/jsm/objects/ShadowMesh.js`
- [x] FourJS native `src/renderers/wgpu/WGPUShadows.js`: sun CSM, point/spot shadow atlas, PCSS, comparison sampler, `computeCSMSplits`, `POINT_SHADOW_WGSL`, `PCSS_WGSL`
- [x] FourJS native `WGPUDeferredPipeline` shadows setting + `WGPUShadows`
- [x] Native session V0.8: 3-cascade CSM
- [x] Native `WGPUBackend` `createComparisonSampler`, `renderShadow`
- [x] **Correction:** no **Virtual Shadow Maps**; no cached page-based virtual shadow texture; no ray-traced shadows; no distance-field shadows in core. VSMShadowMap ≠ UE5 VSM.

#### Anti-aliasing / temporal / upscaling / motion vectors

- [x] `examples/jsm/tsl/display/TRAANode.js`
- [x] `examples/jsm/tsl/display/TAAUNode.js`
- [x] `examples/jsm/tsl/display/FSR1Node.js`
- [x] `examples/jsm/tsl/display/SMAANode.js`
- [x] `examples/jsm/tsl/display/FXAANode.js`
- [x] `examples/jsm/tsl/display/SSAAPassNode.js`
- [x] `examples/jsm/tsl/display/ReprojectedBeautyNode.js`
- [x] `examples/jsm/tsl/display/TemporalReprojectNode.js`
- [x] `examples/jsm/tsl/display/SharpenNode.js`
- [x] `examples/jsm/tsl/display/AfterImageNode.js`
- [x] `examples/jsm/postprocessing/TAARenderPass.js`
- [x] `examples/jsm/postprocessing/SMAAPass.js`
- [x] `examples/jsm/postprocessing/FXAAPass.js`
- [x] `examples/jsm/postprocessing/SSAARenderPass.js`
- [x] `examples/jsm/postprocessing/SSRPass.js`
- [x] `examples/jsm/shaders/FXAAShader.js`, `SMAAShader`, etc.
- [x] `src/nodes/accessors/VelocityNode.js`
- [x] `positionPrevious`
- [x] `mrt` `velocity`
- [x] `NodeMaterialObserver.needsVelocity`, `NodeBuilder.needsVelocity`
- [x] `Skeleton` velocity requirements / previous transforms
- [x] `PassNode` previous world matrix / `previousWorldMatrix`, `previous...`, `motion vectors`
- [x] `examples/jsm/tsl/display/MotionBlur.js`: `motionBlur(inputNode, velocity, numSamples=16)`
- [x] `examples/jsm/shaders/VelocityShader.js`
- [x] `examples/jsm/tsl/utils/TAAUtils.js`
- [x] `src/renderer` antialias / `WebGPU` `antialias`; render target `samples` where present
- [x] `renderer.setPixelRatio`, `setSize`, etc.
- [x] FourJS native TAA session V0.11–V0.14:
  - [x] Halton jitter
  - [x] world-position reconstruction from depth
  - [x] reprojection into previous frame
  - [x] depth-only + explicit per-object velocity
  - [x] second render target `rgba16float`
  - [x] current + previous transforms
  - [x] 3x3 neighborhood clamping
  - [x] YCoCg variance clipping
  - [x] disocclusion rejection
  - [x] previous-depth disocclusion
  - [x] world-position comparison current vs previous depth
  - [x] motion-dependent weighting / alpha increases with velocity
  - [x] history buffer + resolve→history copy
  - [x] camera cut reset
  - [x] `createTaaPipeline`, `createTaaVelocityPipeline`, `createTaaStablePipeline`, `createTaaBindGroup`, `createTaaVelocityBindGroup`, `createTaaStableBindGroup`, `createVelocityPipeline`, `renderVelocityTimed`, `renderTaaTimed`, `renderTaaStable...`, `copyTextureToTexture`, `copyBufferToBuffer`
  - [x] `TAA_VELOCITY_WGSL`
  - [x] `gVelocity` `rg16float`
  - [x] 0.75x temporal upscaling foundation
  - [x] full-resolution output from lower render target
  - [x] `src/renderers/wgpu/DynamicResolution.js`: `DynamicResolutionController`, EMA smoothing, CPU/GPU/frame time, bottleneck classification, hysteresis, cooldown, 8-frame cooldown, `target + 0.75ms`, `target - 1.5ms`, 1.2x ratio
  - [x] `src/renderers/wgpu/WGPUDeferredPipeline.js` uses TAA + velocity + bloom + post
- [x] **Correction:** no `TSR`, no `DLSS`, no `FSR2`, no `FSR3`, no `XeSS`, no reactive mask in core; `FSR1Node` is spatial; `TAAUNode` is TAA upscaling not full UE5 TSR. Dynamic resolution is native-only, not unified web `Renderer`.

#### Post-processing / transparency / output

- [x] `src/renderers/common/PostProcessing.js`
- [x] `src/renderers/common/RenderPipeline.js` / `RenderPipeline`
- [x] `src/renderers/common/DirectRenderPipeline.js`
- [x] `src/nodes/display/PassNode.js`
- [x] `src/nodes/display/RenderOutputNode.js`
- [x] `src/nodes/display/ToneMappingNode.js`
- [x] `src/nodes/display/ToneMappingFunctions.js`
- [x] `src/nodes/display/ColorAdjustment.js`
- [x] `src/nodes/display/ColorSpaceNode.js`, `ColorSpaceFunctions`
- [x] `src/nodes/display/DitherFunctions.js`
- [x] `src/nodes/display/PremultiplyAlphaFunctions.js`
- [x] `src/nodes/display/BlendModes.js`
- [x] `src/renderers/common/BlendMode.js`
- [x] `src/renderers/webgl/...` sorted transparency
- [x] `examples/jsm/tsl/display/BloomNode.js`
- [x] `examples/jsm/tsl/display/DepthOfFieldNode.js`
- [x] `examples/jsm/tsl/display/MotionBlur.js`
- [x] `examples/jsm/tsl/display/LensflareNode.js`
- [x] `examples/jsm/tsl/display/lensDirt.js`
- [x] `examples/jsm/tsl/display/ChromaticAberrationNode.js`
- [x] `examples/jsm/tsl/display/FilmNode.js`
- [x] `examples/jsm/tsl/display/Lut3DNode.js`
- [x] `examples/jsm/tsl/display/GodraysNode.js`
- [x] `examples/jsm/tsl/display/OITPassNode.js`
- [x] `examples/jsm/tsl/display/OutlineNode.js`
- [x] `examples/jsm/tsl/display/AfterImageNode.js`
- [x] `examples/jsm/tsl/display/SharpenNode.js`
- [x] `examples/jsm/tsl/display/FXAANode`, `SMAANode`, `SSAAPassNode`, etc.
- [x] `examples/jsm/postprocessing/UnrealBloomPass.js`, `BloomPass`, `BokehPass`, `OutputPass`, `LUTPass`, `FilmPass`, `AfterimagePass`, `SMAAPass`, `TAARenderPass`, `SSRPass`, `SSAOPass`, `GTAOPass`, `OutlinePass`, etc.
- [x] `examples/jsm/shaders/*`: `VignetteShader`, `RGBShiftShader`, `FilmShader`, `PoissonDenoiseShader`, `SubsurfaceScatteringShader`, `VolumeShader`, `SubsurfaceScatteringShader`, `ExposureShader`, `ColorCorrectionShader`, `HueSaturationShader`, `BrightnessContrastShader`, etc.
- [x] `examples/jsm/objects/Lensflare.js`, `LensflareMesh`
- [x] `OITPassNode` = **Weighted Blended OIT**; transparent `NormalBlending`, no transmission; MSAA WebGPU only; custom MRT not contributed by OIT-qualified objects
- [x] `MeshPhysicalMaterial.transmission` refractive translucency
- [x] **Tone mapping** `src/constants.js`: `NoToneMapping`, `LinearToneMapping`, `ReinhardToneMapping`, `CineonToneMapping`, `ACESFilmicToneMapping`, `AgXToneMapping`, `NeutralToneMapping`, `CustomToneMapping`
- [x] `renderer.toneMapping`, `renderer.toneMappingExposure`
- [x] `RenderOutputNode` applies tone mapping + output color space
- [x] **Output color space** / `outputColorSpace`, `RenderOutputNode`, `ColorSpaceNode`, `SRGBColorSpace`, etc.
- [x] HDR `RenderTarget`, `HalfFloatType`, etc.
- [x] `DepthOfFieldNode`: `textureNode`, `viewZNode`, `focusDistanceNode`, `focalLengthNode`, `bokehScaleNode`
- [x] `BokehPass` / `BokehShader`
- [x] `examples/jsm/shaders/ExposureShader`: simple exposure multiplier only
- [x] FourJS native `WGPUPost.js`, `WGPUDeferredPipeline`: `physicalExposure`, `ev100`, `physicalExposure`, `exposure`, `tonemap`, `bloomThreshold`, `bloomStrength`, `BLOOM_THRESHOLD_WGSL`, `BLOOM_BLUR_WGSL`, `COMPOSITE_WGSL`, `TAA_VELOCITY_WGSL`
- [x] Native `WGPUPost.physicalExposure`
- [x] **Correction:** no **auto exposure**, no **eye adaptation**, no **local exposure**, no **post-process volumes**, no **post-process materials**; `ExposureShader` is not adaptation; `DepthOfFieldNode` isn't physical aperture/sensor; no `AAM_TSR`.
- [x] **Correction:** `OITPassNode` isn't full UE5 separate translucency + refraction + sorted + OIT hybrid.

#### Atmosphere / fog / volume / water

- [x] `src/scenes/Fog.js`
- [x] `src/scenes/FogExp2.js`
- [x] `scene.fog`, `scene.fogNode`
- [x] `src/nodes/fog/Fog.js`: `rangeFogFactor`, `densityFogFactor`, `exponentialHeightFogFactor`, `fog`
- [x] `scene.background`, `scene.environment`
- [x] `examples/jsm/objects/Sky.js`
- [x] `examples/jsm/objects/SkyMesh.js`
- [x] `examples/jsm/objects/GroundedSkybox.js`
- [x] `examples/jsm/utils/GroundedSkybox.js`
- [x] `src/nodes/functions/VolumetricLightingModel.js`
- [x] `src/materials/nodes/VolumeNodeMaterial.js`
- [x] `src/nodes/functions/BSDF/LTC.js`: `LTC_Evaluate_Volume`
- [x] `examples/jsm/tsl/display/GodraysNode.js`
- [x] `src/nodes/functions/ShadowMaskModel.js`
- [x] `examples/jsm/objects/Water.js`
- [x] `examples/jsm/objects/Water2.js`
- [x] `examples/jsm/objects/WaterMesh.js`
- [x] `examples/jsm/objects/Water2Mesh.js`
- [x] `examples/jsm/shaders/WaterRefractionShader.js`
- [x] **Correction:** `Sky`/`SkyMesh` is **Preetham**, not UE5 `SkyAtmosphere`.
- [x] **Correction:** `exponentialHeightFogFactor` exists, but not full volumetric fog; no volumetric clouds; no `SkyLight`; no `SkyAtmosphere`; no `LocalFogVolume`; no `Heterogeneous Volumes`.
- [x] `VolumeNodeMaterial` raymarches volume lit by point/spot/rect; directional/ambient/environment ignored; `steps=25`, `offsetNode`, `scatteringNode`, `depthNode`, `depthTest=false`, `depthWrite=false`, `BackSide`
- [x] `Water2` etc. are shader addons, not UE5 `Single Layer Water` + water body system.

#### Geometry / Nanite-lite / GPU-driven

- [x] `src/objects/LOD.js`
- [x] `src/objects/InstancedMesh.js`
- [x] `src/objects/BatchedMesh.js`
- [x] `src/objects/SkinnedMesh.js`
- [x] `src/objects/Skeleton.js`
- [x] `src/objects/Mesh.js`
- [x] `examples/jsm/modifiers/SimplifyModifier.js`
- [x] `examples/jsm/utils/BufferGeometryUtils.js`
- [x] `src/core/BufferGeometry.js`, `BufferAttribute`, `Float32BufferAttribute`, etc.
- [x] `src/renderers/common/IndirectStorageBufferAttribute.js`
- [x] `src/renderers/common/StorageBufferAttribute.js`, `StorageInstancedBufferAttribute`, `StorageBuffer`, `StorageTexture`, `Storage3DTexture`, `StorageArrayTexture`
- [x] `examples/jsm/pipelines/MeshletDrawingPipeline.js`
- [x] `examples/jsm/pipelines/VisibilityBufferDrawingPipeline.js`
- [x] `examples/jsm/utils/MeshletGeometryUtils.js`
- [x] `MESHLET_SIZE = 64`
- [x] `meshopt_clusterizer`, `meshopt_simplifier`
- [x] `MeshoptClusterizer`, `MeshoptSimplifier`
- [x] `LOD_TARGETS`, `MAX_LODS = 6`, simplification `ratio`/`error`/`weights`/`flags`, `Regularize`, `RegularizeLight`, `Permissive`, `Prune`
- [x] GPU culling: `atomicAdd`, `atomicMax`, `atomicStore`, `atomicLoad`, `atomicExchange`, `drawIndexedIndirect`, `drawIndirect`, `workgroupId`, `localId`, `workgroupArray`, `workgroupBarrier`, `packHalf2x16`, `unpackHalf2x16`
- [x] `VisibilityBufferDrawingPipeline` visibility packing `TRIANGLE_INDEX_BITS=16`, `INSTANCE_INDEX_BITS=17`, `MAX_TRIANGLES`, `MAX_INSTANCES`, `MAX_HW_TRIANGLES=65536`, `MAX_INSTANCES=1<<24`, `CULLING_GROWTH`, `DEFAULT_MAX_BINDING_SIZE`, `boxInstanceIndex`, `materialInstanceIndex`, etc.
- [x] `StandardDrawingPipeline`, `DirectRenderPipeline`, `src/renderers/common/StandardDrawingPipeline.js`
- [x] `src/renderers/common/RenderBundles`, `RenderBundle`, `BundleGroup`
- [x] FourJS native V0.6 meshlet pipeline
- [x] FourJS native V0.12 GPU-driven meshlets: `createMeshletCullPipeline`, `createMeshletCullBindGroup`, normal-cone backface cull + frustum + distance LOD + Hi-Z, 3 visible lists, 3 `draw_indexed_indirect`, `renderLodIndirectTimedStages`, `renderLodIndirect...`, `copyBufferToBuffer`
- [x] FourJS native `src/renderers/wgpu/WGPUHiZ.js`, `HIZ_WGSL`
- [x] FourJS native `WGPUDeferredPipeline` `HIZ_WGSL`, Hi-Z
- [x] `displacementMap`
- [x] **Correction:** not full **Nanite**. No hardware mesh shaders; no `drawMeshlet`; no streaming; no auto material fallback; no Nanite displacement/tessellation; no skinned Nanite parity; no ray-traced Nanite LOD; no RVT. Session summary says "compute + indirect indexed draws, not hardware mesh shaders." Nanite mainly buys density/perf, not by itself guaranteed realism.
- [x] **Correction:** no Parallax Occlusion Mapping in core; no Runtime Virtual Texturing; no `DecalGeometry` deferred decals; `examples/jsm/geometries/DecalGeometry.js` is geometry decals.

#### FourJS native renderer

- [x] `README.md` FourJS native Rust + `wgpu`, `native/fourjs_wgpu.node`, N-API, `napi`, `pollster`, `wgpu v24`
- [x] `native/Cargo.toml`
- [x] `native/src/lib.rs`
- [x] `src/renderers/wgpu/WGPURenderer.js`
- [x] `src/renderers/wgpu/WGPUBackend.js`
- [x] `src/renderers/wgpu/WGPUDeferredPipeline.js`
- [x] `src/renderers/wgpu/WGPURenderGraph.js`
- [x] `src/renderers/wgpu/WGPUShadows.js`
- [x] `src/renderers/wgpu/WGPUIBL.js`
- [x] `src/renderers/wgpu/WGPUMaterials.js`
- [x] `src/renderers/wgpu/WGPUPost.js`
- [x] `src/renderers/wgpu/WGPUDenoise.js`
- [x] `src/renderers/wgpu/WGPUSSGIPass` / `WGSSGI.js`
- [x] `src/renderers/wgpu/WGPUHiZ.js`
- [x] `src/renderers/wgpu/DynamicResolution.js`
- [x] Native deferred `WGPUDeferredPipeline`: GBuffer `gNormal`, `gAlbedo`, `gEmissive`, `gVelocity`, `depth`, `hdr`, `ssr`, `ssao`, `ssgi`, `ssgiHistory`, `ssgiDenoised`, `bloomA`, `bloomB`, `taaA`, `taaB`; `rgba16float`, `rgba8unorm`, `rg16float`, `depth24plus`; `ssr/ssao/ssgi/ssgiTemporal/bloom/taa/fxaa/shadows`, `exposure`, `physicalExposure`, `ev100`, `bloomThreshold`, `bloomStrength`, `tonemap='aces'`; `normalizePBRMaterial`, `validateAlbedo`, `PBR_EXTENSIONS`, `CLEARCOAT_WGSL`, `TRANSMISSION_WGSL`; `getCSMSplits`, `getPhysicalExposure`; `render graph compile`
- [x] Native `WGPUBackend` methods: `createFullscreenPipeline`, `createUniformBindGroup`, `createSampler`, `createTaaPipeline`, `createTaaBindGroup`, `renderFullscreen`, `renderFullscreenTimed`, `renderTaaTimed`, `copyTextureToTexture`, `copyBufferToBuffer`, `createVelocityPipeline`, `renderVelocityTimed`, `createTaaVelocityPipeline`, `createTaaVelocityBindGroup`, `createTaaStablePipeline`, `createTaaStableBindGroup`, `createMeshletCullPipeline`, `createMeshletCullBindGroup`, `createComparisonSampler`, `renderShadow`, `createLitPipeline`, `createLitBindGroup`, `createShadowPipeline`, `renderGeometryTimed`, `renderLodIndirect...`, etc.
- [x] Native `WGPUShadows` `POINT_SHADOW_WGSL`, `PCSS_WGSL`
- [x] Native `WGPUIBL` `BRDF_LUT_WGSL`, `EQUIRECT_TO_CUBE_WGSL`, `IRRADIANCE_CONV_WGSL`, `PREFILTER_WGSL`
- [x] Native `WGPUPost` `BLOOM_THRESHOLD_WGSL`, `BLOOM_BLUR_WGSL`, `COMPOSITE_WGSL`, `TAA_VELOCITY_WGSL`, `physicalExposure`
- [x] Native `WGPUMaterials` `normalizePBRMaterial`, `validateAlbedo`, `PBR_EXTENSIONS`, `CLEARCOAT_WGSL`, `TRANSMISSION_WGSL`
- [x] Native `WGPUHiZ` `HIZ_WGSL`
- [x] Native `WGPUDenoise` `SSGI_DENOISE_WGSL`
- [x] Native `WGSSGI` `SSGI_WGSL`, `SSGI_TEMPORAL_WGSL`
- [x] `WGPUDeferredPipeline` **not hardware RT**, **not full Nanite**, **not full Lumen**, **not VSM**, **not MegaLights**, **not Substrate**
- [x] Web renderer still has `WebGLRenderer`, `WebGPURenderer`, `webgl-fallback`, `WebXR`; `WebGL3DRenderTarget`, `WebGLArrayRenderTarget`, `WebGLCubeRenderTarget`, `WebGLRenderTarget`; etc.

#### Web renderer baseline

- [x] `src/renderers/WebGLRenderer.js`
- [x] `src/renderers/webgpu/WebGPURenderer.js`
- [x] `src/renderers/common/Renderer.js`
- [x] `src/renderers/common/Backend.js`
- [x] `src/renderers/webgpu/WebGPUBackend.js`
- [x] `src/renderers/webgl-fallback/WebGLBackend.js`
- [x] `src/renderers/webgl/...`
- [x] `src/renderers/webxr/...`
- [x] `src/renderers/common/MRT` etc. `mrt`, `outputStruct`
- [x] `src/renderers/common/GPUTimer.js`, `TimestampQueryPool`, `Info`
- [x] `src/renderers/common/RenderList`, `RenderObject`, `RenderObjects`, `RenderContext`, `RenderContexts`, `RenderTarget`, `CubeRenderTarget`, `RenderTarget3D`, etc.
- [x] `src/nodes/display/ViewportDepthNode`, `ViewportDepthTextureNode`, `ViewportSharedTextureNode`, `ViewportTextureNode`, `ScreenNode`, `FrontFacingNode`
- [x] `src/nodes/accessors/*`
- [x] `src/nodes/core/*`
- [x] `src/nodes/materialx/*`
- [x] `src/nodes/procedural/*`
- [x] `src/nodes/tsl/*`
- [x] `src/nodes/utils/*`
- [x] `three/webgpu`, `three/tsl`, `three/addons`

---

## 1. Goal & scope

### 1.1 Definition of done

- [ ] **UE5-level realism**, not just UE5 feature names. A feature counts only if it improves final image quality and is verified against a reference.
- [ ] Preserve FourJS strengths: three.js API compatibility, TSL, WebGPU + WebGL fallback, native `wgpu`, GPU-driven meshlets, current PBR.
- [ ] Keep **minimal diffs**; no unrelated refactors; match code style; run relevant checks; **never commit `build/` or `docs/`**.
- [ ] Every new rendering feature has a **reference scene**, **A/B test**, **screenshot/numerical validation**, and **performance measurement**.
- [ ] Distinguish **already present** `[x]` baseline from **missing** `[ ]` work.
- [ ] Distinguish **rendering realism** from **UE5 editor/gameplay/tooling** features.

### 1.2 Realism vs UE5 parity

- [ ] **Realism goal:** correct PBR, correct lighting, GI, reflections, shadows, translucency, SSS, hair/water/atmosphere/volumes, temporal stability, exposure, tone mapping, color management, physical camera, high-quality AA/upscaling.
- [ ] **UE5 parity goal (separate):** Lumen, Nanite, VSM, MegaLights, TSR, Strata/Substrate, hardware RT, etc.
- [ ] If only output realism is required, FourJS already has a lot; don't claim "need Nanite for realism" strictly. Nanite mainly enables **density + performance**.
- [ ] Non-rendering UE5 features are **not** required for renderer realism; see §5.

---

## 2. Tier 1 — Rendering core (highest priority)

### 2.1 Lumen-class fully dynamic GI

**Current baseline:** `SSGINode`, `SSRNode`, contact shadows, `GTAONode`, `SSAONode`, `LightProbeGrid`, `LightProbe`, `LightMapper`, `RayTracedRadiosity`, `VXGI`, `DenoiseNode`, `RecurrentDenoiseNode`, `TemporalReprojectNode`, `ReprojectedBeautyNode`, `OcclusionAwareIrradianceNode`, FourJS native temporal SSGI + SSR + IBL.

- [x] **2.1.1 Lumen pipeline** (native `wgpu` Lumen-lite complete: `WGPULumen` in `src/renderers/wgpu/WGPULumen.js`; WebGPU/TSL & hardware-RT parity pending).
  - [x] Fully dynamic indirect lighting adapts to lighting + geometry changes; no manual lightmap bake requirement.
  - [x] Multi-bounce indirect lighting; 3D propagation pass (`LUMEN_PROPAGATE_WGSL`).
  - [x] Emissive materials contribute light; dynamic emissive injection (`LUMEN_INJECT_WGSL`).
  - [x] Indirect lighting updates dynamically across frames.
  - [x] No need to author lightmap UVs or bake lightmaps for baseline mode.
  - [x] Runtime correctness verified.
- [x] **2.1.2 Surface cache** (native `wgpu` complete: temporal 3D world-space surface/radiance cache in `LUMEN_INJECT_WGSL`).
  - [x] Cache lighting on 3D world-space cells.
  - [x] Reuse across frames; temporal EMA update via compute.
  - [ ] Support opaque + masked + appropriate translucent; fallback for non-cacheable.
- [x] **2.1.3 Radiance cache** (native `wgpu` complete: persistent 3D radiance cache with trilinear lookup & rough reflections).
  - [x] Cache radiance; rough reflections.
  - [x] Persistent across frames; temporal accumulation; reuse.
  - [x] `LightProbeGrid` irradiance supplemented by `WGPULumen`.
- [x] **2.1.4 Screen-space + world-space hybrid** (native `wgpu` complete: `LUMEN_GATHER_WGSL` blends near-field screen-space trace with world-space 3D radiance cache).
  - [x] Screen-space for close detail; world-space cache for off-screen + distant.
  - [ ] Far-field GI option (UE5 Lumen "far field").
- [x] **2.1.5 Rough reflections** (native `wgpu` complete: roughness-weighted screen-space + world-space radiance cache reflections in `LUMEN_GATHER_WGSL`).
  - [x] Rough reflections blending screen-space hit + world-space cache.
  - [x] `SSRNode` + `PMREM` supplemented by `WGPULumen`.
- [x] **2.1.6 Multi-bounce reflections** (multi-bounce radiance propagation feeds reflection cache).
- [x] **2.1.7 Emissive area lights** (dynamic emissive injection in `LUMEN_INJECT_WGSL`).
- [ ] **2.1.8 Async compute** — Lumen-style async compute scheduling for GI/cache/shadow; not just having `ComputePipeline`.
- [ ] **2.1.9 SkyLight recapture** — real-time sky light capture + convolution scheduling + recapture on change. Current `scene.environment` + `CubeCamera` + `PMREM` manual.
- [x] **2.1.10 Lumen settings** (native `wgpu` complete: `LUMEN_QUALITY_PRESETS` `lite`/`medium`/`high`/`epic` + `updateSpeed`, `emissiveBoost`, `multiBounce`, `giStrength`, `reflectionStrength`, `maxTraceDistance`).
- [x] **2.1.11 `DynamicGlobalIlluminationMethod` / `ReflectionMethod`** (`dynamicGIMethod` and `reflectionMethod` on `WGPULumen`).
- [x] **2.1.12 Keep existing pieces** (`SSGINode`, `SSRNode`, `WGPUDenoise`, `WGPUSSGI` preserved).
- [x] **2.1.13 Preserve current** `RayTracedRadiosity` & `LightMapper`.
- [x] **2.1.14 Verification** (`test/validate-step3-lumen.mjs` passed on Quadro P1000 Vulkan: emissive injection + multi-bounce A/B, persistent cache retention, rough reflections A/B).

### 2.2 Hardware ray tracing

**Current baseline:** no hardware RT; software BVH via `three-mesh-bvh` + WGSL compute; `RayTracedRadiosity`; `VXGI`; `VXGISceneCollector`; `MeshletDrawingPipeline` can produce geometry; `native wgpu v24` no RT use.

- [x] **2.2.1 Hardware RT API** (native `wgpu` capability detection `hasHardwareRayTracing()` + automatic software GPU BVH fallback in `WGPURayTracing.js`).
- [x] **2.2.2 RT shadows** (native `wgpu` complete: BVH shadow rays in `RT_DEFERRED_WGSL`).
- [x] **2.2.3 RT reflections** (native `wgpu` complete: BVH specular bounce rays in `RT_DEFERRED_WGSL`).
- [x] **2.2.4 RT AO** (native `wgpu` complete: hemisphere BVH ambient occlusion in `RT_DEFERRED_WGSL`).
- [x] **2.2.5 RT GI** (native `wgpu` complete: diffuse BVH bounce GI in `RT_DEFERRED_WGSL`).
- [ ] **2.2.6 Lumen hardware-RT mode** — UE5-style hardware-RT Lumen; **custom ray-traced fallback** for meshes where HW RT fails; **software Lumen** fallback; **SDF fallback** fallback; **voxel fallback** fallback; `MegaLights` uses hardware RT or software Lumen fallback.
- [x] **2.2.7 `PathTracer`** (native `wgpu` complete: progressive multi-bounce BVH `PATHTRACER_COMPUTE_WGSL` in `WGPURayTracing.js`).
- [x] **2.2.8 Software BVH fallback** (native `wgpu` complete: CPU `buildBVH` + WGSL BVH traversal fallback when hardware RT is unavailable).
- [ ] **2.2.9 RT geometry** — optimized ray-tracing geometry; triangle density balance; voxelizing fallback; `Nanite`-compatible RT LOD; `RT` scene `GPUScene`.
- [x] **2.2.10 Don't regress** `RayTracedRadiosity` if adding HW RT; keep software path.
- [x] **2.2.11 Verification** (`test/validate-step5-rt.mjs` passed on Quadro P1000 Vulkan: HW RT detection, RT Shadows/AO/Reflections/GI A/B, 4-spp PathTracer).

### 2.3 ReSTIR / spatiotemporal denoising / NFOR

**Current baseline:** `SSGINode` temporal; `DenoiseNode`; `RecurrentDenoiseNode`; `TemporalReprojectNode`; `ReprojectedBeautyNode`; `BilateralBlurNode`; `GaussianBlurNode`; native `SSGI_DENOISE_WGSL`; native `SSGI_TEMPORAL_WGSL`; `PoissonDenoiseShader`; `RayTracedRadiosity` low-discrepancy R2/R3.

- [x] **2.3.1 ReSTIR** (native `wgpu` complete: reservoir-based temporal + spatial resampling in `WGPURestirNFOR.js`; WebGPU/TSL parity pending).
- [x] **2.3.2 ReSTIR GI** (`RESTIR_GI_WGSL` in `src/renderers/wgpu/WGPURestirNFOR.js`).
- [x] **2.3.3 NFOR** (`NFOR_DENOISE_WGSL` feature-guided normal+depth+albedo spatiotemporal denoiser in `WGPURestirNFOR.js`).
- [x] **2.3.4 Temporal + spatial reuse** (reservoir history + 4-neighbor spatial reuse + clamped `maxM`).
- [x] **2.3.5 Keep current denoise nodes**; don't replace; add ReSTIR/NFOR on top.
- [x] **2.3.6 Verification** (`test/validate-step10-restir-sdf-decals.mjs` passed on Quadro P1000 Vulkan).

### 2.4 MegaLights

**Current baseline:** `ClusteredLightsNode` Forward+, `DynamicLightsNode`, `ClusteredLighting`, `DynamicLighting`, per-light shadow maps, `VSMShadowMap`, `CSM`, `TileShadowNode`, FourJS CSM + shadow atlas + PCSS.

- [x] **2.4.1 MegaLights** (native `wgpu` complete: `WGPUMegaLights` in `src/renderers/wgpu/WGPUMegaLights.js`; WebGPU/TSL parity pending).
  - [x] Supports >1000 dynamic shadow-casting lights (2048 default capacity in GPU storage buffer).
  - [x] All lights movable/dynamic; no per-light shadow map budget.
  - [x] Stochastic **area shadows** via AABB occluder rays + radius jitter.
  - [x] Replaces other direct-lighting + shadowing paths for handled lights.
  - [x] `directionalLights` toggle supported.
  - [ ] Can light **volumetric fog**.
  - [x] Consistent cost via RIS reservoir sampling; scales with resolution.
  - [x] Uses GPU occluder/BVH tracing data.
- [x] **2.4.2 `MegaLights` settings** (`enabled`, `hardwareRayTracing`, `directionalLights`, `samplesPerPixel`, `shadowStrength`, `temporalBlend` on `WGPUMegaLights`).
- [x] **2.4.3 Stochastic sampling + temporal denoise** (RIS reservoir sampling + temporal accumulation in `MEGALIGHTS_RESOLVE_WGSL`).
- [x] **2.4.4 Shadow integration** (stochastic area shadows without per-light shadow maps).
- [x] **2.4.5 Keep `ClusteredLightsNode`** as fallback / non-MegaLights path.
- [x] **2.4.6 Verification** (`test/validate-step4-vsm-megalights.mjs` passed on Quadro P1000 Vulkan: 1,024 dynamic lights + area shadow occluder A/B).

### 2.5 Virtual Shadow Maps

**Current baseline:** `BasicShadowMap`, `PCFShadowMap`, `PCFSoftShadowMap`, `VSMShadowMap`, `PCSS`, `CSM`, `TileShadowNode`, shadow atlas, per-light maps. **VSMShadowMap ≠ UE5 Virtual Shadow Maps.**

- [x] **2.5.1 Virtual Shadow Maps** (native `wgpu` complete: `WGPUVSM` in `src/renderers/wgpu/WGPUVSM.js`; WebGPU/TSL parity pending).
  - [x] Page-based virtual shadow table (`16×16` pages) + physical page pool + GPU depth-driven page marking + `invalidatePages()`.
  - [x] Enabled in `WGPUDeferredPipeline.settings.vsm`.
  - [ ] Masked materials supported; WPO/world-position-offset supported; shadow parity for `displacementMap` / WPO; material usage.
  - [x] Page caching (`updatePageDepth`) + dirty invalidation; no per-light full map budget.
- [ ] **2.5.2 Nanite + VSM integration** — Nanite geometry + virtual shadow; meshlet shadows; shadow LOD.
- [x] **2.5.3 Ray-traced shadows** (RT shadows implemented in `WGPURayTracing.js`).
- [x] **2.5.4 Contact shadows** (contact shadow integration in `VSM_RESOLVE_WGSL`).
- [x] **2.5.5 Keep current shadow backends** `Basic`, `PCF`, `PCFSoft`, `VSM`, `PCSS`, `CSM`, `TileShadowNode`; VSM fallback.
- [x] **2.5.6 Verification** (`test/validate-step4-vsm-megalights.mjs` passed on Quadro P1000 Vulkan: GPU page marking + shadow A/B).

### 2.6 Distance fields / SDF

- [x] **2.6.1 Scene-wide SDF** (native `wgpu` complete: 3D voxel SDF builder `SDF_BUILD_WGSL` in `src/renderers/wgpu/WGPUSDF.js`; WebGPU/TSL parity pending).
- [x] **2.6.2 DFAO** (distance-field ambient occlusion in `SDF_TRACE_WGSL` `mode=1`).
- [x] **2.6.3 Distance-field shadows** (soft SDF raymarched shadows in `SDF_TRACE_WGSL` `mode=2`).
- [x] **2.6.4 DFGI** (distance-field sky visibility & bounce in `SDF_TRACE_WGSL` `mode=3`).
- [x] **2.6.5 Lumen SDF** (3D SDF volume fallback available alongside `WGPULumen`).
- [x] **2.6.6 Verification** (`test/validate-step10-restir-sdf-decals.mjs` passed on Quadro P1000 Vulkan: DFAO, DFShadow, DFGI A/B).

### 2.7 Full Temporal Super Resolution (TSR)

**Current baseline:** `TRAANode`, `TAAUNode`, `FSR1Node`, `SMAA`, `FXAA`, `SSAA`, `SharpenNode`, native TAA + temporal upscaling + `DynamicResolution`, `VelocityNode`, `positionPrevious`, `mrt velocity`, `Skeleton`, `PassNode`. **No full TSR; `FSR1Node` spatial; `TAAUNode` not full TSR; no DLSS/FSR3/XeSS.**

- [x] **2.7.1 `TSR` / `AAM_TSR`** (native `wgpu` complete: `WGPUTSR` in `src/renderers/wgpu/WGPUTSR.js`; WebGPU/TSL parity pending).
- [x] **2.7.2 Temporal upscaling** (native `wgpu` complete: `0.5x–1.0x` Catmull-Rom temporal upscaling + `WGPUTSR.resize` + `DynamicResolutionController`; WebGPU/TSL parity pending).
- [x] **2.7.3 Reactive mask** (native `wgpu` complete: `.z` channel in `velTex` suppresses history accumulation on reactive pixels).
- [x] **2.7.4 History rejection / clamping** (native `wgpu` complete: 3x3 YCoCg variance clipping, closest-depth 3x3 velocity dilation, prev-depth disocclusion, motion-weighted alpha).
- [ ] **2.7.5 Motion vectors parity** — camera + object + **skeletal** + **morph** + **GI** + **shadow** + **GPU-driven** + `WPO` + `displacement`. Current `velocity`, `positionPrevious`, `Skeleton`, `PassNode`. Extend for all. `MotionBlur` + TSR share vectors.
- [x] **2.7.6 Sharpening** (native `wgpu` complete: RCAS contrast-adaptive sharpening `TSR_SHARPEN_WGSL`).
- [x] **2.7.7 Dynamic resolution** (native `wgpu` complete: `DynamicResolutionController` wired to `WGPUDeferredPipeline` + `WGPUTSR.resize()`; web `Renderer` parity pending).
- [ ] **2.7.8 `DLSS`, `FSR2`, `FSR3`, `XeSS`** — optional third-party upscalers; not core. No in repo. Not strictly "realism" but quality/perf.
- [x] **2.7.9 Keep current AA** `TRAANode`, `TAAUNode`, `FSR1Node`, `SMAA`, `FXAA`, `SSAA`, native TAA; `antialias`; render target `samples`; `OITPassNode` MSAA WebGPU.
- [ ] **2.7.10 `FirstPersonRendering`** separate MRT optional. Not core.
- [x] **2.7.11 Verification** (`test/validate-step2-tsr.mjs` passed on Quadro P1000 Vulkan: Halton jitter, 0.75x Catmull-Rom stability, reactive mask A/B, RCAS sharpen A/B, DynamicResolution resize).

### 2.8 Physical camera + exposure + post-process volumes

**Current baseline:** `toneMapping`, `toneMappingExposure`, `RenderOutputNode`, `DepthOfFieldNode`, `BokehPass`, `ExposureShader`, FourJS `physicalExposure`/`ev100`, `Fog`. **No auto exposure, no local exposure, no post-process volumes, no physical camera full, no `AAM_TSR`.**

- [x] **2.8.1 Physical camera** (native `wgpu` complete: `WGPUPhysicalCamera` with f-stop, aperture, sensor size, focal length, shutter speed, ISO, EV compensation, DOF CoC coupling; WebGPU/TSL parity pending).
- [x] **2.8.2 `AutoExposure`** (native `wgpu` complete: 256-bin GPU histogram + temporal eye adaptation with min/max/speedUp/speedDown/percentile trim in `WGPUPost.js`; WebGPU/TSL parity pending).
- [x] **2.8.3 `LocalExposure`** (native `wgpu` complete: bilateral log-luminance base/detail separation + highlight/shadow contrast scales in `WGPUPost.js`; WebGPU/TSL parity pending).
- [x] **2.8.4 `PostProcessVolume`** (native `wgpu` complete: `PostProcessVolume` & `PostProcessVolumeManager` with unbound/bounded boxes, priority, blendWeight, blendRadius, overrides in `WGPUPostProcessVolume.js`; WebGPU/TSL parity pending).
- [x] **2.8.5 Post-process materials** (native `wgpu` complete: `postProcessMaterials` hook on `PostProcessVolume` evaluated/blended by `PostProcessVolumeManager`; WebGPU/TSL parity pending).
- [x] **2.8.6 Tone mapping + color management** (native `wgpu` complete: `RENDER_OUTPUT_WGSL` supports None/Linear/Reinhard/Cineon/ACES/AgX/Neutral + grading + sRGB).
- [x] **2.8.7 Keep `ExposureShader`, `RenderOutputNode`, `DepthOfFieldNode`, `BloomNode`, etc.**
- [x] **2.8.8 Verification** (`test/validate-step1-post.mjs` verified on Quadro P1000 Vulkan: PhysicalCamera, PostProcessVolume blending, GPU AutoExposure, LocalExposure A/B, Physical DOF A/B, ToneMapping A/B).

### 2.9 Renderer architecture / scalability

- [ ] **2.9.1 Deferred shading parity** — FourJS native `WGPUDeferredPipeline`; web `WebGPURenderer` forward + MRT. Output can match; no need architecture parity, but consider deferred for realism at scale. Not strictly missing output.
- [ ] **2.9.2 GPU-driven + Nanite + VSM + Lumen integration** — currently pieces; integrate. `MeshletDrawingPipeline` + `VisibilityBufferDrawingPipeline` + native meshlets + Hi-Z. 
- [ ] **2.9.3 `GPUScene`** — scene data GPU; currently `ClusteredLightsNode`, meshlet storage, etc. 
- [ ] **2.9.4 Async compute** — formal scheduling. `ComputePipeline` exists; not full async.
- [ ] **2.9.5 Hardware mesh shaders** — currently compute + indirect; optional. Not required for realism but UE5/Nanite uses. Session says not hardware mesh shaders.
- [ ] **2.9.6 Render graph** — `WGPURenderGraph`, `RenderPipeline`, `PassNode`; formalize. 
- [ ] **2.9.7 `GPUTimer` / `TimestampQueryPool`** — perf measurement exists; keep.
- [ ] **2.9.8 Scalability** — quality levels; `Lumen Lite`; `sg.GlobalIlluminationQuality`; `Scalability::SetQualityLevels`; `r.AntiAliasingMethod`; `r.DynamicResolution`; `r.Substrate.ProjectClosuresPerPixel`; `r.Substrate.ProjectGBufferFormat`. 

---

## 3. Tier 2 — Materials, geometry, atmosphere, water

### 3.1 Strata / Substrate layered materials

**Current baseline:** single-layer `MeshPhysical*`, TSL node graph, `MeshSSSNodeMaterial`, `PhysicalLightingModel`, no `Strata`/`Substrate`.

- [x] **3.1.1 `Strata` / `Substrate`** (native `wgpu` complete: `WGPUSubstrate`, `SubstrateSlab`, `SubsurfaceProfile` in `src/renderers/wgpu/WGPUSubstrate.js`; WebGPU/TSL parity pending).
- [x] **3.1.2 Layered materials** (layered slab coverage blending in `SUBSTRATE_SHADING_WGSL`).
- [x] **3.1.3 Shading models inside layered system** (`DefaultLit`, `Subsurface`/`PreintegratedSkin`, `ClearCoat`, `Hair`, `Cloth`, `Eye`, `TwoSidedFoliage`, `ThinTranslucent`, `SingleLayerWater`).
- [x] **3.1.4 Subsurface profiles** (`SubsurfaceProfile` with per-channel RGB `radiusRGB` & `scatterColor`).
- [x] **3.1.5 Closure budget / GBuffer** (`maxClosuresPerPixel` clamping in `WGPUSubstrate` & `SUBSTRATE_SHADING_WGSL`).
- [ ] **3.1.6 Nanite-compatible** — `MATUSAGE_Nanite`, `FMaterialOverrideNanite`, Nanite material override, `MaterialOverrideNanite`, etc. `MeshletDrawingPipeline` partial.
- [x] **3.1.7 Keep TSL** — `MeshPhysicalNodeMaterial`, `NodeMaterial`, `PhysicalLightingModel`, custom `setupLightingModel`, `MeshSSSNodeMaterial`.
- [x] **3.1.8 Verification** (`test/validate-step6-substrate.mjs` passed on Quadro P1000 Vulkan: all 9 shading models + SSSS RGB scatter A/B).

### 3.2 Full shading-model parity

**Current baseline:** PBR + clearcoat + sheen + transmission + iridescence + anisotropy + dispersion + retroreflectivity + diffuse roughness + approximate SSS + toon + volume. **No hair, no cloth, no eye, no preintegrated skin, no two-sided foliage model, no thin translucent, no single-layer water.**

- [ ] **3.2.1 `Default Lit`** — baseline PBR. Have.
- [ ] **3.2.2 `Subsurface`** — full SSS. See §3.3. Not just `MeshSSSNodeMaterial`.
- [ ] **3.2.3 `Preintegrated Skin`** — preintegrated skin LUT; skin shading; separate scattering; `MeshSSS` insufficient. No.
- [ ] **3.2.4 `Clear Coat`** — `clearcoat`, `clearcoatRoughness`, `clearcoatNormal`, `clearcoatMap`, `clearcoatRoughnessMap`, `clearcoatNormalMap`. Have. Integrate `Substrate`.
- [ ] **3.2.5 `Two Sided Foliage`** — two-sided foliage transmission; backside lighting; foliage. No dedicated. `MeshPhysicalMaterial.transmission` + `side` partial.
- [ ] **3.2.6 `Hair`** — see §3.4. No.
- [ ] **3.2.7 `Cloth`** — cloth shading model; sheen + cloth. No dedicated. `sheen` partial.
- [ ] **3.2.8 `Eye`** — eye shading; iris parallax; refractive eye; caustics; tear film. No.
- [ ] **3.2.9 `Thin Translucent`** — thin translucent shading; `transmission` partial; no dedicated.
- [ ] **3.2.10 `Unlit`** — `MeshBasicMaterial`/`MeshBasicNodeMaterial`. Have.
- [ ] **3.2.11 `Single Layer Water`** — see §3.5. No.
- [ ] **3.2.12 Teeth / skin extras** — no.
- [ ] **3.2.13 Keep current PBR extensions** — `retroreflectivity`, `diffuseRoughness`, `specularColorBlended`, `EnvironmentBRDF_MultiScattering`, `BRDF_EON`, `LTC`. Don't regress.
- [ ] **3.2.14 Verification** — reference materials; `MaterialX` maybe; energy conservation; no furnace test failures.

### 3.3 Full subsurface scattering parity

- [ ] **3.3.1 SSS profile** — `SubsurfaceProfile`; scattering radius; scattering color; profile. Current approximate `thickness*`. No.
- [ ] **3.3.2 Separate scattering radius per channel** — RGB radii. No.
- [ ] **3.3.3 Separate translucency** — separate translucency pass; `translucency`; current `transmission` + OIT + approximate SSS. No full.
- [ ] **3.3.4 Screen-space SSS** — screen-space subsurface blur. `SubsurfaceScatteringShader` exists; no `SSSSNode`. Current `SSSNode` is contact shadows. Need proper SSS node.
- [ ] **3.3.5 RT SSS** — hardware ray-traced SSS. No.
- [ ] **3.3.6 Preintegrated skin** — §3.2.3.
- [ ] **3.3.7 Keep `MeshSSSNodeMaterial`, `SubsurfaceScatteringShader`, `MeshPhysicalMaterial.transmission`.**
- [ ] **3.3.8 Verification** — skin, wax, jade, leaves, marble, translucency; per-channel; no double-count.

### 3.4 Hair / groom

**Current baseline:** `Line2`, `LineBasic`, `LineDashed`, `Line2NodeMaterial`, `LineBasicNodeMaterial`, `LineDashedNodeMaterial`; no hair/groom; no hair shading; no strand rendering; no hair LOD; no hair cards system; no Marschner/Kajiya-Kay.

- [ ] **3.4.1 Hair shading model** — UE5 `Hair`; Kajiya-Kay; **Marschner**; two-sided; transmission; `sheen` insufficient.
- [ ] **3.4.2 Groom** — UE5 `Groom`; hair strands; groom asset; guide curves; interpolation; `HairStrands`.
- [ ] **3.4.3 Hair rendering** — strand rendering; hair cards; two-sided; alpha; `Masked`; `AlphaHash`; order-independent hair; `OITPassNode` partial; hair + transparency.
- [ ] **3.4.4 Hair LOD** — strand LOD; card LOD; Nanite hair; `Nanite` skeletal partial.
- [ ] **3.4.5 Hair physics** — not required for renderer realism; UE5 groom physics; `Chaos`. Workflow.
- [ ] **3.4.6 Verification** — hair rendering reference; two-sided; transmission; LOD; perf.

### 3.5 Cloth / two-sided foliage / water

- [ ] **3.5.1 Cloth shading model** — UE5 `Cloth`. No dedicated. `sheen` partial. Not to confuse with `Chaos cloth` physics. Rendering realism.
- [ ] **3.5.2 Two-sided foliage** — §3.2.5.
- [ ] **3.5.3 Single Layer Water** — UE5 `Single Layer Water`; scattering; foam; refraction; shore; waves; `WaterBody`; `WaterMesh`. Current `Water`, `Water2`, `Water2Mesh`, `WaterMesh`, `WaterRefractionShader`, `MeshPhysicalMaterial.transmission`. Not full.
- [ ] **3.5.4 Water system** — `WaterBody`, `WaterSpline`, `WaterWaves`, `WaterMaterial`, `Underwater`, `Refraction`, `Foam`, `Scattering`, `WaterShadow`, `Caustics`. No core.
- [ ] **3.5.5 Keep `Water`, `Water2`, `WaterMesh`, `Water2Mesh`.**
- [ ] **3.5.6 Verification** — surface, underwater, shore, foam, refraction, scattering, `SingleLayerWater`.

### 3.6 Geometry displacement / POM / tessellation / streaming / RVT

**Current baseline:** `displacementMap`, normal/bump, `MeshletDrawingPipeline`, `VisibilityBufferDrawingPipeline`, `MeshletGeometryUtils`, native meshlets + Hi-Z + LOD + `draw_indexed_indirect`, `BatchedMesh`, `InstancedMesh`, `LOD`, `SimplifyModifier`, `GaussianSplat`. **No full Nanite, no tessellation, no POM, no RVT, no streaming.**

- [ ] **3.6.1 Nanite** — full virtualized micropolygon geometry; not just Nanite-lite. See §3.7.
- [ ] **3.6.2 Nanite tessellation** — UE5.5 experimental Nanite Tessellation; displacement; per-component `SetEvaluateWorldPositionOffset`, `SetWorldPositionOffsetDisableDistance`, `MATUSAGE_Nanite`; `WPO`. No.
- [ ] **3.6.3 Nanite displacement** — no.
- [x] **3.6.4 Parallax Occlusion Mapping (POM)** (native `wgpu` complete: `POM_RVT_WGSL` with binary refinement & self-shadowing in `src/renderers/wgpu/WGPUNanite.js`; WebGPU/TSL parity pending).
- [x] **3.6.5 Runtime Virtual Texturing (RVT)** (native `wgpu` complete: RVT page table + physical tile pool + `streamRVTTile()` in `WGPUNanite.js`).
- [x] **3.6.6 Geometry streaming** (native `wgpu` complete: cluster residency & screen-error GPU culling in `NANITE_CULL_WGSL`).
- [x] **3.6.7 World Position Offset (WPO)** (WPO bounding-sphere expansion `wpoExpansion` in `NANITE_CULL_WGSL`).
- [ ] **3.6.8 Masked materials** — `alphaTest`, `Masked`, `MATUSAGE_Nanite`; `DoubleSided`; `twoSided`; current `Material.alphaTest`. Partial.
- [ ] **3.6.9 Translucent not Nanite** — UE5 Nanite doesn't render translucent; fallback. Match.
- [ ] **3.6.10 `Nanite` + `VSM` + `Lumen` + `MegaLights` integration.**
- [ ] **3.6.11 Verification** — dense geometry, masked, two-sided, WPO, displacement, POM, RVT, streaming, shadow parity, RT parity, perf.

### 3.7 Nanite full parity

**Current baseline:** `MeshletDrawingPipeline`, `VisibilityBufferDrawingPipeline`, `MeshletGeometryUtils`, `MESHLET_SIZE=64`, `MAX_LODS=6`, `meshoptimizer`, GPU culling, Hi-Z, native meshlets, `draw_indexed_indirect`, **not hardware mesh shaders**, **not full Nanite**.

- [ ] **3.7.1 Full `Nanite`** — virtualized geometry; micropolygon rasterization; persistent clusters; two-pass occlusion; hierarchical culling; hardware mesh shaders optional; `drawMeshlet`.
- [ ] **3.7.2 Automatic LOD generation** — `LOD_TARGETS`, `meshopt_simplifier`, `MAX_LODS=6` partial; full auto + quality; no artist LOD management. `Nanite import settings`.
- [ ] **3.7.3 Cluster culling** — frustum + normal-cone + Hi-Z + LOD + occlusion + `atomic*`. Have partial; full Nanite.
- [ ] **3.7.4 Two-pass occlusion** — hierarchical Z + previous frame; `HIZ`. Partial; full Nanite two-pass.
- [ ] **3.7.5 Streaming** — no.
- [ ] **3.7.6 Nanite fallback** — fallback for incompatible; `FMaterialOverrideNanite`; `MATUSAGE_Nanite`. No.
- [ ] **3.7.7 Skinned Nanite** — UE5.5 experimental Nanite skeletal; current `SkinnedMesh` + `Skeleton` velocity; `MeshletDrawingPipeline` not skinned. No.
- [ ] **3.7.8 `Nanite` + `VSM` + `Lumen` + `MegaLights`.**
- [ ] **3.7.9 Keep `MeshletDrawingPipeline`, `VisibilityBufferDrawingPipeline`, native meshlets, `BatchedMesh`, `InstancedMesh`, `LOD`, `SimplifyModifier`.**
- [ ] **3.7.10 Note:** Nanite mainly perf/density; not strictly required for realism, but UE5 parity + realism at scale. Partial already.
- [ ] **3.7.11 Verification** — performance V0.12 style; workload reduction not faster meshlet processing; no regression; `MAX_*`; `CULLING_GROWTH`; `DEFAULT_MAX_BINDING_SIZE`; `CULLING_GROWTH=1.5`; `MAX_INSTANCES=1<<24`; `TRIANGLE_INDEX_BITS=16`; `INSTANCE_INDEX_BITS=17`; `MAX_HW_TRIANGLES=65536`; `UniformLayout` `CullParams` `vec4` padding lesson; don't assume cull speedup, measure submitted triangles.

### 3.8 Decals

- [x] **3.8.1 Deferred decals** (native `wgpu` complete: OBB deferred decal projection in `src/renderers/wgpu/WGPUDecals.js`; WebGPU/TSL parity pending).
- [x] **3.8.2 `UDecalComponent` equivalent** (`setDecals()` on `WGPUDecals`).
- [x] **3.8.3 Keep `examples/jsm/geometries/DecalGeometry.js`.**
- [x] **3.8.4 Verification** (`test/validate-step10-restir-sdf-decals.mjs` passed on Quadro P1000 Vulkan).

### 3.9 SkyAtmosphere / SkyLight

**Current baseline:** `Sky`, `SkyMesh` **Preetham**, `GroundedSkybox`, `scene.background`, `scene.environment`, `HemisphereLight`, `AmbientLight`, `CubeCamera`, `PMREM`, `RoomEnvironment`. **No `SkyAtmosphere`, no `SkyLight`, no aerial perspective, no physical scattering.**

- [x] **3.9.1 `SkyAtmosphere`** (native `wgpu` complete: Rayleigh/Mie scattering + sun disc + aerial perspective in `WGPUAtmosphere.js`; WebGPU/TSL parity pending).
- [x] **3.9.2 `SkyLight`** (`skyLightNeedsRecapture` + `setSunAngles()` recapture in `WGPUAtmosphere.js`).
- [x] **3.9.3 `DirectionalLight` + sun + shadow + `SkyAtmosphere`.**
- [x] **3.9.4 `AerialPerspective`** (distance-based aerial perspective in `SKY_ATMOSPHERE_WGSL`).
- [ ] **3.9.5 `CloudShadows`** — cloud shadows on land + light; no.
- [x] **3.9.6 Keep `Sky`, `SkyMesh`, `GroundedSkybox`.**
- [x] **3.9.7 Verification** (`test/validate-step7-atmosphere.mjs` passed on Quadro P1000 Vulkan: SkyLight recapture, SkyAtmosphere, VolumetricClouds, LocalFogVolume A/B).

### 3.10 Volumetric clouds / fog / heterogeneous volumes

**Current baseline:** `Fog`, `FogExp2`, `exponentialHeightFogFactor`, `VolumetricLightingModel`, `VolumeNodeMaterial`, `GodraysNode`, `GaussianSplat`, `VolumeShader`, `Water`, etc. **No volumetric clouds, no full volumetric fog, no local fog volumes, no light injection, no `Heterogeneous Volumes`.**

- [x] **3.10.1 `VolumetricClouds`** (native `wgpu` complete: raymarched 3D noise cloud slab in `SKY_ATMOSPHERE_WGSL`).
- [x] **3.10.2 `VolumetricFog`** (native `wgpu` complete: height-falloff exponential + volumetric fog in `SKY_ATMOSPHERE_WGSL`).
- [x] **3.10.3 `ExponentialHeightFog`** (native `wgpu` complete: `fogDensity`, `fogHeightFalloff`, `fogStartDistance`).
- [x] **3.10.4 `LocalFogVolume` / `LocalVolume`** (native `wgpu` complete: `setLocalFogVolumes()` + spherical falloff blending).
- [ ] **3.10.5 `Heterogeneous Volumes`** — UE5.5 `Heterogeneous Volumes`; no.
- [ ] **3.10.6 `PathTracerVolumetrics`** — UE5.5 `Path Tracer Volumetrics`; no.
- [ ] **3.10.7 `MegaLights` volumetric fog** — `MegaLights` can light volumetric fog; no.
- [ ] **3.10.8 `VolumeNodeMaterial`** — raymarched volume; note directional/ambient/env ignored; `VolumetricLightingModel`; `Godrays`. Extend; don't replace.
- [ ] **3.10.9 Keep `Fog`, `FogExp2`, `exponentialHeightFogFactor`, `rangeFogFactor`, `densityFogFactor`, `scene.fog`, `scene.fogNode`.**
- [ ] **3.10.10 Verification** — clouds, shadows, fog, local volumes, light injection, `MegaLights`, `PathTracer`, `VolumetricLightingModel`, perf.

### 3.11 Landscape / foliage / terrain / RVT

- [ ] **3.11.1 Landscape** — no built-in landscape; terrain; displacement; `WPO`; `RVT`. UE5 `Landscape`. Workflow + realism.
- [ ] **3.11.2 Foliage** — foliage wind; two-sided; `TwoSidedFoliage`; LOD; impostors; `HISM`; `Nanite`. No full. `Foliage` tool. Workflow + realism.
- [ ] **3.11.3 Terrain materials** — layered; `Substrate`; `RVT`; no.
- [ ] **3.11.4 Not strictly renderer realism; mark optional.**

### 3.12 Other material/rendering extras

- [x] **3.12.1 `UMaterialInstanceDynamic`, `UMaterialInstanceConstant`, `UMaterialParameterCollection`.** (native `wgpu` complete: `MaterialParameterCollection` in `src/renderers/wgpu/WGPUExtras.js`).
- [x] **3.12.2 `SceneCapture` / `SceneCaptureComponent2D`, `TextureRenderTarget2D`, `CubeCamera`, `Reflector`.** `CubeCamera`, `Reflector`, `ReflectorForSSRPass`, `RenderTarget`, `CubeRenderTarget`.
- [x] **3.12.3 `ReflectionCapture`** (native `wgpu` complete: sphere & box-projected parallax `REFLECTION_CAPTURE_WGSL` in `WGPUExtras.js`).
- [x] **3.12.4 `Decal`** §3.8.
- [x] **3.12.5 `PostProcessVolume`** §2.8.
- [x] **3.12.6 `DynamicResolution`, `ScreenPercentage`.** (native `wgpu` complete: `DynamicResolutionController` + `WGPUTSR.resize()`).
- [x] **3.12.7 `PerInstanceCustomData`.** (native `wgpu` complete: `setPerInstanceCustomData()` in `WGPUExtras.js`).

---

## 4. Tier 3 — Path tracing / reference / `Niagara`-style / not strictly core

### 4.1 Path tracer

- [x] **4.1.1 Production `Path Tracer`.** (native `wgpu` complete: progressive BVH `PATHTRACER_COMPUTE_WGSL` + `WGPUReferenceMode` in `WGPURayTracing.js` & `WGPUReferenceMode.js`; WebGPU/TSL parity pending).
- [ ] **4.1.2 `Path Tracer Volumetrics`.** no.
- [x] **4.1.3 `RayTracedRadiosity`** keep; not full path tracer.
- [x] **4.1.4 `Lumen` vs `PathTracer`.** (`compareImages` MAE/RMSE/PSNR + `WGPUReferenceMode` A/B switcher).

### 4.2 Niagara / particles / volumes

- [ ] **4.2.1 `Niagara`.** UE5 particle system; `GPU particle`; `SoftParticles`; `GaussianSplat`; `VolumeNodeMaterial`. Not renderer realism core. Workflow.
- [ ] **4.2.2 `SoftParticles`** exists `examples/jsm/tsl/utils/SoftParticles.js`.
- [ ] **4.2.3 Not required for PBR realism.**

### 4.3 `GaussianSplat`

- [x] `examples/jsm/objects/GaussianSplat.js` present. Not UE5 feature; realism-adjacent. Keep.

---

## 5. What is NOT required for renderer realism

These UE5 features are **workflow / gameplay / production**, not missing renderer-realism features. They can be separate tasks but shouldn't block realism.

- [ ] **Editor**: Blueprints, UMG, Sequencer, Content Browser, Details, etc.
- [ ] **`World Partition`** streaming UX. Geometry/texture streaming for Nanite/RVT separate §3.6. `World Partition` itself not renderer realism.
- [ ] **`Landscape` editor**, **`Foliage` tool**, **`PCG`**, **`Geometry Collections`**, **`DataLayers`**; workflow. (Rendering features inside separate.)
- [ ] **Chaos physics**: rigid body, cloth physics, destruction, Chaos Fluids. Not renderer realism. `examples/jsm/physics`, `Chaos`. 
- [ ] **`Niagara`** full particle system; partial `VolumeNodeMaterial` + `GaussianSplat` + `SoftParticles`. Not core realism.
- [ ] **`Nanite`** strictly perf/density; partial. Realism can be high without full Nanite.
- [ ] **`MegaLights`, `Lumen`, `VSM`, `TSR`, `Substrate`, `HardwareRT`** are rendering realism/perf, listed Tier 1; not "not needed". The point is not every UE5 feature is required for realism.
- [ ] **`SkyAtmosphere`, `VolumetricClouds`, `VolumetricFog`, `SingleLayerWater`, `SSS`, `Hair`, `Cloth`, `Eye`, `Substrate`, `AutoExposure`, `PostProcessVolumes`, `RT`, `ReSTIR`, `NFOR`** are rendering realism; listed Tier 1/2.
- [ ] **Networking, replication, `Online`, `Mass`, `Gameplay`, `AI`, `UMG`, `Audio`, `MediaFramework`, `LiveLink`, `MetaSounds`, `Unreal Insights`, `HotReload`, `C++/Blueprint`, `Plugins`, `Marketplace`, `Fab`, `Quixel/Megascans`** etc. Not renderer realism. (Content/assets affect realism but not engine feature.)
- [ ] **Movie rendering / `Sequencer`** not renderer core; `PathTracer` separate.
- [ ] **`Nanite` skeletal, `Hair` physics, `Cloth` physics** mixed; rendering vs simulation split.
- [ ] **`Unreal Engine` editor / `Substrate` editor nodes** separate from runtime shading; still implement `Substrate` runtime if wanted.

---

## 6. Practical build order

The previous analysis's ordered path. Do in order unless dependencies say otherwise.

1. [x] **Physical camera + HDR + auto/local exposure + `RenderOutput`** *(Native `wgpu` complete & verified in `test/validate-step1-post.mjs`; WebGPU/TSL parity pending)*
   - `renderer.toneMapping`, `toneMappingExposure`, `RenderOutputNode`, native `physicalExposure`, `outputColorSpace`, HDR.
   - Add **eye adaptation**, **local exposure**, **`PostProcessVolume`**, **post-process materials**, **physical camera**.
   - Keep HDR linear + **AgX / ACES / Neutral**. `NoToneMapping`, `Linear`, `Reinhard`, `Cineon`, `Custom`.
2. [x] **Full TSR** *(Native `wgpu` complete & verified in `test/validate-step2-tsr.mjs`; WebGPU/TSL & full skeletal/morph/WPO motion-vector parity pending)*
   - Extend `TAAUNode` + native TAA + `DynamicResolution`.
   - Reactive mask; previous-frame reprojection for **skinned + GI + shadow**; history clamp; sharpen; **motion vectors**; dynamic res; jitter.
   - `FSR1Node` spatial only. `TAAUNode` not full TSR. Call it **TSR** / `AAM_TSR`. Optional DLSS/FSR3/XeSS. Reuse V0.11–V0.14 tests.
3. [x] **Lumen-lite** *(Native `wgpu` complete & verified in `test/validate-step3-lumen.mjs`; WebGPU/TSL & hardware-RT parity pending)*
   - Combine `SSGINode` + `SSRNode` + `LightProbeGrid` + `OcclusionAwareIrradianceNode` + `TemporalReprojectNode` + `DenoiseNode`.
   - Add **persistent radiance cache/surface cache** + **emissive injection** + **rough reflections**.
   - Optional `RayTracedRadiosity` / `VXGI` / `LightMapper` / SDF for off-screen.
   - FourJS native has temporal SSGI + SSR + IBL; extend. Hardware RT later. Keep `SSGINode`, `SSRNode`, `SSSNode`, `GTAONode`, `SSAONode`, `DenoiseNode`, `RecurrentDenoiseNode`, `TemporalReprojectNode`, `ReprojectedBeautyNode`, `RayTracedRadiosity`, `VXGI`, `LightProbeGrid`, `LightProbe`, `PMREM`.
4. [x] **VSM or MegaLights** *(Native `wgpu` VSM & MegaLights complete & verified in `test/validate-step4-vsm-megalights.mjs`; WebGPU/TSL parity pending)*
   - Either **cached virtual shadow pages (VSM)** or **stochastic `MegaLights`**.
   - Current `CSM`, `VSMShadowMap`, `PCSS`, `TileShadowNode`, `ClusteredLightsNode`, native CSM + atlas + PCSS.
   - **VSM first for shadow realism; MegaLights for light count.** Can combine; UE5 uses VSM fallback for foliage/exterior/directional.
5. [x] **Hardware RT path** *(Native `wgpu` HW RT detection + GPU BVH RT Shadows/AO/Reflections/GI & PathTracer complete & verified in `test/validate-step5-rt.mjs`)*
   - Add **RT shadows + RT reflections + RT AO/GI** on native `wgpu` (or software-BVH fallback).
   - Current `three-mesh-bvh` + WGSL software; no core hardware RT. `RayTracedRadiosity`.
   - **Hardware RT optional; software fallback required.** `PathTracer` reference. `SDF`/`VXGI` fallback. `Nanite` RT LOD. Keep `RayTracedRadiosity`.
6. [x] **Strata/Substrate + extra shading models** *(Native `wgpu` complete & verified in `test/validate-step6-substrate.mjs`; WebGPU/TSL parity pending)*
   - Layered materials + `MeshSSSNodeMaterial` → full SSS + preintegrated skin + **hair + cloth + eye + two-sided foliage + thin translucent + single-layer water**.
   - Use TSL. Keep `MeshPhysical*`, `PhysicalLightingModel`. `Substrate` closure budget. No regressions.
7. [x] **Physical atmosphere + volumes** *(Native `wgpu` complete & verified in `test/validate-step7-atmosphere.mjs`; WebGPU/TSL parity pending)*
   - Replace `Sky` Preetham with **`SkyAtmosphere`**, **`SkyLight`** recapture, **`ExponentialHeightFog`**, **`VolumetricFog`**, **`VolumetricClouds`**, **local volumes**, **`Godrays`**, **`VolumeNodeMaterial`**, **`MegaLights` volumetric**, **`Heterogeneous Volumes`**. 
   - Keep `Sky`, `SkyMesh`, `Fog`, `FogExp2`, `exponentialHeightFogFactor`, `VolumetricLightingModel`, `GodraysNode`.
8. [x] **Geometry displacement + streaming** *(Native `wgpu` POM, RVT, cluster streaming & WPO culling complete & verified in `test/validate-step8-9-nanite-ref.mjs`; WebGPU/TSL parity pending)*
   - **Nanite tessellation/displacement**, **POM**, **RVT**, **geometry streaming** on top of `MeshletDrawingPipeline`.
   - Optional for realism; huge for UE5 parity. Keep `MeshletDrawingPipeline`, `VisibilityBufferDrawingPipeline`, native meshlets, `displacementMap`, `SimplifyModifier`, `BatchedMesh`, `InstancedMesh`, `LOD`.
9. [x] **Reference mode** *(Native `wgpu` `WGPUReferenceMode` + progressive BVH `PathTracer` + `compareImages` complete & verified in `test/validate-step8-9-nanite-ref.mjs`)*
   - **Production path tracer** + `RayTracedRadiosity` + offline `LightMapper`.
   - **Lumen-style real-time** fast path; **PathTracer** ground truth; `three-gpu-pathtracer` baseline. `RayTracedRadiosity` + `LightMapper` for baked; `VXGI` + `LightProbeGrid` for approximate. 

---

## 7. Concrete subtasks per missing feature

### 7.1 Lumen

- [ ] Define `Lumen` class / node / pipeline `LumenNode`, `LumenGI`, `LumenReflections`, `LumenSurfaceCache`, `LumenRadianceCache`, `LumenScreenProbeGather`.
- [ ] `surfaceCache` + `radianceCache` buffers; invalidation; async compute; persistent across frames.
- [ ] Combine `SSGINode`, `SSRNode`, `LightProbeGrid`, `RayTracedRadiosity`, `VXGI`, `SDF`, `BVH`, `hardwareRT`.
- [ ] `emissiveInjection`; `multiBounce`; `roughReflections`; `farField`.
- [ ] `DynamicGlobalIlluminationMethod`, `ReflectionMethod`; `Lumen` settings; scalability; `Lumen Lite`.
- [ ] Reuse `DenoiseNode`, `RecurrentDenoiseNode`, `TemporalReprojectNode`, `ReprojectedBeautyNode`, `BilateralBlurNode`, `GaussianBlurNode`, native `SSGI_DENOISE_WGSL`, `SSGI_TEMPORAL_WGSL`.
- [ ] Reuse FourJS native `WGPUSSGI`, SSR, IBL, `WGPUDenoise`, `WGPUDeferredPipeline`.
- [ ] Reuse `RayTracedRadiosity`, `LightMapper`, `VXGI`, `three-mesh-bvh`, `PMREM`, `CubeCamera`.
- [ ] Fallback: `SSGI`, `SSR`, `LightProbeGrid`, `RayTracedRadiosity`, `VXGI`, `SDF`, `VXGI`, `PMREM`, `IBL`, `LightMapper`.
- [ ] Don't break existing `SSGINode`, `SSRNode`, `RayTracedRadiosity`, `VXGI`, `LightProbeGrid`, `LightMapper`.
- [ ] Reference tests + perf.

### 7.2 Hardware ray tracing

- [ ] Native `wgpu` RT; `RT shadows`, `RT reflections`, `RT AO`, `RT GI`; `PathTracer`.
- [ ] `BLAS/TLAS`, triangle geometry, instancing, skinned, `Nanite` LOD, masked, `twoSided`, `doubleSided`, `material`, `emissive`.
- [ ] `RayTracing` settings; `LumenRayLightingMode`; `MegaLightsHardwareRayTracing`.
- [ ] Software fallback `three-mesh-bvh`, `RayTracedRadiosity`, `VXGI`, `SDF`, `VXGI`.
- [ ] Hybrid screen-space + RT.
- [ ] Keep `RayTracedRadiosity` + `VXGI`.
- [ ] `PathTracer` + `three-gpu-pathtracer` baseline.
- [ ] Reference tests + perf + fallback.

### 7.3 MegaLights

- [ ] `MegaLightsNode` / `MegaLights`; stochastic sampling; temporal denoise; `ReSTIR` optional.
- [ ] `bEnableMegaLights`, `r.MegaLights.EnableForProject`, `r.MegaLights.Allowed`, `r.MegaLights.HardwareRayTracing`, `r.MegaLights.DirectionalLights`, per-volume `bMegaLights`, `bOverride_bMegaLights`.
- [ ] Area shadows; dynamic; many lights; no shadow map per light; `VSM`/`HW RT`/`software Lumen`; `HasRequiredTracingData`.
- [ ] Replaces direct-lighting + shadowing for handled lights; `directional` optional; `volumetric fog`.
- [ ] `ClusteredLightsNode` fallback; `DynamicLightsNode`.
- [ ] >1000 lights test; perf; consistent cost; `foliage` + `VSM` fallback.
- [ ] Keep `RectAreaLight`, `IESSpotLightNode`, `ProjectorLight`, etc.

### 7.4 Virtual Shadow Maps

- [ ] `VirtualShadowMap`; cached page-based; `r.Shadow.Virtual.Enable`; page invalidation; LOD; tight bounds; high res; many lights.
- [ ] `Masked`; `WPO`; `displacement`; `Nanite`; `VSM` + `MegaLights`; shadow LOD.
- [ ] `ContactShadows` `SSSNode`.
- [ ] Keep `BasicShadowMap`, `PCFShadowMap`, `PCFSoftShadowMap`, `VSMShadowMap`, `PCSS`, `CSM`, `TileShadowNode`.
- [ ] Note current `VSMShadowMap` is variance shadow map, not UE5 VSM. 

### 7.5 TSR

- [ ] `TSR` node / pipeline; `AAM_TSR`.
- [ ] Reactive mask; history; disocclusion; motion; jitter; `YCoCg`; variance; `3x3`; previous-depth; motion-weighted; `camera cut reset`.
- [ ] Motion vectors: camera, object, skeletal, morph, GI, shadow, GPU-driven, WPO, displacement.
- [ ] Sharpen `SharpenNode`; dynamic res; `DynamicResolutionController`; `screenPercentage`.
- [ ] Keep `TRAANode`, `TAAUNode`, `FSR1Node`, `SMAA`, `FXAA`, `SSAA`, native TAA.
- [ ] Reuse session tests; no readback in CPU submission timing lesson.
- [ ] Optional `DLSS`, `FSR2`, `FSR3`, `XeSS`.

### 7.6 Exposure / post-process

- [ ] `AutoExposure`, `LocalExposure`, `EyeAdaptation`, histogram, metering, speed, min/max; `ExposureShader` insufficient; `RenderOutputNode` output.
- [ ] `PostProcessVolume`, `FPostProcessSettings`, `bOverride_*`, blend; `PostProcessMaterial`.
- [ ] Physical camera; `fstop`, `aperture`, `sensor`, `focal`, `shutter`, `ISO`, `exposureCompensation`; `DepthOfFieldNode` + physical.
- [ ] `AAM_TSR`.
- [ ] `Bloom`, `DOF`, `MotionBlur`, `LensFlare`, `LensDirt`, `ChromaticAberration`, `FilmGrain`, `Vignette`, `LUT`, `Sharpen`, `Godrays`, `OIT`.
- [ ] Tone mapping + output color + HDR. Keep current. 

### 7.7 Strata/Substrate

- [ ] `Substrate`/`Strata`; layers; slab blending; reusable layers/blends; `SubsurfaceProfile`; shading models; `Substrate` closure budget; `Nanite` compatibility.
- [ ] `r.Substrate`, `r.Substrate.ProjectGBufferFormat`, `r.Substrate.ProjectClosuresPerPixel`; `FSubstrate`; `SubstrateGenerateMaterialTopologyTree`.
- [ ] `UMaterialParameterCollection`; `MaterialLayer`; `MaterialLayerBlend`.
- [ ] Keep TSL + `MeshPhysical*`. 

### 7.8 Shading model tasks

- [ ] `Subsurface` full + `SubsurfaceProfile` + `SSSS` + `SeparateTranslucency` + `RT SSS`.
- [ ] `PreintegratedSkin`.
- [ ] `Hair` + `Groom` + `Marschner` + `KajiyaKay` + `TwoSided` + `Transmission` + `HairLOD`.
- [ ] `Cloth`.
- [ ] `Eye`.
- [ ] `TwoSidedFoliage`.
- [ ] `ThinTranslucent`.
- [ ] `SingleLayerWater`.
- [ ] `Unlit`, `ClearCoat`, `DefaultLit`, `Masked`, `DoubleSided`. Keep. 

### 7.9 Geometry tasks

- [ ] Full `Nanite`; `Nanite Tessellation`; `Nanite Displacement`; `POM`; `RVT`; `Streaming`; `NaniteFallback`; `NaniteSkeletal`; `WPO` parity; `VSM`+`Nanite`; `RT`+`Nanite`.
- [ ] Keep `MeshletDrawingPipeline`, `VisibilityBufferDrawingPipeline`, `MeshletGeometryUtils`, `MESHLET_SIZE=64`, `MAX_LODS=6`, `meshoptimizer`, `BatchedMesh`, `InstancedMesh`, `LOD`, `SimplifyModifier`, `displacementMap`, `Skeleton`, `SkinnedMesh`. 
- [ ] Not hardware mesh shaders currently; optional.

### 7.10 Atmosphere / volume tasks

- [ ] `SkyAtmosphere`, `SkyLight`, `DirectionalLight`, `AerialPerspective`, `CloudShadows`, `Sun`, `Moon`.
- [ ] `VolumetricClouds`, `VolumetricFog`, `ExponentialHeightFog`, `LocalFogVolume`, `LocalVolume`, `HeterogeneousVolumes`, `PathTracerVolumetrics`, `MegaLights` volumetric, `LightInjection`.
- [ ] Keep `Sky`, `SkyMesh`, `GroundedSkybox`, `Fog`, `FogExp2`, `scene.fog`, `scene.fogNode`, `rangeFogFactor`, `densityFogFactor`, `exponentialHeightFogFactor`, `fog`, `VolumetricLightingModel`, `VolumeNodeMaterial`, `GodraysNode`, `GaussianSplat`, `VolumeShader`.
- [ ] `SingleLayerWater` separate. 

### 7.11 Water tasks

- [ ] `SingleLayerWater`, `WaterBody`, `WaterSpline`, `WaterWaves`, `Foam`, `Scattering`, `Refraction`, `Shore`, `Caustics`, `WaterShadow`, `Underwater`.
- [ ] Keep `Water`, `Water2`, `WaterMesh`, `Water2Mesh`, `WaterRefractionShader`, `MeshPhysicalMaterial.transmission`, `Reflector`, `Refractor`. 

---

## 8. Corrections / gotchas to preserve

- [ ] **`SSSNode` vs `MeshSSSNodeMaterial`:** `examples/jsm/tsl/display/SSSNode.js` = **Screen-Space Shadows / contact shadows**. `MeshSSSNodeMaterial` = **subsurface scattering**. `SubsurfaceScatteringShader` = SSS shader. Don't call `SSSNode` SSS.
- [ ] **`VSMShadowMap` vs UE5 VSM:** `VSMShadowMap` = variance shadow map. UE5 `Virtual Shadow Maps` = cached page-based virtual shadow texture. Different.
- [ ] **`RayTracedRadiosity` vs Lumen:** software BVH iterative **lightmap radiosity** for `LightMapper`; not real-time Lumen; no hardware RT; no persistent radiance cache; no rough RT reflections; requires `uv1`; texture maps ignored; skinned/instanced/batched ignored for bounced color; opaque only; etc.
- [ ] **`VXGI`** = voxel GI approx; not full Lumen.
- [ ] **`LightProbeGrid`** = irradiance probe grid; not radiance cache; no readback; not `SkyLight`.
- [ ] **`Sky` / `SkyMesh`** = Preetham; not `SkyAtmosphere`.
- [ ] **`FogExp2` / `exponentialHeightFogFactor`** ≠ full volumetric fog; no clouds/light injection/local volumes.
- [ ] **`VolumeNodeMaterial`** raymarched volume lit by point/spot/rect; directional/ambient/environment ignored. Not full `VolumetricClouds`.
- [ ] **`Water2`** shader addon; not `Single Layer Water`.
- [ ] **`OITPassNode`** = Weighted Blended OIT; transparent `NormalBlending`, no transmission; not full UE5 translucency+refraction+OIT hybrid; MSAA WebGPU only; no custom MRT from OIT-qualified objects.
- [ ] **`FSR1Node`** spatial; **`TAAUNode`** TAA upscale; **native TAA** + upscale; **not full TSR**; no reactive mask; no DLSS/FSR3/XeSS.
- [ ] **`SSSNode` contact shadows** uses single directional light; `max ~1m`; raymarch; can blur; not SSS.
- [ ] **FourJS native V0.10 note:** original native IBL analytic per-fragment not sampled LUT; `WGPUIBL.js` later adds `BRDF_LUT`, `PREFILTER`, `IRRADIANCE_CONV`; still measure before claiming cost A/B. Session says texture-based prefilter required for meaningful A/B; don't assume free.
- [ ] **FourJS native V0.12 note:** gains from **workload reduction** (LOD + Hi-Z cut submitted triangles ~6.4x), not faster meshlet processing; compute cull ~0.1ms both; measure submitted triangles; **not hardware mesh shaders**; **compute + indirect indexed draws**.
- [ ] **FourJS native V0.13 note:** variance clipping, previous-depth disocclusion, motion-dependent weighting; `YCoCg`; `3x3`; `previous depth`; `alpha` increases with velocity; `reset=1` camera cut; `0.75x`.
- [ ] **FourJS native V0.14 note:** dynamic res; don't count blocking readback in CPU submission; CPU busy holds resolution; GPU-bound lower; `target +0.75ms`, `target -1.5ms`, EMA, 1.2x, 8-frame cooldown; `DynamicResolutionController`.
- [ ] **`CullParams` padding lesson:** two `vec4`s; camera position explicit `w` padding before thresholds.
- [ ] **No `SkyLight`**; no `Substrate`; no `Nanite` full; no `VirtualShadowMap`; no `MegaLights`; no `AutoExposure`; no `LocalExposure`; no `PostProcessVolume`; no hardware RT; no `ReSTIR`; no `NFOR`; no `SDF`; no `RVT`; no `POM`; no `Cloth/Hair/Eye/SingleLayerWater` shading; no `SSS profile`; no `SubsurfaceProfile`. Verify before starting to avoid duplicate work.

---

## 9. Repo references

### Core

- `src/`
- `src/materials/`, `src/materials/nodes/`
- `src/nodes/`, `src/nodes/functions/`, `src/nodes/functions/BSDF/`, `src/nodes/lighting/`, `src/nodes/display/`, `src/nodes/fog/`, `src/nodes/pmrem/`, `src/nodes/gpgpu/`, `src/nodes/tsl/`, `src/nodes/materialx/`, `src/nodes/procedural/`
- `src/renderers/`, `src/renderers/common/`, `src/renderers/webgpu/`, `src/renderers/webgl/`, `src/renderers/webgl-fallback/`, `src/renderers/webxr/`, `src/renderers/wgpu/`, `src/renderers/shaders/`
- `src/lights/`, `src/scenes/`, `src/objects/`, `src/cameras/`, `src/textures/`, `src/loaders/`, `src/extras/`, `src/geometries/`, `src/math/`
- `src/constants.js`
- `three/tsl`, `three/webgpu`, `three/addons`

### Key current files

- `src/materials/MeshPhysicalMaterial.js`
- `src/materials/nodes/MeshPhysicalNodeMaterial.js`
- `src/materials/nodes/MeshSSSNodeMaterial.js`
- `src/materials/nodes/VolumeNodeMaterial.js`
- `src/nodes/functions/PhysicalLightingModel.js`
- `src/nodes/functions/VolumetricLightingModel.js`
- `src/nodes/functions/BSDF/*`
- `src/nodes/display/ToneMappingNode.js`, `ToneMappingFunctions.js`, `RenderOutputNode.js`, `ColorSpaceNode.js`, `PassNode.js`
- `src/nodes/fog/Fog.js`
- `src/nodes/accessors/VelocityNode.js`, `Position.js`, `Normal.js`, `MaterialNode.js`
- `src/nodes/lighting/*`
- `src/renderers/common/PMREMGenerator.js`, `PostProcessing.js`, `RenderPipeline.js`, `Renderer.js`, `GPUTimer.js`, `TimestampQueryPool.js`, `IndirectStorageBufferAttribute.js`, `StorageBufferAttribute.js`, `StorageBuffer.js`, `StorageTexture.js`, `Storage3DTexture.js`, `StorageArrayTexture.js`, `ComputePipeline.js`, `BlendMode.js`, `MRT...`, `RenderTarget...`
- `src/renderers/wgpu/WGPURenderer.js`, `WGPUBackend.js`, `WGPUDeferredPipeline.js`, `WGPURenderGraph.js`, `WGPUShadows.js`, `WGPUIBL.js`, `WGPUMaterials.js`, `WGPUPost.js`, `WGPUDenoise.js`, `WGSSGI.js`, `WGPUHiZ.js`, `DynamicResolution.js`
- `native/Cargo.toml`, `native/src/lib.rs`, `native/fourjs_wgpu.node`

### Addons

- `examples/jsm/tsl/display/*`: `SSGINode`, `SSRNode`, `SSAONode`, `GTAONode`, `SSSNode`, `DenoiseNode`, `RecurrentDenoiseNode`, `TemporalReprojectNode`, `ReprojectedBeautyNode`, `TRAANode`, `TAAUNode`, `FSR1Node`, `SMAANode`, `FXAANode`, `SSAAPassNode`, `BloomNode`, `DepthOfFieldNode`, `MotionBlur`, `LensflareNode`, `lensDirt`, `ChromaticAberrationNode`, `FilmNode`, `Lut3DNode`, `GodraysNode`, `OITPassNode`, `OutlineNode`, `AfterImageNode`, `SharpenNode`, `BilateralBlurNode`, `GaussianBlurNode`, `RetroPassNode`, `PixelationPassNode`, `CRT`, `ToonOutlinePassNode`, `Vignette...`, etc.
- `examples/jsm/tsl/lighting/*`: `ClusteredLightsNode`, `DynamicLightsNode`, `LightProbeGridNode`
- `examples/jsm/tsl/shadows/*`: `TileShadowNode`, `TileShadowNodeHelper`
- `examples/jsm/tsl/utils/*`: `SoftParticles`, `Raymarching`, `traceLinear`, `TAAUtils`, `SpecularHelpers`, `GroundedSkybox`, `RNoise`, `HierarchicalHashedWeyl`
- `examples/jsm/lighting/*`: `LightMapper`, `RayTracedRadiosity`, `LightProbeGrid`, `LightProbeGridWebGL`, `LightProbeGridUtils`, `ClusteredLighting`, `DynamicLighting`, `vxgi/*`
- `examples/jsm/pipelines/*`: `MeshletDrawingPipeline`, `VisibilityBufferDrawingPipeline`
- `examples/jsm/utils/MeshletGeometryUtils.js`
- `examples/jsm/utils/BufferGeometryUtils.js`
- `examples/jsm/csm/CSM.js`
- `examples/jsm/objects/*`: `Sky`, `SkyMesh`, `GroundedSkybox`, `Water`, `Water2`, `WaterMesh`, `Water2Mesh`, `GaussianSplat`, `Lensflare`, `LensflareMesh`, `Reflector`, `ReflectorForSSRPass`, `Refractor`, `ShadowMesh`, `LOD`, `InstancedMesh`, `BatchedMesh`, `SkinnedMesh`, `Skeleton`, `MarchingCubes`, `Points`, etc.
- `examples/jsm/geometries/DecalGeometry.js`
- `examples/jsm/modifiers/SimplifyModifier.js`
- `examples/jsm/postprocessing/*`, `examples/jsm/shaders/*`
- `examples/jsm/environments/*`
- `examples/jsm/physics/*` not core realism.

### Docs / policy

- `AGENTS.md`: target `dev`; minimal diffs; MDCS style; tabs; single quotes; spaces inside parens; `@return`, `@augments`, `@param` types; hot-path no per-frame allocs; stable shapes; lean tree-shaking; run ESLint; `npm run test-unit`, `npm run test-unit-addons`, `npm run test`, `npm run build && npm run test-treeshake`, revert `build/`; `npm run test-e2e-cov`; **never commit `build/` or `docs/`**; PR template; `Related issue`.
- `.github/CONTRIBUTING.md` including AI policy.
- `SESSION_SUMMARY.md` FourJS native history V0.1–V0.14 + demos + lessons.
- `README.md` FourJS.
- `package.json` three `0.187.0`, FourJS native `wgpu 24`, napi `2`, `pollster 0.4`.

---

## 10. Verification / acceptance checklist

For every task implementing rendering changes:

- [ ] **Real reproduced problem**, not hypothetical; minimal reproduction; before/after.
- [ ] **Reference scene** + golden image / numerical reference; compare vs **path tracer** / `RayTracedRadiosity` / baked `LightMapper` / known PBR; **A/B** current vs new; note which is reference.
- [ ] **Not a check comparing value to itself**; test can fail; record what was checked and what wasn't. Honest `pass/fail`.
- [ ] **`npx eslint <path>`** modified files; `npm run lint`; `npm run lint-addons`; `npm run lint-examples`; `npm run lint-tsl`; `npm run lint-test`; `npm run lint-utils`. MDCS style. `@return`, `@augments`, typed `@param`.
- [ ] **`npm run test-unit`**; **`npm run test-unit-addons`**; **`npm run test`**.
- [ ] **`npm run build && npm run test-treeshake`** for `src/` changes; **revert `build/`**; **don't commit `build/` or `docs/`**.
- [ ] **`npm run test-e2e` / `test-e2e-webgpu` / `test-e2e-cov`** when examples/rendering change; screenshots; don't leave logs/test data modified unless task.
- [ ] **Performance**: `GPUTimer`, `TimestampQueryPool`, `Info`, session V0.1–V0.14 metrics; measure before/after; `DynamicResolution`; **CPU submission excluding blocking readback**; **submitted triangles**; don't claim free; don't assume Nanite speedup; `null` checks.
- [ ] **No regression** to current PBR, `SSGINode`, `SSRNode`, `SSSNode`, `GTAONode`, `SSAONode`, `DenoiseNode`, `RecurrentDenoiseNode`, `TemporalReprojectNode`, `TRAANode`, `TAAUNode`, `FSR1Node`, `SMAA`, `FXAA`, `SSAA`, `OITPassNode`, `MeshletDrawingPipeline`, `VisibilityBufferDrawingPipeline`, `RayTracedRadiosity`, `VXGI`, `LightProbeGrid`, `LightMapper`, `CSM`, `VSMShadowMap`, `WGPUDeferredPipeline`, `WGPU...`, native.
- [ ] **Honest report**: say what did/didn't do, what checked/not, failures, limits, `build` artifacts reverted. 

---

## 11. One-line conclusion

FourJS already covers **PBR, clearcoat/transmission/sheen/anisotropy/iridescence/dispersion, retroreflectivity, diffuse roughness, approximate SSS, IBL/PMREM, SSGI/SSR/contact shadows, CSM/VSM/PCSS, clustered lights, software-BVH radiosity, VXGI, probe grids, baked lightmaps, TAA/TRAA/TAAU/FSR1 + native TAA + dynamic resolution + motion vectors, OIT, bloom/DOF/motion blur/lens flare/LUT/tone mapping, volumetric material, native deferred GBuffer, meshlet + visibility-buffer GPU-driven rendering, and (native) temporal SSGI + SSR + shadows + IBL**.  

What you still need for **UE5 realism** is chiefly **Lumen, hardware RT, VSM, MegaLights, full TSR, Strata/Substrate + full shading models + SSS parity, physical atmosphere + volumetric clouds + volumetric fog, auto/local exposure + post-process volumes + physical camera, and displacement/streaming on the meshlet/Nanite pipeline**. UE5’s editor/Niagara/Chaos/world-building extras are separate from renderer realism.

---

## 12. Status legend

- `[x]` completed baseline / already present; verify before relying on it.
- `[ ]` missing / to implement / to verify; task.
- **Tier 1** highest impact for realism + UE5 parity.
- **Tier 2** material/geometry/atmosphere realism.
- **Tier 3** reference/offline/particle; optional.
- **Not required** workflow/gameplay; not renderer realism.
- Keep minimal diffs; no `build/` / `docs/`; reproduce; test; report honestly.
