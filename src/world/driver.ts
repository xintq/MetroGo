import * as T from 'three'
import type { DriverSeat } from './cab-detail'
import { cast, isMale } from './cast'
import { armReach } from './arm-reach'

export const driverModels=cast.flatMap((actor,index)=>actor.crew?[index]:[])

/** 司机双脚始终放在脚踏上。只固定坐姿片段的下肢，保留肩膀、呼吸和抬头动作。
 * 同一份乘客动画原件还要供客室使用，不能原地修改。
 */
export function drivingClip(sitting:T.AnimationClip){
  const tracks=sitting.tracks.map(track=>{
    if(!/_(Pelvis|Thigh|Calf|Foot|Toe0)\./.test(track.name))return track
    return track.clone().trim(0,0)
  })
  return new T.AnimationClip('Sit',sitting.duration,tracks)
}

/** 根据坐姿骨架量得的头部高度对齐头枕，单轨车厢的纵向缩放不作用于人物。 */
export function seatDriver(root:T.Group,seat:DriverSeat,model:number,car:T.Group,tram:boolean){
  const scale=tram?.879:.944
  const depth=car.scale.z
  const head=isMale(model)?1.267:1.203
  root.scale.set(scale,scale,scale/depth)
  root.position.set(seat.x,seat.headY-head*scale,seat.backZ-(tram?.145:.272/depth))
  root.rotation.y=Math.PI
  car.add(root)
}

/** 根据两段臂长和手柄位置计算肘部姿势。坐姿动画继续控制肩膀和头部。 */
function reachControls(root:T.Group,left:boolean,target:T.Vector3){
  const prefix=left?'Bip01_L_':'Bip01_R_'
  const arm=armReach(root,left)
  if(!arm)return
  // 手掌朝向台面，两手拇指向内。右手握住手柄，左手轻放在按钮旁。
  const forward=new T.Vector3(left?.085:-.06,left?-.168:-.095,-1).normalize()
  const across=new T.Vector3().crossVectors(forward,new T.Vector3(0,-1,0)).normalize()
  const palm=new T.Vector3().crossVectors(across,forward).normalize()
  const rest=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(forward,palm,across))
  const grip=new T.Quaternion()
  const fingers:{bone:T.Object3D;angle:number}[]=[]
  const curl=left?[.203,.282,.112]:[.86,1.02,.52]
  for(let finger=1;finger<=4;finger++){
    for(const [index,angle] of curl.entries()){
      const bone=root.getObjectByName(prefix+'Finger'+finger+(index||''))
      if(bone)fingers.push({bone,angle})
    }
  }
  const goal=new T.Vector3()
  return ()=>{
    goal.copy(target).applyMatrix4(root.parent!.matrixWorld)
    root.parent!.getWorldQuaternion(grip)
    arm.reach(goal,grip.multiply(rest))
    for(const {bone,angle} of fingers)bone.rotation.set(0,0,angle)
    arm.wrist.updateWorldMatrix(false,true)
  }
}

export function driverPose(root:T.Group,seat:DriverSeat){
  const {x,deskY,gripZ,vintage}=seat
  const left=reachControls(root,true,new T.Vector3(x-.18,deskY+.134,gripZ+.076))
  const right=reachControls(root,false,new T.Vector3(x+.17,deskY+(vintage?.218:.242),gripZ+.079))
  return ()=>{
    if(!root.parent)return
    root.updateWorldMatrix(true,true)
    left?.()
    right?.()
  }
}
