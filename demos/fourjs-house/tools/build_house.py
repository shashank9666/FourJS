"""Build the FourJS test house in Blender and export it as a PBR GLB.

Run headless with:
  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" \
      --background --python demos/fourjs-house/tools/build_house.py

All geometry is authored at real-world scale (metres, Z up). Textures are
CC0 Poly Haven maps fetched by tools/fetch-textures.mjs.
"""

import bpy
import math
import os
import random

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
ASSETS = os.path.join(ROOT, 'assets')
TEX = os.path.join(ASSETS, 'textures')
GLB = os.path.join(ASSETS, 'house.glb')
BLEND = os.path.join(ASSETS, 'house.blend')
os.makedirs(ASSETS, exist_ok=True)

FLOOR = 0.3
WALL_TOP = 3.5


def reset():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for collection in list(bpy.data.collections):
        if collection.name != bpy.context.scene.collection.name:
            bpy.data.collections.remove(collection)


reset()
try:
    bpy.ops.preferences.addon_enable(module='io_scene_gltf2')
except Exception:
    pass

collections = {}
for name in ['EXT_Terrain', 'EXT_Foliage', 'SHELL', 'INT_Furniture', 'INT_Decor', 'GLASS', 'LIGHTS']:
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    collections[name] = c


def put(obj, collection):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    collections[collection].objects.link(obj)
    return obj


def image(path):
    return bpy.data.images.load(path, check_existing=True)


def tex_node(nodes, path, non_color=False):
    node = nodes.new('ShaderNodeTexImage')
    node.image = image(path)
    if non_color:
        node.image.colorspace_settings.name = 'Non-Color'
    return node


