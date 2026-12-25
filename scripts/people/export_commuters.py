"""使用 uv 管理的 Blender Python 模块处理 Rocketbox 模型和动作。"""
import bpy,sys,os,json,struct
from mathutils import Vector, Matrix
from pathlib import Path
out=Path('characters')
out.mkdir(exist_ok=True)
def load(name):
    bpy.ops.import_scene.fbx(filepath=os.path.abspath('people/'+name+'.fbx'),use_image_search=False)
    return next(ob for ob in bpy.context.selected_objects if ob.type=='ARMATURE')
def converted(body,source,label):
    action=source.animation_data.action
    total=int(action.frame_range[1])
    stride=1 if label=='Walk' else max(3,total//40)
    frames=list(range(1,total,stride))+[total]
    bodies=[b for b in body.pose.bones if b.name in source.pose.bones]
    # 按膝、髋和踝之间的实际比例重定向动作。儿童使用自己的骨骼长度和头身比。
    def leg_length(armature):
        return sum(armature.data.bones['Bip01 L '+part].length for part in ('Thigh','Calf'))
    ratio=leg_length(body)/leg_length(source)
    if .90 < ratio < 1.08:ratio=1
    samples=[]
    for f in frames:
        bpy.context.scene.frame_set(f)
        goal={}
        world=source.matrix_world.copy()
        if label=='Walk':world.translation.y=0
        transform=body.matrix_world.inverted() @ world
        poses={}
        for bone in bodies:
            key=bone.name
            goal[key]=transform @ source.pose.bones[key].matrix
            if ratio!=1:
                position=goal[key].translation.copy()*ratio
                # 坐姿髋部与车厢座垫对齐，小腿自然悬垂。
                if label in ('Sit','Gesture'):position.z+=47*(1-ratio)
                goal[key].translation=position
        for bone in bodies:
            key=bone.name
            local=bone.bone.convert_local_to_pose
            if bone.parent is None:
                mat=local(goal[key],bone.bone.matrix_local,invert=True)
            else:
                mat=local(goal[key],bone.bone.matrix_local,parent_matrix=goal[bone.parent.name],parent_matrix_local=bone.parent.bone.matrix_local,invert=True)
            poses[key]=mat.decompose()
        samples.append((f,poses))
    body.animation_data_create()
    track=bpy.data.actions.new(name=label)
    track.use_fake_user=True
    body.animation_data.action=track
    prev={}
    for f,poses in samples:
        for name,(loc,rot,sc) in poses.items():
            b=body.pose.bones[name]
            if name in prev and prev[name].dot(rot)<0:rot.negate()
            prev[name]=rot.copy()
            b.rotation_mode='QUATERNION'
            b.location=loc
            b.rotation_quaternion=rot
            b.keyframe_insert(data_path='rotation_quaternion',frame=f,group=name)
            if name=='Bip01 Pelvis' or f==1 or f==total:
                b.keyframe_insert(data_path='location',frame=f,group=name)
    body.animation_data.action=None
    return track
def convert(name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    body=load(name)
    body.animation_data_clear()
    for bone in body.data.bones:
        if bone.name.startswith('Bip02 '):
            bone.name='Bip01 '+bone.name[6:]
    mesh=max((ob for ob in bpy.context.scene.objects if ob.type=='MESH'),key=lambda ob:len(ob.data.vertices))
    body.name='Skeleton'
    mesh.name='Commuter'
    mats=[]
    for slot in mesh.material_slots:
        rawname=slot.material.name.lower()
        key='head' if 'head' in rawname else 'opacity' if ('opac' in rawname or 'alpha' in rawname) else 'body'
        mats.append((rawname,key))
        slot.material=bpy.data.materials.new(name=key)
        slot.material.diffuse_color=(1,1,1,1)
    for obj in list(bpy.data.objects):
        if obj not in (body,mesh):bpy.data.objects.remove(obj,do_unlink=True)
    for a in list(bpy.data.actions):bpy.data.actions.remove(a)
    for im in list(bpy.data.images):bpy.data.images.remove(im)
    gender='m' if name.startswith('Male') else 'f'
    clips=[]
    # 按角色分配独立的候车和坐姿动作，避免所有乘客同时点头或摆臂。
    stand='idle_neutral_01'
    seated='sit_chair_idle_neutral_01'
    if name in ['Male_Child_01','Male_Adult_09','Female_Child_02','Female_Adult_04','Male_Adult_08','Female_Adult_11','Female_Adult_02']:
        stand='idle_look_around_01'
    if name in ['Male_Adult_01','Female_Adult_03','Male_Child_02','Female_Adult_07','Female_Child_01','Male_Adult_12']:
        stand='idle_waiting_01'
    if name in ['Male_Adult_11','Female_Child_01','Female_Adult_01','Male_Adult_05','Female_Adult_08','Male_Adult_09','Female_Child_02']:
        seated='sit_chair_idle_look_around'
    if name in ['Female_Adult_11','Male_Adult_08','Female_Adult_04','Male_Adult_02','Female_Adult_03']:
        seated='sit_chair_idle_relaxed_01'
    motions = [('Walk', 'walk_neutral'), ('Stand', stand), ('Sit', seated)]
    # 座椅上偶尔整理衣物、托腮或碰一下头发。运行时回到日常坐姿，避免反复挥手。
    gestures = {
        'Female_Adult_11': 'sit_chair_idle_dust',
        'Female_Adult_03': 'sit_chair_idle_dust',
        'Female_Child_02': 'sit_chair_idle_dust',
        'Male_Adult_09': 'sit_chair_gestic_thoughtful',
        'Male_Child_02': 'sit_chair_gestic_thoughtful',
        'Male_Adult_02': 'sit_chair_idle_scratch_head',
        'Female_Child_01': 'sit_chair_idle_touch_hair',
        'Male_Adult_11': 'sit_chair_gestic_thoughtful',
        'Female_Adult_02': 'sit_chair_idle_touch_hair',
        'Male_Child_01': 'sit_chair_idle_scratch_head',
        'Female_Adult_07': 'sit_chair_idle_touch_hair',
        'Male_Adult_01': 'sit_chair_idle_scratch_head',
    }
    if name in gestures:
        motions.append(('Gesture', gestures[name]))
    for label,anim in motions:
        src=load(gender+'_'+anim)
        clips.append(converted(body,src,label))
        for obj in list(bpy.data.objects):
            if obj not in (body,mesh):bpy.data.objects.remove(obj,do_unlink=True)
        for act in list(bpy.data.actions):
            if act not in clips:bpy.data.actions.remove(act)
    bpy.context.scene.frame_set(1)
    body.animation_data.action=clips[1]
    bpy.context.view_layer.objects.active=body
    for ob in (mesh,body):ob.select_set(True)
    dest=out/(name+'.glb')
    bpy.ops.export_scene.gltf(filepath=str(dest.absolute()),export_format='GLB',use_selection=True,
        export_animation_mode='ACTIONS',export_anim_single_armature=True,export_force_sampling=True,
        export_frame_step=3,export_optimize_animation_size=True,
        export_animations=True,export_skins=True,export_yup=True,export_apply=False,export_materials='EXPORT',
        export_def_bones=True,export_morph=False)
    with dest.open('rb') as f:
        f.seek(12)
        length,kind=struct.unpack('<II',f.read(8))
        data=json.loads(f.read(length))
    print('result',name,dest.stat().st_size,mats,[a['name'] for a in data.get('animations',[])],len(data['nodes']),[m['name'] for m in data['materials']],flush=True)
for kid in sys.argv[1:]:convert(kid)
