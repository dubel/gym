# Gym GLB for the game: bake skin, split ring into loose parts (ropes/posts fade separately), punching bags
# into swingable objects, shrink textures.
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
# punching bags: lift each one (bag, caps, straps, its short chain) out of the equipment strip into
# its own object Bag_<i>, origin on the wall beam it hangs from, so the game can swing it.
# The model hangs them for a taller person: lower them by BAG_DROP (the game adds the chain above).
BAG_DROP = 0.72
from mathutils import Vector, Matrix
def world_box(o):
    bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
    return Vector([min(v[i] for v in bb) for i in range(3)]), Vector([max(v[i] for v in bb) for i in range(3)])
strip = bpy.data.objects['Object_16']
bpy.ops.object.select_all(action='DESELECT'); strip.select_set(True); bpy.context.view_layer.objects.active = strip
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.separate(type='LOOSE'); bpy.ops.object.mode_set(mode='OBJECT')
# objects joined away are deleted, so track pieces by name
boxes = {o.name: world_box(o) for o in sc.objects if o.select_get()}
bodies = [n for n, (mn, mx) in boxes.items() if 0.4 < mx.x - mn.x < 0.5 and 0.4 < mx.y - mn.y < 0.5 and 1.1 < mx.z - mn.z < 1.3]
used = set()
for i, name in enumerate(sorted(bodies, key=lambda n: boxes[n][0].y)):
    bmn, bmx = boxes[name]
    c = (bmn + bmx) / 2
    group = [n for n, (mn, mx) in boxes.items()
             if n not in used and (((mn + mx) / 2).xy - c.xy).length < 0.32 and mn.z > bmn.z - 0.1 and mx.z < 3.15]
    used.update(group)
    top = max(boxes[n][1].z for n in group)
    body = bpy.data.objects[name]
    bpy.ops.object.select_all(action='DESELECT')
    for n in group: bpy.data.objects[n].select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()
    body.name = body.data.name = f'Bag_{i}'
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    body.data.transform(Matrix.Translation((0, 0, -BAG_DROP)))
    pivot = Vector((c.x, c.y, top))
    sc.cursor.location = pivot
    bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
    # local heights (exported as glTF extras; Blender Z becomes the game's Y): bag body and the gap to the beam
    body['bag_top'] = bmx.z - BAG_DROP - top
    body['bag_bottom'] = bmn.z - BAG_DROP - top
    body['bag_radius'] = (bmx.x - bmn.x) / 2
    body['chain_bottom'] = -BAG_DROP
    print('BAG', i, [round(v, 2) for v in pivot], len(group))
rest = [bpy.data.objects[n] for n in boxes if n not in used]
bpy.ops.object.select_all(action='DESELECT')
for o in rest: o.select_set(True)
bpy.context.view_layer.objects.active = rest[0]
bpy.ops.object.join()
rest[0].name = 'Object_16'
# decimate dense props (machines, towels, dumbbells); ring/walls stay exact
for o in sc.objects:
    if o.type == 'MESH' and len(o.data.vertices) > 8000 and not o.name.startswith(('Ring_', 'Bag_')):
        m = o.modifiers.new('dec', 'DECIMATE'); m.ratio = 0.2
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier='dec')
for img in bpy.data.images:
    if img.size[0] > 1024:
        img.scale(1024, max(1, int(img.size[1] * 1024 / img.size[0])))
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_image_format='JPEG',
                          export_jpeg_quality=80, export_animations=False, export_skins=False, export_extras=True,
                          export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7)
