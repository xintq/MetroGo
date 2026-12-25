import {strict as assert} from 'node:assert'
import {InstancedMesh} from 'three'
import type {TramTraffic} from '../../../src/world/tram-way'
import type {Traffic} from '../../../src/world/traffic'

export interface Car {
  family:string; x:number; y:number; z:number; dx:number; dz:number; weight:number
}

export function carsInView(street:TramTraffic|Traffic,center?:{x:number;z:number}){
  const cars:Car[]=[]
  for(const body of street.group.children){
    if(!(body instanceof InstancedMesh) || !body.name.includes(' · '))continue
    const data=body.instanceMatrix.array
    const colors=body.instanceColor!.array
    const visibility=body.geometry.getAttribute('visibility')
    for(let i=0;i<body.count;i++){
      const k=i*16
      const x=data[k+12],z=data[k+14]
      if(center && (x-center.x)**2+(z-center.z)**2>134**2)continue
      const family=body.name+' '+colors[3*i]+','+colors[3*i+1]+','+colors[3*i+2]
      const weight=visibility.getX(i)
      assert(weight>=0 && weight<=1)
      cars.push({family,weight,x,y:data[k+13],z,dx:data[k+8],dz:data[k+10]})
    }
  }
  return cars
}
