"""Render two quick verification stills from house.blend (Cycles CPU)."""

import bpy
import math
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'assets'))
bpy.ops.wm.open_mainfile(filepath=os.path.join(ROOT, 'house.blend'))

scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 16
scene.render.resolution_x = 800
scene.render.resolution_y = 600
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.world.use_nodes = True
bg = scene.world.node_tree.nodes.get('Background')
bg.inputs['Color'].default_value = (0.42, 0.56, 0.78, 1)
bg.inputs['Strength'].default_value = 0.7

area_data = bpy.data.lights.new('PreviewInteriorFill', type='AREA')
area_data.energy = 900
area_data.shape = 'DISK'
area_data.size = 4
area = bpy.data.objects.new('PreviewInteriorFill', area_data)
scene.collection.objects.link(area)
area.location = (-1, 0, 3.2)
area.rotation_euler = (0, 0, 0)

sun_data = bpy.data.lights.new('PreviewSun', type='SUN')
sun_data.energy = 2.2
sun_data.angle = math.radians(5)
sun = bpy.data.objects.new('PreviewSun', sun_data)
scene.collection.objects.link(sun)
sun.rotation_euler = (math.radians(48), 0, math.radians(-32))

cam_data = bpy.data.cameras.new('PreviewCam')
cam = bpy.data.objects.new('PreviewCam', cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
cam_data.lens = 28


def render(name, loc, target):
    cam.location = loc
    direction = [target[i] - loc[i] for i in range(3)]
    cam.rotation_euler = (
        math.atan2(direction[2], math.hypot(direction[0], direction[1])),
        0,
        math.atan2(-direction[0], direction[1]),
    )
    # Use track-to for reliable aiming.
    bpy.ops.object.select_all(action='DESELECT')
    cam.select_set(True)
    bpy.context.view_layer.objects.active = cam
    track = cam.constraints.new('TRACK_TO')
    target_obj = bpy.data.objects.new('Target', None)
    scene.collection.objects.link(target_obj)
    target_obj.location = target
    track.target = target_obj
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'
    scene.render.filepath = os.path.join(ROOT, name)
    bpy.ops.render.render(write_still=True)
    cam.constraints.remove(track)
    bpy.data.objects.remove(target_obj, do_unlink=True)


render('preview-exterior.png', (14, -16, 7), (0, 0, 2))
render('preview-interior.png', (-1.5, -3.0, 1.7), (1.5, 2.5, 1.3))
print('PREVIEW_OK')
