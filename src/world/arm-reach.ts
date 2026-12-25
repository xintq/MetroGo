import * as T from 'three'
import {turnJoint} from './joint-aim'

/** 按骨架的真实上臂、前臂长度解肘部位置。目标点和掌心姿态都使用世界坐标。
 * 仅转动关节，保留原始动画中的位置和骨长。 */
export function armReach(root:T.Group,left:boolean,rotateForearm=false){
  const prefix=left?'Bip01_L_':'Bip01_R_'
  const shoulder=root.getObjectByName(prefix+'UpperArm')
  const elbow=root.getObjectByName(prefix+'Forearm')
  const wrist=root.getObjectByName(prefix+'Hand')
  if(!shoulder || !elbow || !wrist)return
  const arm=new T.Vector3(),hand=new T.Vector3(),joint=new T.Vector3(),elbowGoal=new T.Vector3()
  const direction=new T.Vector3(),bend=new T.Vector3()
  const rotation=new T.Quaternion(),parentRotation=new T.Quaternion(),goal=new T.Vector3()
  const neutral=wrist.quaternion.clone().invert()
  const forward=new T.Vector3(1,0,0)
  const reach=(target:T.Vector3,grip:T.Quaternion,weight=1)=>{
    if(weight<=0)return
    shoulder.getWorldPosition(arm)
    elbow.getWorldPosition(joint)
    wrist.getWorldPosition(hand)
    const upper=arm.distanceTo(joint),lower=joint.distanceTo(hand)
    goal.copy(hand).lerp(target,weight)
    direction.subVectors(goal,arm).normalize()
    const length=T.MathUtils.clamp(arm.distanceTo(goal),Math.abs(upper-lower)+.007,upper+lower-.006)
    // 肘尖稍向外下方，接近伸直时也不会切换弯曲方向。
    bend.set(left?.39:-.39,-1,-.28).transformDirection(root.matrixWorld)
    bend.addScaledVector(direction,-bend.dot(direction)).normalize()
    const along=(length*length+upper*upper-lower*lower)/(2*length)
    const away=Math.sqrt(Math.max(0,upper*upper-along*along))
    elbowGoal.copy(arm).addScaledVector(direction,along).addScaledVector(bend,away)
    turnJoint(shoulder,arm,joint,elbowGoal)
    elbow.getWorldPosition(joint)
    wrist.getWorldPosition(hand)
    turnJoint(elbow,joint,hand,goal)
    elbow.getWorldQuaternion(parentRotation)
    wrist.quaternion.slerp(parentRotation.invert().multiply(grip),weight)
    if(rotateForearm){
      // 掌心翻转主要来自前臂旋转。该骨架的腕关节落在前臂的局部正 X 轴上。
      rotation.copy(wrist.quaternion).multiply(neutral)
      const roll=2*Math.atan2(rotation.x*Math.sign(rotation.w),Math.abs(rotation.w))
      const relative=T.MathUtils.clamp(roll*.77,-1.61,1.61)*weight
      elbow.rotateX(relative)
      wrist.quaternion.premultiply(rotation.setFromAxisAngle(forward,-relative))
      elbow.updateWorldMatrix(false,true)
    }else wrist.updateWorldMatrix(false,true)
  }
  return {shoulder,elbow,wrist,reach}
}
