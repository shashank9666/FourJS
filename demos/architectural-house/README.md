# Architectural house — FourJS rendering demo

FourJS's first proper architectural rendering demo: a small, fully furnished
apartment rendered headlessly through the native `wgpu` backend, with images
written directly to PNG.

## Run

From the repository root (native addon must be built):

```bash
node demos/architectural-house/house.mjs
```

Output:

- `house-living.png` — wide cutaway view across living room, kitchen and dining area
- `house-bedroom.png` — bedroom view with window light and contact shadows

## What's in the house

- **Shell:** wood floor, plaster walls, cutaway right wall, bedroom ceiling, exposed beams, baseboards and two window assemblies.
- **Living room:** sofa with cushions and arms, coffee table with books, TV unit and screen, bookshelf with shelves and books, floor lamp, rug and potted plant.
- **Kitchen / dining:** counter and upper cabinets, sink, fridge, dining table with four chairs, pendant lamp.
- **Bedroom:** bed with frame, mattress, duvet and pillows, headboard, nightstand and lamp, wardrobe, wall art and rug.

## Rendering

- 3,232 triangles assembled procedurally from `BoxGeometry`, `CylinderGeometry`, `SphereGeometry` and `ConeGeometry`.
- Two-sided lit shader: directional sun, three warm interior point lights, hemisphere ambient, contact darkening, Blinn specular.
- 2048² depth shadow map with 3×3 PCF; ACES tone mapping and gamma correction.
- 1024×768 offscreen render target read back with `copyTextureToBuffer` and encoded to PNG by `png.mjs` (no external image dependency).

Measured on a Quadro P1000 (Vulkan): roughly **0.55–0.77 ms** GPU time per 1024×768 view including the shadow pass.
