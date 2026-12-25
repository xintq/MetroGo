import {Matrix4,Quaternion,Vector3,type Object3D,type SkinnedMesh} from 'three'
import {turnJoint} from './joint-aim'

export interface FootVertices {left:number[];right:number[]}

const hip=new Vector3(),knee=new Vector3(),ankle=new Vector3(),target=new Vector3()
const direction=new Vector3(),forward=new Vector3(),bend=new Vector3(),kneeGoal=new Vector3()
const orientation=new Quaternion(),parentRotation=new Quaternion()

/** 站立时稍屈较低一侧的膝关节，使两只鞋底等高。保持脚尖原来的方向。 */
function leg(model:Object3D,side:string){
  const thigh=model.getObjectByName('Bip01_'+side+'_Thigh')!
  const calf=model.getObjectByName('Bip01_'+side+'_Calf')!
  const foot=model.getObjectByName('Bip01_'+side+'_Foot')!
  const pose=[thigh,calf,foot].map(bone=>({bone,rotation:bone.quaternion.clone()}))
  let adjusted=false
  return {
    reset(){
      if(!adjusted)return
      for(const entry of pose)entry.bone.quaternion.copy(entry.rotation)
      adjusted=false
    },
    lift(meters:number){
      if(meters<.0002)return
      for(const entry of pose)entry.rotation.copy(entry.bone.quaternion)
      adjusted=true
      thigh.getWorldPosition(hip)
      calf.getWorldPosition(knee)
      foot.getWorldPosition(ankle)
      foot.getWorldQuaternion(orientation)
      const upper=hip.distanceTo(knee),lower=knee.distanceTo(ankle)
      const up=model.parent!.matrixWorld
      target.setFromMatrixColumn(up,1).multiplyScalar(meters).add(ankle)
      direction.subVectors(target,hip).normalize()
      const length=target.distanceTo(hip)
      const along=(length*length+upper*upper-lower*lower)/(2*length)
      const reach=Math.sqrt(Math.max(0,upper*upper-along*along))
      forward.setFromMatrixColumn(up,2).normalize()
      bend.subVectors(knee,hip)
      bend.addScaledVector(direction,-bend.dot(direction))
      if(bend.dot(forward)<.012)bend.copy(forward).addScaledVector(direction,-forward.dot(direction))
      kneeGoal.copy(hip).addScaledVector(direction,along).addScaledVector(bend.normalize(),reach)
      turnJoint(thigh,hip,knee,kneeGoal)
      calf.getWorldPosition(knee)
      foot.getWorldPosition(ankle)
      turnJoint(calf,knee,ankle,target)
      calf.getWorldQuaternion(parentRotation)
      foot.quaternion.copy(parentRotation.invert().multiply(orientation))
      foot.updateWorldMatrix(false,true)
    },
  }
}

/** 只读取鞋底可能着地的少量顶点。用混合动作后的骨架测高，避免人从行走切到站立时短暂陷地。 */
export function footContact(model:Object3D,body:SkinnedMesh,vertices:FootVertices){
  const seated=model.position.y
  const local=new Matrix4()
  const point=new Vector3()
  const left=leg(model,'L'),right=leg(model,'R')
  function height(indices:number[]){
    let bottom=Infinity
    for(const i of indices){
      body.getVertexPosition(i,point).applyMatrix4(local)
      bottom=Math.min(bottom,point.y)
    }
    return bottom
  }
  return {
    reset(){
      left.reset()
      right.reset()
      model.position.y=seated
    },
    apply(standing:number,walking:number){
      const weight=Math.min(1,standing+walking)
      if(weight<=0 || !model.parent)return
      model.parent.updateWorldMatrix(true,false)
      model.updateMatrixWorld(true)
      local.copy(model.parent.matrixWorld).invert().multiply(body.matrixWorld)
      let a=height(vertices.left),b=height(vertices.right)
      const amount=Math.max(0,(standing-.8)*5)
      if(amount>0 && Math.abs(a-b)>.0002){
        const lift=Math.min(.025,Math.abs(a-b))*amount
        if(a<b){
          left.lift(lift)
          a=height(vertices.left)
        }else{
          right.lift(lift)
          b=height(vertices.right)
        }
      }
      model.position.y+=(.0015-Math.min(a,b))*weight
    },
  }
}
