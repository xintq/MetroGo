import {describe,expect,test} from 'bun:test'
import {Float32BufferAttribute,BufferGeometry,Group,InstancedMesh,Mesh,MeshBasicMaterial} from 'three'
import {applyStreetPlan,streetTerrain,NO_LEFT,NO_RIGHT,REPLACED,ON_BRIDGE,STREET_GRID,type StreetPlan} from '../src/world/road-plan'
import {Pavement,buildStreets,type Road} from '../src/world/roads'
import {distantGeometry} from '../src/world/distant-streets'
import {addJunctions,JUNCTION_KERB} from '../src/world/street-junctions'
import {roadPose} from '../src/world/road-flow'
import {Batch,Materials,originalShape,release,smooth} from '../src/world/primitives'
import {kerbEnds} from '../scripts/geo/road_surface/kerb-ends'
import {edgeFade} from '../scripts/geo/road_surface/edge-fade'
import {WheelContact} from '../src/world/road-contact'
import {StreetUnion,streetHull,type StreetVertex} from '../src/world/street-union'
import type {GeoTile} from '../src/world/street-projection'

const tile=():GeoTile=>({c:[0,0,10,0,0,10,10,10],e:[0,0,0,0],t:[],b:[],r:[],ways:[[0,0,2]]})
const road=():Road=>({
  name:'测试路',ref:'',lanes:2,rank:2,one:false,width:7.2,bridge:false,speed:30,dirt:false,
  points:[0,100,0,0,0,500,130,0,500,0,1000,160,0,1000,0],
})
const plan=():StreetPlan=>({
  version:2,roads:1,delta:[0,40,120],flags:[0,0,0],omit:[],outer:[],portals:[],
  banks:[],trim:[],posts:[],cuts:{},tiles:{},
})

