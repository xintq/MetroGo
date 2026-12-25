import * as T from 'three'
import {Batch,randomSeed,type Materials} from './primitives'
import {CourtGates} from './court-gates'
import type {GeoTile} from './street-projection'

export type RoofCourt=NonNullable<GeoTile['courts']>[number]
export const housingFloor=3.08

/** 十栋住宅从完整顶板起算。下层墙体由 buildingPlots 沿实际车道分段落地。 */
export function buildRoofCourts(group:T.Group,m:Materials,courts:RoofCourt[],low:boolean,night:boolean,decks?:GeoTile['stationDecks']){
  const vertices:number[]=[],faces:number[]=[],colors:number[]=[]
  const trim=new Batch(m)
  const gates=new CourtGates()
  const vegetation=randomSeed(1356081805)
  const north=courts.find(c=>c.way===1356081791)!
  const south=courts.find(c=>c.way===1356081792)!
  const passage=courts.find(c=>c.way===1356081793)!
  const shell=new T.Color(0xe4e7e4),roof=new T.Color(0xb7c4c6)
  const stone=new T.Color(0xb7b5a9),grass=new T.Color(0x9ab877),underside=new T.Color(0x727c83)

  function solid(ring:number[],base:number,top:number,cover:T.Color,wall:T.Color,gate?:RoofCourt){
    const start=vertices.length/3
    const contour:T.Vector2[]=[]
    for(let i=0;i<ring.length;i+=2){
      const x=ring[i],z=ring[i+1]
      contour.push(new T.Vector2(x,z))
      vertices.push(x,top,z,x,base,z)
      colors.push(cover.r,cover.g,cover.b,underside.r,underside.g,underside.b)
    }
    if(gate)gates.add(gate,contour,cover,trim,low,night)
    for(const [a,b,c] of T.ShapeUtils.triangulateShape(contour,[])){
      if(!gate)faces.push(start+2*c,start+2*b,start+2*a)
      faces.push(start+2*a+1,start+2*b+1,start+2*c+1)
    }
    const clockwise=T.ShapeUtils.isClockWise(contour)
    for(const [i,p] of contour.entries()){
      const q=contour[(i+1)%contour.length]
      const k=vertices.length/3
      vertices.push(p.x,base,p.y,p.x,top,p.y,q.x,top,q.y,q.x,base,q.y)
      for(const shade of [.78,1,1,.78])colors.push(shade*wall.r,shade*wall.g,shade*wall.b)
      for(const index of clockwise?[0,2,1,0,3,2]:[0,1,2,0,2,3])faces.push(k+index)
    }
    return {contour,side:clockwise?1:-1}
  }

  for(const court of courts){
    const {top,thickness,outline,towers}=court
    const opening=court.entrances
    const approach=opening.length && decks?.map(road=>road.transitions?.[road.points.length/5-1])
      .find(end=>end?.x!==undefined && end.z!==undefined && Math.hypot(end.x-opening[0][0],end.z-opening[0][1])<.004)
    const gateHalf=court.gateHalf??(approach?approach.half:3.3)
    const gate=opening.length?{...court,gateHalf}:undefined
    const deck=solid(outline,top-thickness,top,towers.length?grass:stone,stone,gate)
    // 便道接头与中间的过街通道留出开口，栏板向庭院内退半步。
    for(const [i,p] of deck.contour.entries()){
      const q=deck.contour[(i+1)%deck.contour.length]
      const length=p.distanceTo(q)
      if(length<.5)continue
      const yaw=Math.atan2(p.y-q.y,q.x-p.x)
      const mid=p.clone().lerp(q,.5)
      // 护栏在便道的路缘外侧接住院墙。斜度不同的两条匝道不能套同一开口宽度。
      const inset=(v:T.Vector2)=>opening.some(([x,z])=>Math.hypot(v.x-x,v.y-z)<.15)?gateHalf+.092:0
      const a=inset(p),b=inset(q),width=length-a-b
      if(width<.5)continue
      // 连廊南北对接的边段不围栏。
      if(court===passage && Math.abs(p.x-q.x)>Math.abs(p.y-q.y))continue
      if(court!==passage && (Math.abs(mid.x-passage.outline[0]-23)<27 &&
        Math.abs(mid.y-passage.outline[1]-14)<28))continue
      trim.at(mid.x,top,mid.y,yaw)
      trim.box(0xdcdad0,(a-b)*.5,.23,-deck.side*.16,width,.55,.31)
      trim.box(0x617b78,(a-b)*.5,.85,-deck.side*.16,width,.095,.105)
      const n=Math.ceil(width/(low?4:2.55))
      for(let j=0;j<=n;j++)trim.box(0x677676,a-length/2+width*j/n,.68,-deck.side*.16,.075,.46,.075)
    }
    for(const tower of towers){
      const height=tower.storeys*housingFloor
      const {contour,side}=solid(tower.outline,top,top+height,roof,shell)
      const lights=randomSeed(tower.way)
      for(const [i,p] of contour.entries()){
        const q=contour[(i+1)%contour.length]
        const length=p.distanceTo(q)
        const yaw=Math.atan2(p.y-q.y,q.x-p.x)
        trim.at((p.x+q.x)/2,top,(p.y+q.y)/2,yaw)
        trim.box(0x455b67,0,height-.21,side*.08,length+.19,.4,.36)
        trim.box(0xe0e0d9,0,height+.07,-side*.1,length+.2,.19,.52)
        if(length<4)continue
        const long=length>21
        const bays=long?Math.max(3,Math.round(length/4.55)):2
        const span=length/bays
        for(let level=0;level<tower.storeys;level++){
          const y=(level+.5)*housingFloor
          const glow=night && lights()<.34
          trim.box(glow?0xffd69a:0x516a79,0,y,side*.025,length-(long?.72:1.75),2.02,.08,glow?m.flat:m.lit)
          if(!low && long){
            trim.box(0x8caaa9,0,y-.73,side*.23,length-.75,.66,.12)
            trim.box(0xe9ebe7,0,y-1.11,side*.14,length-.42,.17,.48)
          }
        }
        for(let j=1;j<bays;j++){
          trim.box(0xf2eee6,span*(j-bays/2),height*.5,.16*side,long?.55:1.32,height,.35)
        }
        if(!low && long){
          for(let j=0;j<bays;j++){
            trim.box(0x344c55,span*(j+.5-bays/2),height*.5,.074*side,.089,height-.61,.063)
          }
          const panels=Math.floor(length/7)
          for(let j=0;j<panels;j++){
            trim.box(0x465f71,(j-(panels-1)/2)*5.45,height+.25,-side*3.1,4.87,.29,2.38)
          }
        }
      }
    }
    trim.at()
    for(const [x,z] of court.gardens){
      const h=2.1+vegetation()*3.05
      trim.pole(0x79614b,x,top+h*.31,z,.16,h*.65)
      trim.shape(m.leaves,m.lit,vegetation()<.38?0x779d54:0x558958,x,top+h*.71,z,h*.72,h*.83,h*.68)
      if(!low)trim.shape(m.leaves,m.lit,0x759d4c,x+.44,top+.35,z-.55,2.34,.9,1.77)
    }
  }
  // 过街通道南端与较低的庭院之间按实际高差放样台阶，三春街从下面穿过。
  const [x,z,u,v]=passage.outline.slice(-4)
  const turn=Math.atan2(v-z,x-u)
  const drop=north.top-south.top
  const steps=Math.ceil(drop/.17)
  trim.at((x+u)/2,south.top,(z+v)/2,turn)
  for(let i=0;i<steps;i++){
    const height=drop*(1-i/steps)
    trim.box(i%2?0xc7c5bd:0xd9d8d1,0,height*.5,(i+.5)*.33,9.2,height,.33)
  }
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  let material=m.textures.get('roofs')
  if(!material){
    material=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})
    m.textures.set('roofs',material)
  }
  const model=new T.Mesh(geometry,material)
  model.name='沁园住宅和庭院顶板'
  model.receiveShadow=true
  model.castShadow=true
  group.add(model)
  gates.finish(group,material)
  trim.finish(group,false,true)
}
