/** 在测试浏览器中核对驾驶时已绘制的地块，以及站外鸟瞰中装入场景的整片地块。 */
import {strict as assert} from 'node:assert'
import type {InstancedMesh,Mesh,Scene} from 'three'
import {exteriorPlots} from '../../../src/world/building-plots'
import {streetTerrain} from '../../../src/world/road-plan'
import {housingFloor} from '../../../src/world/roof-courts'
import type {GeoTile} from '../../../src/world/street-projection'
import type {UnderWater} from '../../../src/world/river-city'

interface GroundGrid {
  points:number
  faces:number
  heights:string
}
interface Inspection {
  frames:number
  mouths:number
  slopes:number
  decks:number
  roadFaces:number
  roadLevels:string[]
  tramFaces:number
  entrances:number
  guides:number
  banks:number
  galleryFaces:number
  liningFaces:number
  galleryPlants:number
  grounds:Record<string,Record<string,number>>
  submissions:Record<string,GroundGrid>
  pavement:Record<string,string[]>
  roadFrames:string[][]
  footingLevels:Record<string,number[]>
  station?:{supports:number;columns:number[][];rails:string[]}
  berths?:number[]
  courtHeights?:number[]
  errors:number[]
}
export interface Observer extends Window {
  slopes?:Inspection
  __THREE_DEVTOOLS__:EventTarget
}

