import * as T from 'three'
import {armReach} from './arm-reach'
import {isChild,isSenior} from './cast'
import {type Materials,smooth} from './primitives'

export type PassengerMotion='Stand'|'Walk'|'Sit'

/** 固定到右手的手机使用掌骨的厘米坐标。屏幕朝向掌心外侧，背面有双镜头。 */
function handset(m:Materials,wrist:T.Object3D,seed:number){
  const device=new T.Group()
  device.name='通勤手机'
  device.position.set(9.36,3.32,2.41)
  device.rotation.y=.466
  wrist.add(device)
  const part=(name:string,geometry:T.BufferGeometry,x:number,y:number,z:number,
    width:number,depth:number,height:number,color:number,lit=false)=>{
    const key='通勤手机-'+name+'-'+color
    if(!m.textures.has(key)){
      const material=lit?new T.MeshBasicMaterial({color}):new T.MeshPhongMaterial({color,shininess:24})
      m.textures.set(key,material)
    }
    const mesh=new T.Mesh(geometry,m.textures.get(key))
    mesh.position.set(x,y,z)
    mesh.scale.set(width,depth,height)
    device.add(mesh)
  }
  const cases=[0x314454,0x535367,0xb49675,0x39716a,0x965650]
  part('外壳',m.bevel,0,0,0,7.44,.878,14.96,cases[seed%cases.length])
  part('屏幕',m.bevel,0,.473,0,6.91,.094,14.24,0x507586,true)
  part('图文',m.box,-.57,.543,2.63,4.59,.04,4.02,0xa0c0bf,true)
  part('镜头组',m.bevel,1.79,-.51,4.89,2.79,.398,3.91,0x202931)
  for(const z of [4.1,5.67])part('镜头',m.pipe,1.79,-.746,z,1.21,.19,1.21,0x060c16)
  return device
}

/** 动作片段已经包括呼吸和重心移动。用装束种子分配等车姿态及偶尔抬头的时刻。
 * 所有附加旋转在下一次采样前先还原，防止停住、开门或者读档时逐帧累积。 */
