import * as T from 'three'
import {Batch,paint,randomSeed,type Materials,type XYZ} from './primitives'
import {vehicleFinish,vehicleShape} from './vehicles'
import type {StreetGround} from './street-grounds'

/** 中心相对场地长、短边的毫米坐标。正负号指向通道，1 为垂直车位，2 为平行车位。 */
export type Bay=[s:number,t:number,side:number]
/** 铺装面中心的毫米标高，两个方向的坡度按十万分之一保存。 */
export type ParkedCar=[bay:number,y:number,along:number,across:number]

const colors=[0xf1f0eb,0x243b59,0x888f93,0xe6e8ed,0x303636,0xa53c34,0xacc2c8,0x585f72]
const shapes=new WeakMap<Materials,T.BufferGeometry>()

/** 停车线和车影画在同一张路面纹理上，不向沥青上再压一片面。 */
export function parkingSurface(site:StreetGround){
  const [,,,,length,width]=site.frame
  const scale=Math.min(18,1280/Math.max(length,width))
  const w=Math.ceil(length*scale),h=Math.ceil(width*scale)
  return paint(w,h,c=>{
    const random=randomSeed(site.way)
    c.fillStyle='#787d7e'
    c.fillRect(0,0,w,h)
    for(let i=0;i<w*h*.074;i++){
      c.fillStyle=random()>.5?'rgba(26,35,31,.10)':'rgba(250,237,204,.09)'
      c.fillRect(random()*w,random()*h,1.8,1.6)
    }
    c.translate(w*.5,h*.5)
    c.scale(w/length,-h/width)
    c.lineWidth=.093
    c.strokeStyle='#e2e4de'
    const occupied=new Set(site.parked?.map(row=>row[0]))
    for(const [index,[s,t,side]] of (site.bays??[]).entries()){
      c.save()
      c.translate(s*.001,t*.001)
      c.scale(1,Math.sign(side))
      const parallel=Math.abs(side)===2
      const a=parallel?3.04:1.24,b=parallel?1.24:2.54
      c.beginPath()
      c.moveTo(-a,b)
      c.lineTo(-a,-b)
      c.lineTo(a,-b)
      c.lineTo(a,b)
      c.stroke()
      if(!parallel){
        c.fillStyle='#e5c670'
        for(const x of [-.76,.76])c.fillRect(x-.26,-2.14,.52,.13)
      }
      if(occupied.has(index)){
        c.scale(parallel?2.94:1.42,parallel?1.42:2.94)
        const shadow=c.createRadialGradient(0,0,.24,0,0,1.02)
        shadow.addColorStop(0,'rgba(9,17,23,.68)')
        shadow.addColorStop(.71,'rgba(12,21,28,.46)')
        shadow.addColorStop(1,'rgba(12,21,28,0)')
        c.fillStyle=shadow
        c.fillRect(-1.02,-1.02,2.04,2.04)
      }
      c.restore()
    }
  })
}

/** 用实绘停车位下的切平面构造正交车轴，沿两种坡度同时倾斜。 */
export function parkingPose(site:StreetGround,car:ParkedCar){
  const [id,y,slopeS,slopeT]=car
  const [s,t,side]=site.bays![id]
  const [x,z,u,v]=site.frame
  const along=slopeS*.00001,across=slopeT*.00001
  const up=new T.Vector3(-u*along+v*across,1,-v*along-u*across).normalize()
  const forward=Math.abs(side)===2?new T.Vector3(u,along,v):new T.Vector3(-v,across,u)
  forward.normalize().multiplyScalar(Math.sign(side))
  const right=new T.Vector3().crossVectors(up,forward).normalize()
  return new T.Matrix4().makeBasis(right,up,forward)
    .setPosition(x+(u*s-v*t)*.001,y*.001+.003,z+(v*s+u*t)*.001)
}

export function parkedVehicles(parent:T.Group,m:Materials,sites:StreetGround[],night:boolean){
  const count=sites.reduce((sum,site)=>sum+(site.parked?.length??0),0)
  if(!count)return
  let shape=shapes.get(m)
  if(!shape){
    shape=vehicleShape('car',m)
    shapes.set(m,shape)
  }
  const cars=new T.InstancedMesh(shape,vehicleFinish(m,night,false,true),count)
  cars.name='路端停车场 · 停放车辆'
  const paintColor=new T.Color()
  let id=0
  for(const site of sites){
    const random=randomSeed(site.way)
    for(const car of site.parked??[]){
      cars.setMatrixAt(id,parkingPose(site,car))
      cars.setColorAt(id++,paintColor.setHex(colors[Math.floor(random()*colors.length)]))
    }
  }
  parent.add(cars)
}

/** 学苑广场车场南侧临坡。栏杆落在坡台内缘，西侧避开步道。 */
export function terraceRailing(batch:Batch,site:StreetGround){
  if(!site.terrace||!site.plane)return
  const [x,z,u,v,length,width]=site.frame
  const [a,b,y,dx,dz]=site.plane
  const foot=(s:number):XYZ=>{
    const t=width*.5-.51
    const east=x+Math.sign(u)*(s*u-t*v),south=z+Math.sign(u)*(s*v+t*u)
    return [east,y+.032+dx*(east-a)+dz*(south-b),south]
  }
  const start=-length*.5+2.55,stop=length*.5-1.42
  const pieces=Math.ceil((stop-start)/2.3)
  for(let i=0;i<=pieces;i++){
    const [east,base,south]=foot(start+(stop-start)*i/pieces)
    batch.pole(0x69757a,east,base+.43,south,.096,.88,batch.m.metal)
  }
  for(const offset of [.31,.85]){
    const first=foot(start),last=foot(stop)
    first[1]+=offset
    last[1]+=offset
    batch.beam(0xa6b1b1,first,last,.11,batch.m.metal)
  }
}
