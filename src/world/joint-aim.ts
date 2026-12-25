import {Quaternion,Vector3,type Object3D} from 'three'

const oldAxis=new Vector3(),newAxis=new Vector3()
const rotation=new Quaternion(),parentRotation=new Quaternion()

/** 把世界坐标中的关节转角换算为父骨骼的局部旋转，保留原始骨长。 */
export function turnJoint(bone:Object3D,origin:Vector3,tip:Vector3,destination:Vector3){
  oldAxis.subVectors(tip,origin).normalize()
  newAxis.subVectors(destination,origin).normalize()
  rotation.setFromUnitVectors(oldAxis,newAxis)
  bone.parent!.getWorldQuaternion(parentRotation)
  rotation.multiply(parentRotation)
  bone.quaternion.premultiply(rotation.premultiply(parentRotation.invert()))
  bone.updateWorldMatrix(false,true)
}
