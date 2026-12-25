#!/usr/bin/env bun
/** 离线核对站台上每个角色的根节点位置。真实衣物、骨架和上下车另由浏览器测试加载。 */
import {strict as assert} from 'node:assert'
import {Group,MeshBasicMaterial} from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {fullTrip} from '../src/game/network'
import {Train,DWELL_SECONDS} from '../src/game/train'
import {Track} from '../src/world/track'
import {CarriageCrowd,PlatformCrowd} from '../src/world/passengers'
import {Materials} from '../src/world/primitives'
import {tramIsland} from '../src/world/tram-island'

// 只在本次命令的独立进程中搁置网格下载。人物位置、排队和转身直接运行游戏代码。
const load=GLTFLoader.prototype.loadAsync
const materials=new Materials()
materials.textures.set('foot',new MeshBasicMaterial())
const seeds=[0,1,16,19,123,5249,1717,394183]
try{
  GLTFLoader.prototype.loadAsync=()=>new Promise(()=>{})
  for(const id of ['dl201','dl202']){
    let positions=0,stops=0,closest=Infinity,shelter=Infinity,sign=Infinity
    for(const reverse of [false,true])for(const seed of seeds){
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const train=new Train('T01',trip)
      train.crowdSeed=seed
      const track=new Track(train)
      const island=tramIsland(train.line)
      for(const [index,stop] of train.stops.entries()){
        if(index===0)continue
        const platform=new Group(),car=new Group()
        const waiting=new PlatformCrowd(materials,platform,stop.index,stop.right,seed,train.line)
        const passengers=new CarriageCrowd(materials,car,train.line)
        track.frame(stop.distance-track.carLength*.5).place(car)
        track.frame(stop.distance).place(platform)
        platform.updateMatrix()
        const toIsland=platform.matrix.clone().invert()
        Object.assign(train.state,{current:index,position:stop.distance,phase:'arrived',opening:true,door:1})
        for(let i=0;i<=112;i++){
          train.state.dwell=i*.1
          train.state.boarded=train.state.dwell>=DWELL_SECONDS
          waiting.update(train,.1,false,0)
          passengers.update(train,.1,track)
          const people:{x:number;z:number}[]=[]
          for(const parent of [platform,car])for(const person of parent.children){
            if(!person.visible)continue
            const p=person.position.clone().applyMatrix4(parent.matrix).applyMatrix4(toIsland)
            // 门内和正在跨门的人由车厢区域检查，过了门外台阶才属于安全岛。
            if(p.x<1.78)continue
            assert(p.z>=-6.5 && p.z<=island.trainLength+6.5 && p.x<=island.back-.58,
              id+' '+stop.name+' 有乘客越过安全岛边界')
            sign=Math.min(sign,Math.hypot(p.x-island.signX,p.z-island.signZ))
            if(Math.abs(p.z-island.mid)<island.bay*.5)shelter=Math.min(shelter,island.shelter-p.x)
            for(const other of people)closest=Math.min(closest,Math.hypot(p.x-other.x,p.z-other.z))
            people.push(p)
            positions++
          }
        }
        passengers.dispose()
        waiting.dispose()
        stops++
      }
    }
    console.log(JSON.stringify({id,positions,stops,rosters:seeds.length,closest,shelter,sign}))
    assert(closest>.56 && sign>.59 && shelter>.59)
    assert(positions>500000)
  }
}finally{
  GLTFLoader.prototype.loadAsync=load
  materials.dispose()
}