/** 由 Playwright 在独立标签页初始化。浏览器内部不引用测试进程的模块。 */
export function watchGround(options:{aerial:boolean;save?:[string,string];roads?:boolean}){
  const host=window as unknown as Observer
  const inspect=new EventTarget()
  host.__THREE_DEVTOOLS__=inspect
  if(options.save)localStorage.setItem(...options.save)
  const fresh=():Inspection=>({frames:0,mouths:0,slopes:0,decks:0,roadFaces:0,roadLevels:[],tramFaces:0,entrances:0,guides:0,banks:0,
    galleryFaces:0,liningFaces:0,galleryPlants:0,grounds:{},submissions:{},pavement:{},roadFrames:[],footingLevels:{},errors:[]})
  const drive=fresh()
  if(!options.aerial)host.slopes=drive
  const recorded=new WeakSet<Mesh>()

  function measure(mesh:Mesh,result:Inspection){
    if(mesh.name==='沿线实景路网'){
      if(recorded.has(mesh))return
      recorded.add(mesh)
      const terrain=mesh.parent?.children.find(item=>item.name.startsWith('地形 '))
      if(!terrain)return
      const key=terrain.name.slice(3)
      const geometry=mesh.geometry
      const signatures=result.pavement[key]??=[]
      const points=geometry.getAttribute('position').array
      const faces=geometry.index!.array
      // 只回传长度与逐字节校验值，覆盖每个顶点及每条索引。
      let sum=2166136261
      for(const field of [points,faces]){
        const view=new Uint8Array(field.buffer,field.byteOffset,field.byteLength)
        for(let i=0;i<view.length;i++)sum=Math.imul(sum^view[i],16777619)
      }
      signatures.push([points.length/3,faces.length/3,sum>>>0].join('/'))
      return
    }
    const foundation=mesh.name==='坡地建筑基础'
    const terrain=foundation?mesh.parent?.children.find(item=>item.name.startsWith('地形 ')):mesh
    if(!terrain)throw Error('地基没有所属地块')
    const key=terrain.name.slice(3)
    const attribute=mesh.geometry.getAttribute('position')
    if(foundation){
      if(result.footingLevels[key])return
      // 每面墙按下、上、上、下四个顶点排列，回传每面墙的两端标高，单位为厘米。
      if(attribute.count%4 || mesh.geometry.index?.count!==attribute.count*1.5)throw Error('地基墙面不完整')
      const levels:number[]=[]
      for(let i=0;i<attribute.count;i+=4){
        const bottom=attribute.getY(i),top=attribute.getY(i+1)
        if(!(top>bottom) || top!==attribute.getY(i+2) || bottom!==attribute.getY(i+3)){
          throw Error(key+' 墙脚四角标高不符')
        }
        levels.push(Math.round(bottom*100),Math.round(top*100))
      }
      result.footingLevels[key]=levels
      return
    }
    if(result.submissions[key])return
    // 直接比较 Float32 字节。所有顶点都参与，避免 JSON 传输大量逐点浮点数。
    const heights=new Float32Array(attribute.count)
    for(let i=0;i<attribute.count;i++)heights[i]=attribute.getY(i)
    const bytes=new Uint8Array(heights.buffer)
    let binary=''
    for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384))
    result.submissions[key]={points:attribute.count,faces:mesh.geometry.index!.count/3,heights:btoa(binary)}
  }

  inspect.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const render=scene.onAfterRender
    const seen=new WeakSet<Mesh>()
    let checked=false
    scene.onAfterRender=function(renderer,scene,camera,...args){
      render.call(this,renderer,scene,camera,...args)
      if(checked || renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      const result=options.aerial?fresh():drive
      if(options.aerial){
        const hall=scene.children.find(child=>child.visible && child.userData.stationLine)
        if(!hall?.children.length)return
        document.documentElement.dataset.checkedRail=hall.userData.stationLine
        host.slopes=result
        checked=true
      }
      result.frames++
      if(result.frames>30 && Object.keys(result.submissions).length)return
      // 驾驶画面朝向隧道时，已经装入的横街可能都在镜头后面。分开记录入场和实际绘制。
      const roads=options.roads && scene.children.some(o=>o.userData.line)?[] as string[]:undefined
      // 每个停车区独立生成泊位纹理。同一地块可能有多个同名网格，只在本帧内累加。
      const currentGrounds:Inspection['grounds']={}
      scene.traverseVisible(object=>{
        if(object.name.startsWith('路端用地 ')){
          const ground=object.parent?.children.find(item=>item.name.startsWith('地形 '))
          const geometry=(object as Mesh).geometry
          if(!ground || !geometry.index)throw Error('路端场地缺少地形或索引')
          const record=currentGrounds[ground.name.slice(3)]??={}
          const kind=object.name.slice(5)
          record[kind]=(record[kind]??0)+geometry.index.count/3
        }
        if(roads && object.name==='沿线实景路网'){
          const ground=object.parent?.children.find(child=>child.name.startsWith('地形 '))
          if(ground && (object as Mesh).geometry.index?.count)roads.push(ground.name.slice(3))
        }
        if(options.aerial && object.name==='沿线实景路网'){
          const geometry=(object as Mesh).geometry
          const index=geometry.index
          if(index)result.roadFaces+=index.count/3
          const level=object.userData.stationLevel
          if(index && level!==undefined){
            const sums=[]
            const fields=[geometry.getAttribute('position').array,new Uint32Array(index.array),
              geometry.getAttribute('uv').array,geometry.getAttribute('stripes').array,geometry.getAttribute('coverage').array]
            for(const field of fields){
              let sum=2166136261
              const bytes=new Uint8Array(field.buffer,field.byteOffset,field.byteLength)
              for(let i=0;i<bytes.length;i++)sum=Math.imul(sum^bytes[i],16777619)
              sums.push(sum>>>0)
            }
            if(result.roadLevels[level])throw Error('重复的站区路面 '+level)
            result.roadLevels[level]=sums.join('/')
          }
        }
        if(options.aerial && object.name==='电车桥面与站台'){
          const index=(object as Mesh).geometry.index
          if(index)result.tramFaces+=index.count/3
        }
        if(options.aerial && object.name==='站区公路洞门'){
          result.guides+=object.userData.guides
          for(const node of object.children){
            const mesh=node as InstancedMesh
            // 每个洞口的内端远景或贯通隧道的门楣灯带各用一个独立面片。
            if(mesh.isInstancedMesh && mesh.geometry.type==='PlaneGeometry')result.entrances+=mesh.count
            if(node.name==='站区公路边坡' && mesh.geometry.index?.count){
              result.banks++
              if(mesh.geometry.name==='公路通道覆土'){
                result.galleryFaces+=mesh.geometry.index.count/3
                mesh.traverseVisible(child=>{
                  if(child.name.startsWith('地表植被 '))result.galleryPlants+=(child as Mesh).geometry.getAttribute('tree').count
                })
              }
            }else if(mesh.isMesh && !mesh.isInstancedMesh && node.name!=='沿线实景路网'){
              result.liningFaces+=(mesh.geometry.index?.count??0)/3
            }
          }
        }
        if(options.aerial && object.children.length){
          if(object.name==='站区隧道口'){
            result.mouths+=object.userData.mouths
            result.slopes+=object.userData.slopes.filter((length:number)=>length>0).length
          }
          if(object.name==='站区上跨道路'){
            const road=object.getObjectByName('沿线实景路网') as Mesh|undefined
            if(road?.geometry.index?.count)result.decks+=object.userData.segments
          }
        }
        if(!options.aerial && object.name==='牛角沱下层站房' && !result.station){
          const rails:string[]=[]
          const columns:number[][]=[]
          for(const node of object.children){
            const part=node as InstancedMesh
            if(!part.isMesh)continue
            if(part.name.startsWith('牛角沱站内单轨') && part.geometry.index?.count)rails.push(part.name)
            if(!part.isInstancedMesh)continue
            // 读取实例矩阵的实际柱径、中心和底标高。支座横梁及金属装饰不计作柱脚。
            const data=part.instanceMatrix.array
            for(let i=0;i<part.count*16;i+=16){
              const width=Math.hypot(data[i],data[i+2]),depth=Math.hypot(data[i+8],data[i+10])
              if(Math.abs(width-1.96)>.001 || Math.abs(depth-1.83)>.001 || data[i+5]<1)continue
              columns.push([data[i+12],data[i+13]-data[i+5]/2,data[i+14]])
            }
          }
          result.station={supports:object.userData.supports,columns,rails}
        }
        if(!options.aerial && object.name==='沿江码头' && object.children.some(n=>(n as Mesh).geometry?.index?.count)){
          result.berths=[...new Set([...(result.berths??[]),...object.userData.ways])]
        }
        const mesh=object as Mesh
        if(!mesh.isMesh || seen.has(mesh))return
        if(mesh.name==='沁园住宅和庭院顶板'){
          const positions=mesh.geometry.getAttribute('position')
          result.courtHeights=Array.from({length:positions.count},(_,i)=>positions.getY(i))
          seen.add(mesh)
          return
        }
        if(mesh.name!=='坡地建筑基础' && !mesh.name.startsWith('地形 ') &&
            !(options.roads && mesh.name==='沿线实景路网'))return
        seen.add(mesh)
        if(options.aerial){
          measure(mesh,result)
          return
        }
        const draw=mesh.onAfterRender
        mesh.onAfterRender=function(renderer,scene,camera,...args){
          draw.call(this,renderer,scene,camera,...args)
          if(!renderer.getRenderTarget())measure(mesh,result)
        }
      })
      Object.assign(result.grounds,currentGrounds)
      if(roads)result.roadFrames.push(roads)
      const error=renderer.getContext().getError()
      if(error)result.errors.push(error)
    }
  })
}

