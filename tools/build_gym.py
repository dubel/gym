# Gym GLB for the game: bake skin, split ring into loose parts (ropes/posts fade separately), shrink textures.
# usage: blender -b -P tools/build_gym.py -- <in.glb> <out.glb>
import bpy, sys
src, out = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
sc = bpy.context.scene
for o in list(sc.objects):
    if o.name == 'Icosphere':
        bpy.data.objects.remove(o)
# bake armature deformation, drop armatures
for o in sc.objects:
    if o.type == 'MESH':
        bpy.context.view_layer.objects.active = o
        for m in list(o.modifiers):
            if m.type == 'ARMATURE':
                bpy.ops.object.modifier_apply(modifier=m.name)
bpy.context.view_layer.update()
for o in sc.objects:
    if o.type == 'MESH':
        mw = o.matrix_world.copy(); o.parent = None; o.matrix_world = mw
for o in list(sc.objects):
    if o.type != 'MESH':
        bpy.data.objects.remove(o)
# split ring
bpy.ops.object.select_all(action='DESELECT')
arena = [o for o in sc.objects if o.type == 'MESH' and 'Training Arena' in o.name]
for o in arena:
    o.select_set(True)
bpy.context.view_layer.objects.active = arena[0]
bpy.ops.object.join()
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.remove_doubles(threshold=0.0005)
bpy.ops.mesh.separate(type='LOOSE'); bpy.ops.object.mode_set(mode='OBJECT')
parts = [o for o in sc.objects if o.select_get()]
for i, o in enumerate(parts):
    o.name = f'Ring_{i:03d}'
print('RING_PARTS', len(parts))
# decimate dense props (machines, towels, dumbbells); ring/walls stay exact
for o in sc.objects:
    if o.type == 'MESH' and len(o.data.vertices) > 8000 and not o.name.startswith('Ring_'):
        m = o.modifiers.new('dec', 'DECIMATE'); m.ratio = 0.2
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier='dec')
for img in bpy.data.images:
    if img.size[0] > 1024:
        img.scale(1024, max(1, int(img.size[1] * 1024 / img.size[0])))
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_image_format='JPEG',
                          export_jpeg_quality=80, export_animations=False, export_skins=False,
                          export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7)