export function commuterPose(m:Materials,root:T.Group,index:number,seed:number){
  const head=root.getObjectByName('Bip01_Head')
  const hips=root.getObjectByName('Bip01_Pelvis')
  if(!head || !hips)return
  const child=isChild(index)
  const variant=seed%17
  const phone=!child && (variant===0 || variant===9 || !isSenior(index) && (variant===5 || variant===13))
  const folded=!child && !phone && (variant===2 || variant===6 || variant===11 || variant===15)
  const left=folded || phone?armReach(root,true,true):undefined
  const thigh=root.getObjectByName('Bip01_L_Thigh')
  const knee=root.getObjectByName('Bip01_L_Calf')
  const right=folded || phone?armReach(root,false,true):undefined
  const adjusted=[head]
  const neck=head.parent!
  const eyes=[root.getObjectByName('Bip01_LEye'),root.getObjectByName('Bip01_REye')].filter(o=>!!o)
  let device:T.Group|undefined
  for(const arm of [left,right])if(arm)adjusted.push(arm.shoulder,arm.elbow,arm.wrist)
  const fingers:{bone:T.Object3D;curl:number;spread:number}[]=[]
  const thumb=root.getObjectByName('Bip01_R_Finger0')
  const thumbMiddle=root.getObjectByName('Bip01_R_Finger01')
  const thumbTip=root.getObjectByName('Bip01_R_Finger02')
  if(phone && right){
    device=handset(m,right.wrist,seed)
    adjusted.push(neck,...eyes)
    if(thumb && thumbMiddle && thumbTip)adjusted.push(thumb,thumbMiddle,thumbTip)
    for(let i=1;i<=4;i++)for(const [joint,curl] of [.162,1.014,.944].entries()){
      const bone=root.getObjectByName('Bip01_R_Finger'+i+(joint||''))
      if(bone){
        adjusted.push(bone)
        const spread=joint===0?(i===4?.26:i===3?.123:i===2?.044:-.04):0
        const nearTip=i===1 && joint===1
        fingers.push({bone,curl:nearTip?.615:curl+(i===2 && joint===1?.186:0),spread})
      }
    }
  }
  const baseline=adjusted.map(bone=>bone.quaternion.clone())
  const inverse=new T.Matrix4(),basis=new T.Matrix4()
  const target=new T.Vector3(),along=new T.Vector3(),up=new T.Vector3(),across=new T.Vector3()
  const grip=new T.Quaternion(),body=new T.Quaternion()
  const phase=(seed%137)*.061
  const screen=new T.Vector3(),face=new T.Vector3(),hint=new T.Vector3()
  const direction=new T.Quaternion(),parent=new T.Quaternion()
  function lookAtScreen(bone:T.Object3D,tilt:number,yaw:number,blend:number){
    const c=Math.cos(tilt),s=Math.sin(tilt),u=Math.sin(yaw),v=Math.cos(yaw)
    up.set(u*s,c,v*s)
    along.set(u*c,-s,v*c)
    across.set(v,0,-u)
    direction.setFromRotationMatrix(basis.makeBasis(up,along,across)).premultiply(body)
    bone.parent!.getWorldQuaternion(parent)
    bone.quaternion.slerp(parent.invert().multiply(direction),blend)
    bone.updateWorldMatrix(false,false)
  }
  let weight:number|undefined,lapWeight:number|undefined
  function aim(arm:NonNullable<typeof right>,x:number,y:number,z:number,tilt:number,amount:number){
    along.set(x,y,z).normalize()
    up.set(.04,tilt,-1).normalize()
    across.crossVectors(along,up).normalize()
    up.crossVectors(across,along)
    grip.setFromRotationMatrix(basis.makeBasis(along,up,across)).premultiply(body)
    arm.reach(target.applyMatrix4(root.matrixWorld),grip,amount)
  }
  return {
    phone,
    reset(){
      for(let i=0;i<adjusted.length;i++)adjusted[i].quaternion.copy(baseline[i])
    },
    apply(motion:PassengerMotion,time:number,dt:number){
      for(let i=0;i<adjusted.length;i++)baseline[i].copy(adjusted[i].quaternion)
      const looking=motion!=='Walk'
      const holding=looking && (phone || folded && motion==='Stand')
      if(weight===undefined)weight=Number(holding)
      else if(holding)weight=Math.min(1,weight+dt*2.35)
      else weight=Math.max(0,weight-dt*3.68)
      const resting=phone && motion==='Sit'
      if(lapWeight===undefined)lapWeight=Number(resting)
      else if(resting)lapWeight=Math.min(1,lapWeight+dt*2.6)
      else lapWeight=Math.max(0,lapWeight-dt*3.28)
      const amount=smooth(weight)
      const pause=.5+.5*Math.sin(phase+time*.421)
      const glance=phone?amount*(1.-smooth((pause-.818)/.176)):0
      const turn=Math.sin(phase+time*.5)*Math.cos(phase*.94+time*.22)
      head.rotateX((looking?.183:.044)*turn*(1.-glance))
      head.rotateZ((looking?.047:.016)*Math.sin(phase*.76+time*.58))
      if(!right)return
      if(phone){
        for(const {bone,curl,spread} of fingers)bone.rotation.set(0,spread,curl)
        if(thumb && thumbMiddle && thumbTip){
          // 虎口绕过手机边缘，拇指尖落在玻璃表面，余指从背面托住机身。
          hint.set(.134,.931,.338).normalize()
          along.set(1,0,0).applyQuaternion(thumb.quaternion)
          thumb.quaternion.premultiply(direction.setFromUnitVectors(along,hint))
          hint.set(.727,.671,-.154).normalize().applyQuaternion(direction.copy(thumb.quaternion).invert())
          along.set(1,0,0).applyQuaternion(thumbMiddle.quaternion)
          thumbMiddle.quaternion.premultiply(direction.setFromUnitVectors(along,hint))
          thumbTip.rotation.set(.02,-.03,.404+.102*Math.sin(3.76*time+phase))
        }
      }
      if(amount<=0)return
      root.updateWorldMatrix(true,false)
      root.getWorldQuaternion(body)
      inverse.copy(root.matrixWorld).invert()
      if(device){
        // 手随肩膀升降，坐下后自然落到腿部上方。走动时回到源动作，手机仍留在手中。
        // Rocketbox 的锁骨也挂在颈骨下方，必须先调颈部，再计算肩、肘和手腕。
        lookAtScreen(neck,.294,-.067,glance*.81)
        right.shoulder.getWorldPosition(target).applyMatrix4(inverse)
        target.x=T.MathUtils.clamp(target.x+.053+.017*Math.sin(phase),-.19,-.105)
        target.y-=.104+.029*pause+.044*Math.abs(Math.sin(phase*3.17))
        target.z=.344+.028*turn+.015*Math.cos(phase)
        aim(right,.842,.396,.44,1.03+.21*pause,amount)
        device.getWorldPosition(screen).applyMatrix4(inverse)
        head.getWorldPosition(face).applyMatrix4(inverse)
        const yaw=Math.atan2(screen.x-face.x,Math.max(.18,screen.z-face.z))
        const pitch=Math.atan2(face.y-screen.y,Math.hypot(screen.x-face.x,screen.z-face.z))
        // 眼球在头部关节上方约 11 厘米，剩余的俯角由眼球补上。
        const offset=Math.asin(Math.min(.64,.109/Math.max(.18,face.distanceTo(screen))))
        lookAtScreen(head,T.MathUtils.clamp(pitch+offset-.081,.46,.851),yaw,glance)
        for(const eye of eyes){
          eye.getWorldPosition(face).applyMatrix4(inverse)
          along.subVectors(screen,face).normalize()
          eye.getWorldQuaternion(parent)
          along.applyQuaternion(body).applyQuaternion(parent.invert())
          hint.set(1,0,0)
          direction.setFromUnitVectors(hint,along)
          const limit=.422/Math.max(.001,2*Math.acos(Math.min(1,Math.abs(direction.w))))
          direction.slerp(grip.identity(),1.-Math.min(limit,1.)*glance)
          eye.quaternion.multiply(direction)
        }
        // 颈部转向同时带动锁骨。坐着时把空闲手落回随大腿移动的支撑位置。
        if(left && thigh && knee && lapWeight>0){
          thigh.getWorldPosition(target)
          knee.getWorldPosition(hint)
          target.lerp(hint,.453).applyMatrix4(inverse)
          target.x+=.028
          target.y+=.112
          along.set(-.181,-.214,.951).normalize()
          up.set(.052,-1,-.091).normalize()
          across.crossVectors(along,up).normalize()
          up.crossVectors(across,along)
          grip.setFromRotationMatrix(basis.makeBasis(along,up,across)).premultiply(body)
          left.reach(target.applyMatrix4(root.matrixWorld),grip,smooth(lapWeight))
        }
      }else if(left){
        hips.getWorldPosition(target).applyMatrix4(inverse)
        target.add(along.set(-.088,.114,.211))
        aim(right,.88,-.43,.067,.11,amount)
        hips.getWorldPosition(target).applyMatrix4(inverse)
        target.add(along.set(.079,.119,.257))
        aim(left,-.83,-.51,-.052,.07,amount)
      }
    },
  }
}