describe('驾驶场景沿线铺装',()=>{
  test('远端匝道在接坡处按桥面封底，不将边墙延伸至桥下车道',()=>{
    const data=tile(),m=new Materials()
    data.ways=[]
    data.junctions={
      points:[0,8000,0,0,0,0,64,2560,8200,0,0,0,0,64+(55<<9),0,8000,1024,0,0,0,64],
      faces:[0,2,1],soffit:[0],sides:[0,1,710,730,1,1,2,170,190,0],normals:[],
    }
    const mesh=distantGeometry(data,[],new Batch(m),new Batch(m))
    const ids=mesh.index!.array,pos=mesh.getAttribute('position'),finish=mesh.getAttribute('finish')
    expect(mesh.userData.surfaceIndices).toBe(3)
    expect(ids.length).toBe(18)
    for(let i=0;i<3;i++){
      const top=ids[i],bottom=ids[i+3]
      expect(pos.getX(top)).toBe(pos.getX(bottom))
      expect(pos.getZ(top)).toBe(pos.getZ(bottom))
      expect(pos.getY(top)-pos.getY(bottom)).toBeCloseTo(.9,5)
      expect(finish.getY(top)).toBe(finish.getY(bottom))
    }
    expect(ids[8]).toBe(ids[3])
    expect(ids[11]).toBe(ids[5])
    expect(pos.getY(ids[14])).toBeCloseTo(6.5)
    expect(pos.getY(ids[17])).toBeCloseTo(6.1)
    for(let j=3;j<ids.length;j++)expect(finish.getX(ids[j])).toBeGreaterThan(.8)
    mesh.dispose()
    m.dispose()
  })

  test('斜坡接直桥时边墙顶点不带沥青，桥脚与地面段不共用埋深',()=>{
    const data=tile(),m=new Materials(),row=road()
    row.street={flags:new Uint8Array([0,ON_BRIDGE])}
    row.banks={1:[201,250,0]}
    const mesh=distantGeometry(data,[row],new Batch(m),new Batch(m))
    const ids=mesh.index!.array,pos=mesh.getAttribute('position'),finish=mesh.getAttribute('finish')
    expect(mesh.userData.surfaceIndices).toBe(12)
    const levels=new Set<string>()
    for(let i=0;i<ids.length;i++){
      const id=ids[i]
      if(i<12)expect(finish.getX(id)).toBeLessThan(.4)
      else{
        expect(finish.getX(id)).toBeGreaterThan(.8)
        if(pos.getX(id)===5)levels.add(pos.getY(id).toFixed(2))
      }
    }
    for(const level of ['1.30','-0.71','-1.20','0.40'])expect(levels.has(level)).toBe(true)
    mesh.dispose()
    m.dispose()
  })

  test('长坐标斜路缘收口保留原始车行边，单精度上传后不越界',()=>{
    const a={x:-24729.03125,y:290.312,z:-35376.91796875,half:0,rightX:.83,rightZ:.557,distance:0,junction:0}
    const b={...a,x:-24726.15625,y:290.178,z:-35381.203125,distance:5.16}
    for(const caps of [1,2,3])for(const top of [0,.115]){
      const base=new Pavement(true,true)
      base.loweredKerb(a,b,0,[.28,.147],top,-1.92,.37,-2.14,0,caps)
      const p=Float32Array.from(base.kerb)
      const edge=Array.from({length:p.length/3},(_,k)=>{
        const x=p[3*k],z=p[3*k+2]
        const cross=(b.x-a.x)*(z-a.z)-(b.z-a.z)*(x-a.x)
        expect(cross).toBeGreaterThanOrEqual(0)
        return cross
      })
      expect(edge[0]).toBe(0)
      expect(edge[1]).toBe(0)
      expect(base.walls.slice(0,2)).toEqual([0,1])
      expect(Math.max(...base.walls)).toBeLessThan(p.length/3)
      expect(base.shade.length).toBe(p.length)
    }
  })

  test('只在同层齐边墙前结束路缘，保留分层的另一侧',()=>{
    const main=road()
    main.street={flags:new Uint8Array([0,NO_LEFT])}
    const upper=road()
    upper.points=upper.points.map((value,i)=>i%5===1?value+700:value)
    upper.street={flags:new Uint8Array([NO_RIGHT,0])}
    const result=kerbEnds([main,upper],{})
    expect(result.streets).toBe(2)
    expect(result.runs).toContainEqual([0,0,2])
    expect(result.runs).toContainEqual([1,1,4])
  })

  test('步道过弯道护栏时保持原路面，开口下沿的挡墙接回两端',()=>{
    const points=[0,4000,0,0,0,0,64,2560,5000,0,0,0,0,64,0,4000,1024,0,0,0,64]
    for(const low of [false,true]){
      const m=new Materials(),base=new Pavement()
      addJunctions(base,{points,faces:[0,2,1],sides:[0,1,160,240,4],soffit:[],normals:[],
        walkCuts:[[0,3000,6000]]},low,new Batch(m))
      expect(base.indices).toEqual([0,2,1])
      expect(base.xyz).toEqual([0,4,0,10,5,0,0,4,4])
      const wall=Array.from({length:base.kerb.length/3},(_,i)=>base.kerb.slice(i*3,i*3+3))
      for(const x of [3,6]){
        const bottom=4+.1*x-(1.6+.08*x)
        expect(wall.some(([u,y,z])=>u===x && Math.abs(y-bottom)<1e-6 && z===0)).toBe(true)
      }
      for(let i=0;i<base.walls.length;i+=3){
        const tri=base.walls.slice(i,i+3).map(n=>wall[n])
        const xs=tri.map(([x])=>x)
        if(Math.max(...xs)<=3 || Math.min(...xs)>=6)continue
        expect(tri.every(([x,y,z])=>z===0 && y<=4+.1*x)).toBe(true)
      }
      expect(wall.some(([x,y])=>x===0 && y>4.65)).toBe(true)
      expect(wall.some(([x,y])=>x===10 && y>5.65)).toBe(true)
      m.dispose()
    }
  })

  test('整段码头铺装随承台一起装卸，接岸前仍由原街区持有',()=>{
    const left=tile(),right=tile(),r=road(),layer=plan()
    right.ways=[]
    right.berths=[{kind:'pier',level:0,points:[],way:100}]
    layer.quays=[{row:0,way:200,pier:100,first:1,tile:'right'}]
    applyStreetPlan([r],{left,right},layer)
    expect(left.ways).toEqual([[0,0,1]])
    expect(right.ways).toEqual([[0,1,2]])
    expect(r.street!.quayStart).toBe(1)
    expect(()=>applyStreetPlan([road()],{left:tile(),right:tile()},layer)).toThrow('码头服务路与承台不匹配')
  })

  test('只有真实的左侧开口截断分隔带黄线，外侧支路保留黄线',()=>{
    for(const rule of [NO_RIGHT,NO_LEFT]){
      const r=road(),layer=plan(),sector=tile()
      r.rank=3
      r.one=true
      r.points[9]=1
      layer.flags[0]=rule
      applyStreetPlan([r],{test:sector},layer)
      const materials=new Materials(),group=new Group()
      materials.textures.set('asphalt',materials.flat)
      buildStreets(group,materials,sector,[r],false,false)
      const {geometry}=group.getObjectByName('沿线实景路网') as Mesh
      const edge=geometry.getAttribute('edgeInfo')
      expect(edge.getY(2)).toBe(rule===NO_RIGHT?1:0)
      expect(edge.getY(3)).toBe(0)
      expect(geometry.getAttribute('stripes').getW(2)).toBe(1)
      for(const entry of group.children)if(entry instanceof Mesh)entry.geometry.dispose()
      materials.dispose()
    }
  })

  test('主路路缘逐渐收窄，交界处外沿从量化的沥青边界起算',()=>{
    const surface=new Pavement()
    const start={x:1,y:4,z:0,rightX:0,rightZ:1,half:3.6,distance:0,junction:0,snap:true}
    const end={...start,x:5,y:4.15,distance:4}
    surface.strip(start,end,3.6,[.28,JUNCTION_KERB],.115,-1.92,.435)
    const snapped=(value:number)=>Math.round(value*STREET_GRID)/STREET_GRID
    expect(surface.kerb[8]).toBeCloseTo(snapped(3.88),7)
    expect(surface.kerb[11]).toBeCloseTo(snapped(3.6)+JUNCTION_KERB,7)
    expect(surface.kerb[17]).toBe(surface.kerb[11])
    expect(surface.kerb[16]).toBeCloseTo(4.15-1.92,7)
  })

  test('洞口明暗和路口收线各自变化，短引桥标线可以跨接缝',()=>{
    const r=road(),layer=plan(),sector=tile()
    layer.entrances=[[0,1]]
    applyStreetPlan([r],{test:sector},layer)
    const materials=new Materials(),group=new Group()
    materials.textures.set('asphalt',materials.flat)
    buildStreets(group,materials,sector,[r],false,false)
    const {geometry}=group.getObjectByName('沿线实景路网') as Mesh
    const shade=geometry.getAttribute('edgeInfo')
    const lines=geometry.getAttribute('stripes')
    expect(shade.normalized).toBe(true)
    for(let i=0;i<6;i++){
      expect(shade.getX(i)).toBeCloseTo(1-(10-Math.floor(i/2)*5)/16,2)
      expect(lines.getW(i)).toBe(0)
    }
    for(const entry of group.children)if(entry instanceof Mesh)entry.geometry.dispose()
    materials.dispose()
  })

  test('车流与专用接坡跟随同一份毫米修正，线路缓存不能重复调高',()=>{
    const r=road(),layer=plan(),sector=tile()
    r.transitions={1:{half:3.6,rightX:0,rightZ:1,y:1.3}}
    layer.trim=[0,0,200,0,0,1,400,0]
    layer.portals=[[0,1,845,431,2+4*178,13310,1841,0]]
    layer.frames=[0,1,5020,-4590,10,5020,4590,110,961]
    applyStreetPlan([r],{test:sector},layer)
    expect(roadPose(r,5,0).y).toBeCloseTo(1.34,6)
    expect(r.transitions[1].y).toBeCloseTo(1.34,6)
    expect(roadPose(r,2.5,0).z).toBeCloseTo(.15,6)
    expect(r.street!.mouths![0].trim).toBeCloseTo(.178,6)
    expect(r.street!.mouths![0].inside?.y).toBeCloseTo(1.841,6)
    expect(r.street!.frames!.get(1)![4]).toBeCloseTo(4.59,6)
    expect(()=>applyStreetPlan([r],{test:sector},layer)).toThrow('已加载')
    expect(r.points[11]).toBe(172)
  })

  test('同一幅道路的完全重合往返折线只取一次，各瓦片同步截到最后的有效里程',()=>{
    const r=road(),layer=plan(),a=tile(),b=tile()
    r.points.push(1000,160,0,1000,0,500,130,0,1500,0,0,100,0,2000,0)
    layer.truncated=[[0,2]]
    a.ways=[[0,0,3]]
    b.ways=[[0,3,5]]
    applyStreetPlan([r],{a,b},layer)
    expect(r.points.length).toBe(15)
    expect(r.lanes).toBe(2)
    expect(a.ways).toEqual([[0,0,2]])
    expect(b.ways).toEqual([])
    expect(roadPose(r,9,0).dx).toBeGreaterThan(.99)
    const copy=road()
    expect(()=>applyStreetPlan([copy],{a,b},layer)).toThrow()
    expect(copy.street).toBeUndefined()
    expect(copy.points).toEqual(road().points)
  })

  test('路口完全替换旧路面时不残留封口墙、横条和灯柱',()=>{
    const r=road(),layer=plan(),block=tile()
    layer.flags=[REPLACED,REPLACED,0]
    layer.tiles.a={
      points:[0,1000,0,0,0,360,149,10*STREET_GRID,1720,0,0,1000,360,149,0,1000,2*STREET_GRID,200,0,360,149],
      faces:[0,2,1],sides:[],normals:[],soffit:[],
    }
    applyStreetPlan([r],{a:block},layer)
    const materials=new Materials(),group=new Group()
    materials.textures.set('asphalt',materials.flat)
    buildStreets(group,materials,block,[r],false,false)
    expect(group.children.length).toBe(1)
    const pavement=group.children[0] as Mesh
    expect(pavement.name).toBe('沿线实景路网')
    expect(pavement.geometry.index!.count).toBe(3)
    const floor=new WheelContact()
    floor.add('here',group)
    expect(floor.height(5,.25,1.4)).toBeCloseTo(1.36,5)
    pavement.geometry.dispose()
    materials.dispose()
  })

  test('保留尽端桥面及路缘，自动排车不能从未接通的桥头发车',()=>{
    const ramp=road(),layer=plan(),sector=tile()
    layer.closedSpurs=[0]
    layer.departures=[[0,[[308],[601]]]]
    expect(()=>applyStreetPlan([ramp],{a:sector},layer)).toThrow('未接通的桥面')
    expect(ramp.street).toBeUndefined()
    expect(ramp.points).toEqual(road().points)
    ramp.bridge=true
    applyStreetPlan([ramp],{a:sector},layer)
    expect(ramp.street?.closedSpur).toBe(true)
    expect(ramp.departures).toEqual([[],[]])
    expect(ramp.retired).toBeFalsy()
    expect(sector.ways).toEqual([[0,0,2]])
  })

  test('两段支路间已有的短步道只换材质，不添加共面顶点',()=>{
    const r=road(),layer=plan(),block=tile()
    layer.flags=[REPLACED,REPLACED,0]
    layer.tiles.a={
      points:[0,1000,0,0,0,360,149,10*STREET_GRID,1720,0,0,1000,360,149,0,1000,2*STREET_GRID,200,0,360,149],
      faces:[0,2,1],sides:[],normals:[],soffit:[],walkNodes:[0,1,2],
    }
    applyStreetPlan([r],{a:block},layer)
    const m=new Materials(),group=new Group()
    m.textures.set('asphalt',m.flat)
    buildStreets(group,m,block,[r],false,false)
    const {geometry}=group.getObjectByName('沿线实景路网') as Mesh
    expect(geometry.index!.count).toBe(3)
    expect(geometry.getAttribute('position').count).toBe(3)
    const stripes=geometry.getAttribute('stripes')
    for(let i=0;i<3;i++){
      expect(stripes.getZ(i)).toBe(1)
      expect(stripes.getW(i)).toBe(-1)
    }
    geometry.dispose()
    m.dispose()
  })

  test('地图边缘渐隐不使同瓦片近景路口变透明，分组后全部车道仍可按高程拾取',()=>{
    const base=new Pavement(),group=new Group(),m=new Materials()
    const fog=new MeshBasicMaterial({transparent:true})
    m.textures.set('asphalt',m.flat)
    m.textures.set('outer-asphalt',fog)
    for(const x of [0,5,10]){
      base.append({x,y:1+x*.04,z:0,junction:0,rightX:0,rightZ:1,distance:x,half:2,coverage:x===0?0:1},2,1,x===0)
    }
    base.add(group,m,false)
    const mesh=group.children[0] as Mesh
    expect(mesh.geometry.groups.map(g=>g.count)).toEqual([6,6])
    expect(Array.isArray(mesh.material)).toBe(true)
    const contact=new WheelContact()
    contact.add('a',group)
    for(const x of [2.5,5,7.5])expect(contact.height(x,0,1)).toBeCloseTo(1+.04*x,5)
    mesh.geometry.dispose()
    m.dispose()
  })

  test('短支路在主路和地图边界之间连续渐隐，上下层不互相借用可见度',()=>{
    const vertex=(x:number,y:number,z:number,level:number)=>[
      x*STREET_GRID,y*1000,z*STREET_GRID,0,0,300,65+((255-level)<<9),
    ]
    const a=tile(),b=tile()
    a.junctions={
      points:[...vertex(0,8,0,255),...vertex(4,8,0,10),...vertex(8,8,0,0),...vertex(4,8,1,10)],
      faces:[0,1,3,1,2,3],sides:[],normals:[],soffit:[],
    }
    b.junctions={
      points:[...vertex(4,2,0,0),...vertex(4,2,1,0),...vertex(8,2,0,0)],
      faces:[0,2,1],sides:[],normals:[],soffit:[],
    }
    const {junctions}=edgeFade([],{a,b})
    const altered=new Map(junctions.a)
    expect(altered.get(1)).toBe(128)
    expect(altered.has(0)).toBe(false)
    expect(altered.has(2)).toBe(false)
    expect(junctions.b).toBeUndefined()
    expect(edgeFade([],{b,a}).junctions).toEqual(junctions)
  })

  test('出图支路与直通车道共享边界时，保留主路及两幅地块的同一断面',()=>{
    const r=road(),a=tile(),b=tile()
    const layer=plan()
    const cross=3.6
    const left=Math.round(-cross*STREET_GRID),right=Math.round(cross*STREET_GRID)
    layer.tiles.b={
      points:[0,1000,left,0,0,360,65+(255<<9),0,1000,right,0,0,360,65+(53<<9),
        -32*STREET_GRID,1000,0,0,0,360,65+(255<<9)],
      faces:[0,2,1],sides:[],normals:[],soffit:[],
    }
    applyStreetPlan([r],{a,b},layer)
    expect(edgeFade([r],{a,b})).toEqual({sections:[],junctions:{b:[[0,255],[1,255]]}})
  })

  test('出图桥梁的边墙、梁底和独立柱脚跟随铺装渐隐，内侧桥跨维持实色',()=>{
    const r=road(),block=tile(),layer=plan()
    r.bridge=true
    r.points=[0,800,0,0,0,4150,800,0,4150,0,8300,800,0,8300,0,9200,800,0,9200,0]
    block.ways=[[0,0,3]]
    layer.delta=[0,0,0,0]
    layer.flags=[0,0,0,0]
    layer.outer=[[0,-1]]
    layer.posts=[0,1,41500,0,0,7300,0,3,92000,0,0,7300]
    applyStreetPlan([r],{a:block},layer)
    for(const stone of [false,true])for(const low of [false,true]){
      const m=new Materials(),group=new Group()
      m.textures.set('asphalt',m.flat)
      m.textures.set('outer-asphalt',new MeshBasicMaterial({transparent:true}))
      buildStreets(group,m,block,[r],low,false,stone)
      const wall=group.children.find(node=>node instanceof Mesh && !(node instanceof InstancedMesh) &&
        node.name!=='沿线实景路网') as Mesh
      const {geometry,material}=wall
      if(!Array.isArray(material))throw new Error('桥梁收边没有按可见度分组')
      expect(material.map(m=>m.transparent)).toEqual([false,true])
      expect(geometry.groups.map(g=>g.materialIndex)).toEqual([0,1])
      const pos=geometry.getAttribute('position'),color=geometry.getAttribute('color')
      expect(color.itemSize).toBe(4)
      for(let i=0;i<pos.count;i++)expect(color.getW(i)).toBeCloseTo(smooth(pos.getX(i)/83),5)
      const pillars=group.children.filter((node):node is InstancedMesh=>node instanceof InstancedMesh &&
        originalShape(node.geometry)===m.cylinder)
      expect(pillars).toHaveLength(2)
      const faded=pillars.find(p=>p.geometry!==m.cylinder)!
      const opacity=faded.geometry.getAttribute('color')
      expect(opacity.getW(0)).toBeCloseTo(.5,2)
      expect(faded.geometry.getAttribute('position').count).toBe(m.cylinder.getAttribute('position').count)
      expect(m.cylinder.hasAttribute('color')).toBe(false)
      let disposed=0
      faded.geometry.addEventListener('dispose',()=>disposed++)
      release(group)
      expect(disposed).toBe(1)
      geometry.dispose()
      m.dispose()
    }
  })

  test('斜交路口的收边和封底继承本路口权重，不能串到同块的另一座桥',()=>{
    const base=new Pavement(true,true),m=new Materials(),group=new Group()
    const patch={
      points:[0,8000,0,0,0,0,64,2560,8200,0,0,0,0,64+(55<<9),0,8000,1024,0,0,0,64],
      faces:[0,2,1],soffit:[0],sides:[0,1,710,730,1,1,2,170,190,2],normals:[],
    }
    const trim=new Batch(m)
    addJunctions(base,patch,false,trim)
    expect(trim.opacity).toBe(1)
    const split=base.kerb.length/3
    patch.points[13]=64
    addJunctions(base,patch,false,trim)
    expect(base.edgeCoverage![2]).toBeCloseTo(1-55/255,6)
    expect(base.edgeCoverage!.slice(split)).toEqual([])
    trim.finish(group,false,false)
    release(group)
    m.dispose()
  })

  test('路堑只更换指定地形面，保留顶面绕序和相邻瓦片的独立坐标',()=>{
    const block=tile()
    const original=streetTerrain(block)
    block.roadbed={skip:[0],corners:[0,-100,0,0,-200,10000,10000,-300,0],faces:[0,1,2],walls:[]}
    const result=streetTerrain(block)
    expect(result.indices.slice(0,-3)).toEqual(original.indices.slice(3))
    expect(result.indices.slice(-3)).toEqual([4,5,6])
    expect(result.positions[13]).toBeCloseTo(-.1,5)
    expect(result.uv.length*3).toBe(result.positions.length*2)
    block.roadbed.skip=[99]
    expect(()=>streetTerrain(block)).toThrow()
  })

  test('同位置的上跨和下穿分层取高，换向后四轮仍按对应的纵横坡接地',()=>{
    const contact=new WheelContact()
    function patch(name:string,y:number){
      const shape=new BufferGeometry()
      const vertices=[[-8,-5],[8,-5],[-8,5],[8,5]].flatMap(([x,z])=>[x,y+.08*x-.05*z,z])
      shape.setAttribute('position',new Float32BufferAttribute(vertices,3))
      shape.setIndex([0,2,1,2,3,1])
      const mesh=new Mesh(shape)
      mesh.name='沿线实景路网'
      const block=new Group()
      block.add(mesh)
      contact.add(name,block)
      return mesh
    }
    const a=patch('under',1),b=patch('over',8)
    expect(contact.height(2,-1,1)).toBeCloseTo(1.21,6)
    expect(contact.height(2,-1,8)).toBeCloseTo(8.21,6)
    expect(contact.height(2,-1,4.7)).toBeUndefined()
    for(const direction of [1,-1]){
      const chassis=contact.support({x:0,y:8,z:0,pitch:-Math.atan(.08),dx:1,dz:0},direction,'car',1.82,4.69)
      expect(chassis.height).toBeCloseTo(8,5)
      expect(chassis.pitch).toBeCloseTo(-direction*Math.atan(.08),5)
      expect(chassis.roll).toBeCloseTo(direction*Math.atan(.05),5)
    }
    contact.remove('over')
    expect(contact.height(0,0,8)).toBeUndefined()
    expect(contact.height(0,0,1)).toBeCloseTo(1)
    contact.remove('under')
    expect(contact.height(0,0,1)).toBeUndefined()
    for(const mesh of [a,b])mesh.geometry.dispose()
  })
})

describe('站外街道共面裁剪',()=>{
  const ring=(pairs:number[][]):StreetVertex[]=>pairs.map(([x,z])=>({x,z,along:x,across:z,junction:0}))
  const area=(outline:StreetVertex[])=>Math.abs(outline.reduce((sum,p,i)=>{
    const q=outline[(i+1)%outline.length]
    return sum+p.x*q.z-p.z*q.x
  },0))*.5
  test('十字交叉的重叠区只铺一次，拐角重排后保持凸包',()=>{
    const streets=new StreetUnion()
    streets.add(ring([[-8,-2],[8,2],[-8,2],[8,-2]]),{half:2,lanes:2,rank:3})
    streets.add(ring([[-1,-6],[1,-6],[1,6],[-1,6]]),{half:1,lanes:1,rank:1})
    streets.add(ring([[-1,-1],[1,-1],[1,1],[-1,1]]),{half:1,lanes:1,rank:0},true)
    let total=0
    streets.draw(patch=>total+=area(patch))
    expect(total).toBeCloseTo(64+24-8,5)
    expect(streets.contained).toBe(1)
    expect(area(streetHull(ring([[1,1],[5,4],[1,4],[5,1],[2,2]])))).toBeCloseTo(12)
  })
})
