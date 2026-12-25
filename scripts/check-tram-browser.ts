#!/usr/bin/env bun
/** 从浏览器中读取实际已摆放的三维模型。在弯道进站和开关门时核对站台坐标。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import type {Scene,InstancedMesh,SkinnedMesh,BufferGeometry} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import type {UpdatePacket} from '../src/game/protocol'
import {Track} from '../src/world/track'
import {planPassengers} from '../src/world/ridership'
import {tramIsland} from '../src/world/tram-island'

interface StreetWindow extends Window {
  __THREE_DEVTOOLS__:EventTarget
  cityScene?:Scene
  shoeVertices:WeakMap<BufferGeometry,number[]>
  afterDraw?:()=>void
}

function watch([key,save]:string[]){
  localStorage.setItem(key,save)
  const host=window as unknown as StreetWindow
  host.shoeVertices=new WeakMap()
  const events=new EventTarget()
  host.__THREE_DEVTOOLS__=events
  events.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const run=scene.onAfterRender
    scene.onAfterRender=function(renderer,scene,camera,...args){
      run.call(this,renderer,scene,camera,...args)
      if(renderer.domElement.id==='world' && !renderer.getRenderTarget()){
        host.cityScene=scene
        const measureNext=host.afterDraw
        host.afterDraw=undefined
        measureNext?.()
      }
    }
  })
}

interface Anchor {
  x:number;y:number;z:number;yaw:number;pitch:number;length:number;height:number
}

function measure(spot:Anchor){
  // 下载完成的骨架要等渲染器更新过世界矩阵，才能和已经绘制的站台做比较。
  const host=window as unknown as StreetWindow
  return new Promise<ReturnType<typeof read>>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('等待站台画面超时')),5000)
    host.afterDraw=()=>{
      clearTimeout(timer)
      try {resolve(read())} catch(error){reject(error)}
    }
  })

  function read(){
    const {cityScene:scene,shoeVertices}=window as unknown as StreetWindow
    if(!scene)return
    const cos=Math.cos(spot.yaw),sin=Math.sin(spot.yaw)
    let street=0,cars=0
    const island:{id:number;x:number;y:number;z:number;fixed:boolean;model:string}[]=[]
    const shoes:{model:string;gap:number;fixed:boolean}[]=[]
    for(const node of scene.children){
      node.traverseVisible(object=>{
        if(object.name.startsWith('街边行人 ') && object.children.length>1)street++
        if(object.name.startsWith('电车街道 · ')){
          const mesh=object as InstancedMesh
          const weight=mesh.geometry.getAttribute('visibility')
          for(let i=0;i<mesh.count;i++)if(weight.getX(i)>.99)cars++
        }
        if(!object.name.startsWith('乘客 '))return
        const m=object.matrixWorld.elements
        const dx=m[12]-spot.x,dz=m[14]-spot.z
        const x=dx*cos-dz*sin,y=m[13]-spot.y,z=dx*sin+dz*cos
        if(x<1.78 || x>6 || z< -7 || z>spot.length+7)return
        const fixed=!!object.parent?.userData.signal
        const model=object.userData.character as string
        island.push({id:object.id,x,y,z,fixed,model})
        if(x<2 || object.children.length===0)return
        let bottom=Infinity
        const vertex=object.position.clone()
        object.traverseVisible(part=>{
          const mesh=part as SkinnedMesh
          if(!mesh.isSkinnedMesh)return
          let indices=shoeVertices.get(mesh.geometry)
          if(!indices){
            const bones=mesh.skeleton.bones.map(bone=>/Foot|Toe/.test(bone.name))
            const skin=mesh.geometry.getAttribute('skinIndex')
            indices=[]
            for(let i=0;i<skin.count;i++)if(bones[skin.getX(i)])indices.push(i)
            shoeVertices.set(mesh.geometry,indices)
          }
          for(const i of indices){
            mesh.getVertexPosition(i,vertex)
            vertex.applyMatrix4(mesh.matrixWorld)
            const along=(vertex.x-spot.x)*sin+(vertex.z-spot.z)*cos
            const height=along*Math.sin(spot.pitch)+(vertex.y-spot.y)*Math.cos(spot.pitch)
            bottom=Math.min(bottom,height)
          }
        })
        if(Number.isFinite(bottom))shoes.push({model,gap:bottom-spot.height,fixed})
      })
    }
    return {island,street,cars,shoes}
  }
}

const client=await chromium.launch({channel:'chrome',headless:true})
const url=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const only=process.argv.slice(2)
try{
  for(const [id,reverse,target] of [
    ['dl201',false,'民主广场'],['dl201',true,'胜利桥'],
    ['dl202',false,'中国华录'],['dl202',true,'星海公园'],
  ] as const){
    if(only.length && !only.includes(target) && !only.includes(id))continue
    const fleet=new Fleet()
    const trip=fullTrip(id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    fleet.assign(trip)
    const train=fleet.active
    const index=train.stops.findIndex(s=>s.name===target)
    const stop=train.stops[index]
    train.crowdSeed=1717
    const track=new Track(train)
    const {x,y,z,yaw,pitch}=track.frame(stop.distance)
    const dock=tramIsland(train.line)
    const anchor={x,y,z,yaw,pitch,height:dock.height,length:track.trainLength}
    const {before,after}=planPassengers(train.stops,train.crowdSeed)[index]
    const expected=after.filter((p,i)=>p && p!==before[i]).length
    Object.assign(train.state,{current:index-1,phase:'driving',position:stop.distance-91,speed:9,auto:true})
    fleet.setWeather('summer','clear')
    Object.assign(fleet.options,{camera:'outside',sound:false,motion:false,rate:2})
    const page=await client.newPage({viewport:{width:1254,height:810}})
    const errors:string[]=[]
    let position=train.state.position,opened=false,boarded=false,closed=false
    page.on('pageerror',error=>errors.push(error.message))
    page.on('console',message=>{
      if(message.type()==='error'|| /着色器.*错误|加载失败|未能载入|GL_INVALID|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
    })
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',message=>{
        const packet=JSON.parse(String(message.payload)) as UpdatePacket
        const state=packet.trains.find(item=>item.id===packet.activeId)!
        position=state.position
        opened ||= state.door>.99
        boarded ||= state.boarded
        closed ||= opened && state.door===0
      })
    })
    try{
      await page.addInitScript(watch,[SAVE_KEY,fleet.serialize()])
      await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000})
      await page.waitForSelector('#game[data-rendered][data-view="outside"]')
      const deadline=Date.now()+42000
      const waiting=new Map<number,{x:number;y:number;z:number}>()
      let samples=0,drift=0,street=0,traffic=0,closest=Infinity,shelter=Infinity,sign=Infinity
      let pair:string[]=[]
      let contacts=0,minFoot=Infinity,maxFoot=-Infinity
      let boardingFeet=0
      let observerCount=0
      while(position<stop.distance+36 && Date.now()<deadline){
        const value=await page.evaluate(measure,anchor)
        if(!value){await page.waitForTimeout(70);continue}
        const {island}=value
        for(const shoe of value.shoes){
          contacts++
          if(!shoe.fixed)boardingFeet++
          minFoot=Math.min(minFoot,shoe.gap)
          maxFoot=Math.max(maxFoot,shoe.gap)
        }
        street=Math.max(street,value.street)
        traffic=Math.max(traffic,value.cars)
        const approach=position<stop.distance-5
        if(approach)observerCount++
        for(const [i,p] of island.entries()){
          if(!p.fixed && approach){
            const start=waiting.get(p.id)??p
            waiting.set(p.id,start)
            drift=Math.max(drift,Math.hypot(start.x-p.x,start.y-p.y,start.z-p.z))
            samples++
          }
          sign=Math.min(sign,Math.hypot(p.x-dock.signX,p.z-dock.signZ))
          if(Math.abs(p.z-dock.mid)<dock.bay*.5)shelter=Math.min(shelter,dock.shelter-p.x)
          for(let j=0;j<i;j++){
            const q=island[j]
            const gap=Math.hypot(p.x-q.x,p.z-q.z)
            if(gap<closest){
              closest=gap
              pair=[p,q].map(a=>a.model+' '+a.x.toFixed(2)+' '+a.z.toFixed(2))
            }
          }
        }
        await page.waitForTimeout(55)
      }
      console.log(id,target,JSON.stringify({expected,waiting:waiting.size,samples,drift,street,traffic,
        closest,pair,sign,shelter,opened,boarded,closed,position,contacts,boardingFeet,minFoot,maxFoot}))
      assert.deepEqual(errors,[])
      assert(position>=stop.distance+36 && opened && boarded && closed)
      assert.equal(waiting.size,expected)
      assert(observerCount>8 && samples>=expected*8 && drift<.015)
      assert(traffic>7 && street>0)
      assert(closest>.56 && sign>.59 && shelter>.59)
      assert(contacts>100 && boardingFeet>10)
      assert(minFoot>-.003 && maxFoot<.005)
    }finally{await page.context().close()}
  }
}finally{await client.close()}
