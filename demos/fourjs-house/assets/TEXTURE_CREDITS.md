# Texture credits

All textures in `textures/` are **CC0** from [Poly Haven](https://polyhaven.com) and were fetched by `tools/fetch-textures.mjs`.

| Asset ID | Used for | Maps |
|---|---|---|
| `laminate_floor_02` | interior floor | diffuse, normal (OpenGL), roughness |
| `dark_wood` | furniture, doors, shelving | diffuse, normal, roughness |
| `beige_wall_001` | plaster walls | diffuse, normal, roughness |
| `curly_teddy_natural` | upholstery / rug | diffuse, normal, roughness |
| `brushed_concrete` | exterior walls, driveway, roof | diffuse, normal, roughness |
| `grass_ground` | lawn | diffuse, normal, roughness |

1K JPG variants were used to keep `house.glb` small (~14 MB) while still shipping real PBR maps. Textures are embedded in the GLB by Blender's glTF exporter.