export function expectedFootings(tile:GeoTile,water?:UnderWater){
  const visible=new Set<number>()
  const levels:number[]=[]
  const wet:UnderWater|undefined=tile.shore && water?(x,_y,z)=>water(x,-Infinity,z):water
  for(const plot of exteriorPlots(tile,wet)){
    if(plot.station)continue // 架空站房的柱脚独立复核，不能把整圈外墙延伸至地面。
    visible.add(plot.index)
    for(let i=0;i<plot.coords.length;i+=2){
      levels.push(Math.round(plot.bottom*100),Math.round(plot.base*100))
    }
  }
  for(const [index,,,,,,bottom,top] of tile.aprons??[]){
    if(visible.has(index))levels.push(bottom,top,bottom,top,bottom,top)
  }
  return levels
}

export function groundCheck(tiles:Record<string,GeoTile>,water?:UnderWater){
  const grids=new Map<string,GroundGrid>()
  const footings=new Map<string,number[]>()
  const expectedGrounds=new Map<string,Record<string,number>>()
  for(const [key,tile] of Object.entries(tiles)){
    const marks:Record<string,number>={}
    for(const field of tile.streetSites?.grounds??[]){
      for(const patch of [field,...field.walks??[]]){
        const type=patch===field?field.kind:'walk'
        marks[type]=(marks[type]??0)+patch.faces.length/3
        if(patch.rim)marks.rim=(marks.rim??0)+patch.rim.length/2
      }
    }
    expectedGrounds.set(key,marks)
    footings.set(key,expectedFootings(tile,water))
    const {positions,indices}=streetTerrain(tile)
    const heights=new Float32Array(positions.length/3)
    for(let i=0;i<heights.length;i++)heights[i]=positions[3*i+1]
    grids.set(key,{points:heights.length,faces:indices.length/3,heights:Buffer.from(heights.buffer).toString('base64')})
  }
  return (state:Inspection|undefined,label:string,whole=false)=>{
    assert(state,label+' 没有取到三维地面')
    assert.deepEqual(state.errors,[])
    const drawn=Object.keys(state.submissions)
    if(whole){
      assert.deepEqual([...drawn].sort(),[...grids.keys()].sort(),label+' 地块不全')
      const required=[...footings].filter(([,levels])=>levels.length).map(([k])=>k)
      assert.deepEqual(Object.keys(state.footingLevels).sort(),required.sort(),label+' 建筑地基不全')
    }
    let vertices=0,walls=0,groundFaces=0
    for(const key of drawn){
      const seen:GroundGrid=state.submissions[key]
      const expected=grids.get(key)
      assert(expected,label+' 多出地形 '+key)
      assert.equal(seen.points,expected.points,label+' '+key+' 顶点数不符')
      assert.equal(seen.faces,expected.faces,label+' '+key+' 面数不符')
      assert(seen.heights===expected.heights,label+' '+key+' 地形顶点标高不符')
      assert.deepEqual(state.grounds[key]??{},expectedGrounds.get(key),label+' '+key+' 路端场地、步道或侧墙缺面')
      for(const count of Object.values(state.grounds[key]??{}))groundFaces+=count
      vertices+=seen.points
    }
    for(const [key,levels] of Object.entries(state.footingLevels)){
      const planned=footings.get(key)
      assert(planned)
      assert.equal(levels.length,planned.length,label+' '+key+' 地基墙面数量不符')
      const mismatch=levels.findIndex((value,i)=>value!==planned[i])
      assert.equal(mismatch,-1,label+' '+key+' 墙脚或首层标高不符')
      walls+=levels.length/2
    }
    if(state.station){
      const hall=Object.values(tiles).find(t=>t.crossingStation)?.crossingStation
      assert(hall,label+' 多出架空站房')
      const [x,z,yaw]=hall.axis
      const {columns,supports,rails}=state.station
      assert.equal(supports,12,label+' 站房应有 12 根柱')
      assert.equal(columns.length,supports,label+' 实例柱数量不符')
      assert.deepEqual(rails.sort(),hall.tracks.map(t=>t.name).sort(),label+' 缺少站内单轨')
      for(const [meter,left,right] of hall.columns){
        for(const [side,bottom] of [[-4.6,left],[8.35,right]]){
          const east=x+side*Math.cos(yaw)-meter*Math.sin(yaw)
          const south=z-side*Math.sin(yaw)-meter*Math.cos(yaw)
          assert(columns.some(([u,y,v])=>Math.hypot(east-u,bottom-y,south-v)<.003),label+' 站房柱脚与地面不符')
        }
      }
    }
    const planned=new Set(Object.values(tiles).flatMap(t=>(t.berths??[]).map(b=>b.way)))
    if(state.berths)for(const way of state.berths)assert(planned.has(way),label+' 码头不在本线路内')
    const courts=Object.values(tiles).flatMap(tile=>tile.courts??[])
    let raisedHomes=0
    if(state.courtHeights || (whole && courts.length)){
      const seen=state.courtHeights
      assert(seen && courts.length===3,label+' 沁园院落不完整')
      let cursor=0
      function verifyLevels(outline:number[],bottom:number,top:number){
        // 每个轮廓先画顶面和底面，再按外墙顺序依次封边。
        for(let i=0;i<outline.length;i+=2){
          assert(Math.abs(seen![cursor++]-top)<.001 && Math.abs(seen![cursor++]-bottom)<.001,label+' 庭院上下层高度不符')
        }
        cursor+=outline.length*2
      }
      for(const court of courts){
        verifyLevels(court.outline,court.top-court.thickness,court.top)
        for(const tower of court.towers){
          verifyLevels(tower.outline,court.top,court.top+tower.storeys*housingFloor)
          raisedHomes++
        }
      }
      assert.equal(cursor,seen.length)
      assert.equal(raisedHomes,10)
    }
    return {drawn,vertices,walls,groundFaces,detailed:drawn.filter(k=>tiles[k].slopes),
      supports:state.station?.supports,tracks:state.station?.rails.length,berths:state.berths,raisedHomes:raisedHomes||undefined}
  }
}
