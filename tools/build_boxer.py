# Build a game-ready boxer GLB: Mixamo skinned FBX + shared Mixamo animation FBXs.
# Materials come from the original GLB: Mixamo's FBX round-trip drops most textures.
# usage: blender -b -P tools/build_boxer.py -- <skin.fbx> <anim_dir> <source.glb> <out.glb>
import bpy, sys, os, glob, re
from mathutils import Matrix
import math

TURN = Matrix.Rotation(math.pi, 4, 'Y')


def rest_turn(src, dst):
    """TURN if dst's rest pose faces the other way than src's (arms point opposite), else identity.

    Mixamo exports each character's rest in the orientation it was uploaded in, while the skinless
    clips all come from one rest. A motion must then be applied in src's frame *before* the rest
    offset: turning the result afterwards mirrors every joint axis (knees and elbows bend backwards).
    """
    arm = 'mixamorig:LeftArm'
    d = lambda o: (o.data.bones[arm].tail_local - o.data.bones[arm].head_local).normalized()
    return TURN if d(src).dot(d(dst)) < 0 else Matrix.Identity(4)


def retarget(src, dst, name):
    """Bake src armature's current action onto dst as a new action.

    Each dst bone takes src's armature-space motion (pose relative to src rest) applied to dst's rest,
    aligned by rest_turn; only the hips keep translation, scaled to dst's hip height.
    The skins' rests differ from the clips' (legs splayed ~20 deg wider, forearms bent forward), so each
    dst bone is first swung to point along src's rest bone; otherwise that difference stays in every
    frame (knees out, crooked elbows).
    """
    act_src = src.animation_data.action
    f0, f1 = (int(x) for x in act_src.frame_range)
    hips = 'mixamorig:Hips'
    turn = rest_turn(src, dst)
    print('RETARGET', name, 'rest turned' if turn is TURN else 'rest as is')
    h_scale = dst.data.bones[hips].matrix_local.translation.length / src.data.bones[hips].matrix_local.translation.length
    dst.animation_data_create()
    act = bpy.data.actions.new(name)
    dst.animation_data.action = act
    order = [b for b in dst.data.bones]  # bpy lists parents before children
    offset = {}
    for b in order:
        if b.name not in src.data.bones:
            continue
        sb = src.data.bones[b.name]
        rest = turn @ b.matrix_local
        swing = rest.to_3x3().col[1].rotation_difference(sb.matrix_local.to_3x3().col[1]).to_matrix().to_4x4()
        offset[b.name] = sb.matrix_local.inverted() @ swing @ rest
    for pb in dst.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    for f in range(f0, f1 + 1):
        bpy.context.scene.frame_set(f)
        posed = {}
        for b in order:
            if b.name not in src.pose.bones:
                continue
            want = src.pose.bones[b.name].matrix @ offset[b.name]
            if b.parent:
                rel = b.parent.matrix_local.inverted() @ b.matrix_local
                basis = rel.inverted() @ posed[b.parent.name].inverted() @ want
                basis = basis.to_quaternion().to_matrix().to_4x4()
                posed[b.name] = posed[b.parent.name] @ rel @ basis
            else:
                want.translation = src.pose.bones[b.name].matrix.translation * h_scale
                basis = b.matrix_local.inverted() @ want
                posed[b.name] = want
            pb = dst.pose.bones[b.name]
            pb.matrix_basis = basis
            pb.keyframe_insert('rotation_quaternion', frame=f)
            if not b.parent:
                pb.keyframe_insert('location', frame=f)
    return act

skin, anim_dir, source, out = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)

bpy.ops.import_scene.fbx(filepath=skin)
arm = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
arm.name = 'Boxer'
actions = {}
actions['idle'] = arm.animation_data.action
actions['idle'].name = 'idle'

for f in sorted(glob.glob(os.path.join(anim_dir, '*.fbx'))):
    name = os.path.splitext(os.path.basename(f))[0]
    if name.endswith('skin_idle'):
        continue
    objs_before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.fbx(filepath=f)
    new = set(bpy.context.scene.objects) - objs_before
    src = next(o for o in new if o.type == 'ARMATURE')
    actions[name] = retarget(src, arm, name)
    for o in new:
        bpy.data.objects.remove(o, do_unlink=True)

objs_before = set(bpy.context.scene.objects)
mats_before = set(bpy.data.materials)
bpy.ops.import_scene.gltf(filepath=source)
base = lambda n: re.sub(r'\.\d{3}$', '', n)
src_mats = {base(m.name): m for m in set(bpy.data.materials) - mats_before}
for o in set(bpy.context.scene.objects) - objs_before:
    bpy.data.objects.remove(o, do_unlink=True)
for o in bpy.context.scene.objects:
    if o.type == 'MESH':
        for slot in o.material_slots:
            new = src_mats.get(base(slot.material.name))
            print('MAT', slot.material.name, '->', new.name if new else None)
            if new:
                slot.material = new
            # Skin normal maps were baked against the original vertex normals; Mixamo recomputes them,
            # so the map shows faceted triangles on the back. Smooth shading looks right without it.
            mat = slot.material
            if mat and base(mat.name) == 'TORS':
                for link in list(mat.node_tree.links):
                    if link.to_socket.name == 'Normal':
                        mat.node_tree.links.remove(link)

arm.animation_data_create()
arm.animation_data.action = None
for name, a in actions.items():
    a.use_fake_user = True
    tr = arm.animation_data.nla_tracks.new(); tr.name = name
    tr.strips.new(name, int(a.frame_range[0]), a)
    tr.mute = True
print('ACTIONS', sorted(actions))

bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_animation_mode='NLA_TRACKS',
                          export_force_sampling=True, export_optimize_animation_size=True,
                          export_image_format='JPEG', export_jpeg_quality=85, export_tangents=True)