def pbr(name, color=(0.8, 0.8, 0.8, 1), roughness=0.7, metallic=0.0, maps=None,
        emission=None, transmission=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = color
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Metallic'].default_value = metallic
    if maps:
        diff = tex_node(nodes, os.path.join(TEX, maps + '_diff.jpg'))
        links.new(diff.outputs['Color'], bsdf.inputs['Base Color'])
        nor = tex_node(nodes, os.path.join(TEX, maps + '_nor.jpg'), True)
        nmap = nodes.new('ShaderNodeNormalMap')
        nmap.inputs['Strength'].default_value = 0.55
        links.new(nor.outputs['Color'], nmap.inputs['Color'])
        links.new(nmap.outputs['Normal'], bsdf.inputs['Normal'])
        rough = tex_node(nodes, os.path.join(TEX, maps + '_rough.jpg'), True)
        links.new(rough.outputs['Color'], bsdf.inputs['Roughness'])
    if emission:
        bsdf.inputs['Emission Color'].default_value = emission[0]
        bsdf.inputs['Emission Strength'].default_value = emission[1]
    if transmission:
        bsdf.inputs['Transmission Weight'].default_value = transmission
        bsdf.inputs['Roughness'].default_value = 0.06
        bsdf.inputs['Alpha'].default_value = 0.45
        try:
            mat.surface_render_method = 'DITHERED'
        except Exception:
            pass
    return mat


M = {
    'floor': pbr('PBR_LaminateFloor', maps='laminate_floor_02', roughness=0.75),
    'wood': pbr('PBR_DarkWood', maps='dark_wood', roughness=0.6),
    'wall': pbr('PBR_BeigePlaster', maps='beige_wall_001', roughness=0.92),
    'fabric': pbr('PBR_TeddyFabric', maps='curly_teddy_natural', roughness=0.95),
    'concrete': pbr('PBR_BrushedConcrete', maps='brushed_concrete', roughness=0.85),
    'grass': pbr('PBR_Grass', maps='grass_ground', roughness=1.0),
    'glass': pbr('Glass', color=(0.72, 0.86, 0.95, 1), roughness=0.05, transmission=0.95),
    'white': pbr('Paint_White', color=(0.88, 0.88, 0.86, 1), roughness=0.55),
    'dark': pbr('Paint_Dark', color=(0.08, 0.09, 0.11, 1), roughness=0.35),
    'metal': pbr('Brushed_Metal', color=(0.48, 0.5, 0.53, 1), roughness=0.3, metallic=0.85),
    'green': pbr('Foliage_Green', color=(0.19, 0.36, 0.18, 1), roughness=0.9),
    'green2': pbr('Foliage_Light', color=(0.3, 0.48, 0.24, 1), roughness=0.9),
    'trunk': pbr('Trunk', color=(0.25, 0.16, 0.1, 1), roughness=0.95),
    'blue': pbr('Fabric_Blue', color=(0.22, 0.32, 0.43, 1), roughness=0.9),
    'terracotta': pbr('Terracotta', color=(0.58, 0.3, 0.2, 1), roughness=0.8),
    'warm': pbr('Lamp_Warm', color=(1, 0.9, 0.75, 1), emission=((1, 0.78, 0.5, 1), 4.0)),
    'screen': pbr('TV_Screen', color=(0.02, 0.03, 0.05, 1), roughness=0.12, emission=((0.05, 0.09, 0.14, 1), 0.4)),
}


def cube_uv(obj, cube_size=2.0):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.cube_project(cube_size=cube_size)
    bpy.ops.object.mode_set(mode='OBJECT')


def box(name, loc, dim, mat, collection='INT_Furniture', bevel=0.0, uv=True):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dim
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel:
        mod = obj.modifiers.new('Bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 2
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    obj.data.materials.append(mat)
    if uv:
        cube_uv(obj)
    return put(obj, collection)


def cylinder(name, loc, radius, height, mat, collection='INT_Furniture', verts=16):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=height, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    return put(obj, collection)


def sphere(name, loc, radius, mat, collection='EXT_Foliage', subdivisions=2):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdivisions, radius=radius, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    return put(obj, collection)


# ---------------------------------------------------------------------------
# Terrain, driveway, garden
# ---------------------------------------------------------------------------
box('EXT_Terrain_Lawn', (0, 0, -0.05), (60, 60, 0.1), M['grass'], 'EXT_Terrain', uv=True)
box('EXT_Driveway', (7.2, -1.5, 0.01), (4.4, 11, 0.04), M['concrete'], 'EXT_Terrain')
box('EXT_Path', (0, -6.2, 0.01), (1.6, 4.4, 0.04), M['concrete'], 'EXT_Terrain')
box('EXT_Terrace', (0, -5.0, 0.02), (9, 2, 0.04), M['concrete'], 'EXT_Terrain')

random.seed(7)
for i, (x, y, s) in enumerate([
    (-9, 6, 1.0), (9, 7, 1.2), (-10, -7, 0.9), (11, -8, 1.1),
    (-8, 10, 1.3), (8, 12, 1.0), (-13, 1, 1.1), (13, 2, 1.2),
]):
    cylinder('EXT_TreeTrunk_%02d' % i, (x, y, 1.4 * s), 0.22 * s, 2.8 * s, M['trunk'], 'EXT_Foliage', 10)
    sphere('EXT_TreeCanopy_%02d' % i, (x, y, 3.4 * s), 1.6 * s, M['green'], 'EXT_Foliage', 2)
    sphere('EXT_TreeCanopyHi_%02d' % i, (x + 0.5 * s, y - 0.3 * s, 4.3 * s), 1.1 * s, M['green2'], 'EXT_Foliage', 2)

for i in range(18):
    a = i * 2.399963
    r = 6.5 + (i % 5) * 0.8
    x, y = math.cos(a) * r, math.sin(a) * r
    if -5.6 < x < 5.6 and -4.6 < y < 4.6:
        continue
    sphere('EXT_Shrub_%02d' % i, (x, y, 0.45), 0.5 + (i % 3) * 0.12,
           M['green2'] if i % 2 else M['green'], 'EXT_Foliage', 1)

# ---------------------------------------------------------------------------
# Shell: floor, walls with window openings, glazing, roof
# ---------------------------------------------------------------------------
box('SHELL_FloorSlab', (0, 0, 0.15), (10, 8, 0.3), M['concrete'], 'SHELL')
box('SHELL_InteriorFloor', (0, 0, 0.31), (9.8, 7.8, 0.02), M['floor'], 'SHELL', uv=True)

wall_h = WALL_TOP - FLOOR
wall_z = (WALL_TOP + FLOOR) / 2

# Front wall (y = -4): large glazed opening x in [-3.2, 3.2], z in [0.9, 2.9]
box('SHELL_FrontWall_L', (-4.1, -4, wall_z), (1.8, 0.2, wall_h), M['wall'], 'SHELL', bevel=0.02)
box('SHELL_FrontWall_R', (4.1, -4, wall_z), (1.8, 0.2, wall_h), M['wall'], 'SHELL', bevel=0.02)
box('SHELL_FrontSill', (0, -4, 0.6), (6.4, 0.2, 0.6), M['wall'], 'SHELL')
box('SHELL_FrontHeader', (0, -4, 3.2), (6.4, 0.2, 0.6), M['wall'], 'SHELL')
box('GLASS_FrontPane', (0, -4, 1.9), (6.35, 0.03, 1.95), M['glass'], 'GLASS', uv=False)
for x in [-3.2, -1.05, 1.05, 3.2]:
    box('SHELL_FrontMullion_%s' % x, (x, -4, 1.9), (0.06, 0.1, 1.95), M['metal'], 'SHELL')
box('SHELL_FrontTransom', (0, -4, 1.9), (6.4, 0.1, 0.05), M['metal'], 'SHELL')

# Back wall (y = 4)
box('SHELL_BackWall_L', (-3.25, 4, wall_z), (3.5, 0.2, wall_h), M['wall'], 'SHELL', bevel=0.02)
box('SHELL_BackWall_R', (3.25, 4, wall_z), (3.5, 0.2, wall_h), M['wall'], 'SHELL', bevel=0.02)
box('SHELL_BackSill', (0, 4, 0.75), (3.0, 0.2, 0.9), M['wall'], 'SHELL')
box('SHELL_BackHeader', (0, 4, 3.15), (3.0, 0.2, 0.7), M['wall'], 'SHELL')
box('GLASS_BackPane', (0, 4, 2.0), (2.95, 0.03, 1.3), M['glass'], 'GLASS', uv=False)

# Side walls
for sign in (-1, 1):
    x = sign * 5
    box('SHELL_SideWall_%s_A' % sign, (x, 2.4, wall_z), (0.2, 3.2, wall_h), M['wall'], 'SHELL', bevel=0.02)
    box('SHELL_SideWall_%s_B' % sign, (x, -3.3, wall_z), (0.2, 1.4, wall_h), M['wall'], 'SHELL', bevel=0.02)
    box('SHELL_SideSill_%s' % sign, (x, 0.3, 0.75), (0.2, 2.6, 0.9), M['wall'], 'SHELL')
    box('SHELL_SideHeader_%s' % sign, (x, 0.3, 3.15), (0.2, 2.6, 0.7), M['wall'], 'SHELL')
    box('GLASS_SidePane_%s' % sign, (x, 0.3, 2.0), (0.03, 2.55, 1.25), M['glass'], 'GLASS', uv=False)

# Roof
box('SHELL_Roof', (0, 0, 3.65), (10.5, 8.5, 0.3), M['concrete'], 'SHELL', bevel=0.03)
for x in [-5.2, 5.2]:
    box('SHELL_Parapet_X_%s' % x, (x, 0, 3.9), (0.16, 8.5, 0.35), M['concrete'], 'SHELL')
for y in [-4.2, 4.2]:
    box('SHELL_Parapet_Y_%s' % y, (0, y, 3.9), (10.5, 0.16, 0.35), M['concrete'], 'SHELL')

# Interior partitions: bedroom x >= 1.5, bathroom y >= 1.8 and x <= -2
box('SHELL_BedroomWall_A', (1.5, 2.9, wall_z), (0.16, 2.2, wall_h), M['wall'], 'SHELL')
box('SHELL_BedroomWall_B', (1.5, -2.7, wall_z), (0.16, 2.6, wall_h), M['wall'], 'SHELL')
box('SHELL_BedroomLintel', (1.5, -0.4, 3.05), (0.16, 1.2, 0.9), M['wall'], 'SHELL')
box('SHELL_BathWall_A', (-4.4, 1.8, wall_z), (1.2, 0.16, wall_h), M['wall'], 'SHELL')
box('SHELL_BathWall_B', (-2.5, 2.9, wall_z), (0.16, 2.2, wall_h), M['wall'], 'SHELL')
box('SHELL_BathLintel', (-3.6, 1.8, 3.05), (1.5, 0.16, 0.9), M['wall'], 'SHELL')

# Doors
box('INT_BedroomDoor', (1.5, -0.4, 1.45), (0.06, 1.05, 2.1), M['wood'], 'INT_Decor', bevel=0.01)
box('INT_BathDoor', (-3.6, 1.8, 1.45), (1.0, 0.06, 2.1), M['wood'], 'INT_Decor', bevel=0.01)

# ---------------------------------------------------------------------------
# Living room
# ---------------------------------------------------------------------------
box('INT_Rug_Living', (-2.1, -1.6, 0.33), (3.6, 2.6, 0.02), M['blue'], 'INT_Decor')
box('INT_Sofa_Base', (-2.3, -2.6, 0.75), (2.7, 0.95, 0.55), M['fabric'], bevel=0.04)
box('INT_Sofa_Back', (-2.3, -3.05, 1.15), (2.7, 0.22, 0.85), M['fabric'], bevel=0.04)
for x in (-3.6, -1.0):
    box('INT_Sofa_Arm_%s' % x, (x, -2.6, 0.95), (0.22, 0.95, 0.7), M['fabric'], bevel=0.03)
for i, x in enumerate((-3.0, -2.3, -1.6)):
    box('INT_Sofa_Cushion_%d' % i, (x, -2.5, 1.05), (0.62, 0.75, 0.18), M['fabric'], bevel=0.04)
box('INT_CoffeeTable_Top', (-2.1, -1.3, 0.7), (1.3, 0.72, 0.06), M['wood'], bevel=0.02)
for x in (-2.65, -1.55):
    for y in (-1.55, -1.05):
        box('INT_CoffeeTable_Leg', (x, y, 0.5), (0.06, 0.06, 0.38), M['wood'])
box('INT_TV_Unit', (1.15, -1.4, 0.68), (0.42, 1.7, 0.55), M['wood'], bevel=0.02)
box('INT_TV_Screen', (0.9, -1.4, 1.35), (0.06, 1.35, 0.78), M['screen'])
box('INT_Bookshelf', (-4.55, -0.3, 1.4), (0.42, 1.7, 2.2), M['wood'], bevel=0.02)
for z in (0.7, 1.25, 1.8, 2.35):
    box('INT_Bookshelf_Shelf', (-4.3, -0.3, z), (0.06, 1.6, 0.05), M['wood'])
    for i in range(6):
        c = [M['terracotta'], M['blue'], M['green'], M['white']][i % 4]
        box('INT_Book', (-4.25, -1.0 + i * 0.27, z + 0.2), (0.16, 0.18, 0.36), c)
cylinder('INT_PlantPot', (-4.3, -3.4, 0.55), 0.28, 0.5, M['terracotta'])
sphere('INT_PlantLeaves', (-4.3, -3.4, 1.15), 0.6, M['green'], 'INT_Decor', 2)
sphere('INT_PlantLeaves2', (-4.0, -3.2, 0.95), 0.32, M['green2'], 'INT_Decor', 1)
cylinder('INT_FloorLamp_Pole', (-4.4, -1.9, 1.0), 0.03, 1.5, M['metal'])
cylinder('INT_FloorLamp_Shade', (-4.4, -1.9, 1.8), 0.22, 0.25, M['warm'], 'LIGHTS')

# ---------------------------------------------------------------------------
# Kitchen and dining
# ---------------------------------------------------------------------------
box('INT_KitchenBase', (-1.3, 3.5, 0.85), (4.6, 0.65, 1.0), M['wood'], bevel=0.02)
box('INT_KitchenCounter', (-1.3, 3.5, 1.38), (4.7, 0.7, 0.06), M['white'], bevel=0.01)
box('INT_KitchenUpper', (-1.3, 3.78, 2.4), (4.4, 0.38, 0.75), M['white'], bevel=0.02)
box('INT_Fridge', (-4.25, 3.35, 1.3), (0.8, 0.7, 1.95), M['metal'], bevel=0.02)
box('INT_Sink', (-0.4, 3.5, 1.42), (0.7, 0.45, 0.03), M['metal'])
box('INT_Island_Base', (-1.0, 1.5, 0.85), (2.1, 0.95, 1.0), M['wood'], bevel=0.02)
box('INT_Island_Top', (-1.0, 1.5, 1.38), (2.2, 1.05, 0.06), M['white'], bevel=0.01)
for x in (-1.7, -0.3):
    cylinder('INT_Pendant_Wire', (x, 1.5, 2.8), 0.012, 0.9, M['metal'])
    cylinder('INT_Pendant_Shade', (x, 1.5, 2.35), 0.22, 0.2, M['warm'], 'LIGHTS')

box('INT_DiningTable_Top', (0.0, 0.2, 0.95), (1.7, 0.95, 0.07), M['wood'], bevel=0.02)
for x in (-0.7, 0.7):
    for y in (-0.1, 0.5):
        box('INT_DiningTable_Leg', (x, y, 0.62), (0.07, 0.07, 0.62), M['wood'])
for i, (cx, cy, rot) in enumerate([(-1.2, 0.2, 0), (1.2, 0.2, 0), (0, -0.55, math.pi / 2), (0, 0.95, math.pi / 2)]):
    box('INT_Chair_Seat_%d' % i, (cx, cy, 0.62), (0.5, 0.5, 0.06), M['wood'], bevel=0.02)
    box('INT_Chair_Back_%d' % i, (cx + (-0.23 if rot == 0 else 0), cy + (-0.23 if rot else 0), 1.0),
        (0.06, 0.5, 0.7) if rot == 0 else (0.5, 0.06, 0.7), M['wood'], bevel=0.02)
    for ox in (-0.18, 0.18):
        for oy in (-0.18, 0.18):
            box('INT_Chair_Leg', (cx + ox, cy + oy, 0.45), (0.045, 0.045, 0.42), M['wood'])

# ---------------------------------------------------------------------------
# Bedroom
# ---------------------------------------------------------------------------
box('INT_Rug_Bedroom', (3.3, 2.5, 0.33), (2.8, 2.9, 0.02), M['fabric'], 'INT_Decor')
box('INT_Bed_Frame', (3.3, 2.5, 0.62), (2.0, 2.2, 0.45), M['wood'], bevel=0.03)
box('INT_Bed_Mattress', (3.3, 2.5, 0.98), (1.9, 2.1, 0.25), M['white'], bevel=0.04)
box('INT_Bed_Duvet', (3.3, 2.85, 1.14), (1.9, 1.4, 0.09), M['blue'], bevel=0.03)
for x in (2.85, 3.75):
    box('INT_Bed_Pillow', (x, 1.75, 1.18), (0.72, 0.4, 0.16), M['white'], bevel=0.04)
box('INT_Bed_Headboard', (3.3, 1.25, 1.15), (2.1, 0.16, 1.1), M['wood'], bevel=0.03)
for x in (2.0, 4.65):
    box('INT_Nightstand', (x, 1.6, 0.7), (0.5, 0.5, 0.55), M['wood'], bevel=0.02)
    cylinder('INT_NightLamp', (x, 1.6, 1.08), 0.13, 0.18, M['warm'], 'LIGHTS')
box('INT_Wardrobe', (4.45, 3.4, 1.5), (0.7, 1.5, 2.35), M['wood'], bevel=0.02)
box('INT_WallArt_Frame', (4.88, 0.3, 1.9), (0.04, 0.9, 1.2), M['wood'], 'INT_Decor')
box('INT_WallArt_Canvas', (4.85, 0.3, 1.9), (0.02, 0.78, 1.05), M['white'], 'INT_Decor')

# ---------------------------------------------------------------------------
# Bathroom
# ---------------------------------------------------------------------------
box('INT_Bath_Sink', (-4.6, 3.5, 0.95), (0.75, 0.5, 0.85), M['white'], bevel=0.02)
box('INT_Bath_Mirror', (-4.9, 3.5, 1.8), (0.02, 0.7, 0.9), M['glass'], 'GLASS', uv=False)
box('INT_Bath_Toilet', (-2.85, 3.4, 0.6), (0.45, 0.7, 0.55), M['white'], bevel=0.03)
box('INT_Bath_Shower_Tray', (-3.6, 2.2, 0.34), (1.2, 1.0, 0.06), M['white'])
for x in (-4.2, -3.0):
    box('INT_Bath_ShowerFrame', (x, 1.75, 1.35), (0.04, 0.04, 2.0), M['metal'])

# Terrace furniture
box('EXT_TerraceTable', (0, -5.6, 0.8), (1.3, 0.8, 0.06), M['wood'], 'EXT_Terrain')
for x in (-0.5, 0.5):
    for y in (-5.85, -5.35):
        box('EXT_TerraceTableLeg', (x, y, 0.55), (0.06, 0.06, 0.5), M['wood'], 'EXT_Terrain')
for x in (-1.2, 1.2):
    box('EXT_TerraceChair', (x, -5.6, 0.55), (0.5, 0.5, 0.06), M['wood'], 'EXT_Terrain')
    box('EXT_TerraceChairBack', (x + (-0.22 if x < 0 else 0.22), -5.6, 0.95),
        (0.06, 0.5, 0.7), M['wood'], 'EXT_Terrain')

# ---------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------
bpy.ops.wm.save_as_mainfile(filepath=BLEND)
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=GLB,
    export_format='GLB',
    use_selection=True,
    export_apply=True,
    export_yup=True,
    export_materials='EXPORT',
    export_image_format='AUTO',
    export_lights=False,
    export_cameras=False,
)
print('HOUSE_BUILD_OK objects=%d glb=%s' % (len(bpy.data.objects), GLB))
