import {strict as assert} from 'node:assert'
import {fullTrip,type Line} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {BLOCK} from '../../../src/world/infrastructure'
import {Track} from '../../../src/world/track'
import {StreetStream,WHOLE_STREET_BLOCK} from '../../../src/world/street-stream'
import type {GeoTile} from '../../../src/world/street-projection'
import {tileBounds} from './browser'

/** 洞内看不见外景时，沿用驾驶场景的整块轨道预读位置。分别保留两种画质的装卸顺序。 */
export function approachChecks(line:Line,tiles:Record<string,GeoTile>,roads:Map<string,Set<string>>,
  bridges:Map<string,Set<string>>,step:number){
  const layout=Object.entries(tiles).map(([name,tile])=>({
    name,...tileBounds(tile),road:roads.has(name),
  }))
  const result={line:line.id,step,transitions:0,visible:0,preload:0,checks:0,missing:0,bridgeEnds:0}
  for(const reverse of [false,true]){
    const trip=fullTrip(line.id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('T01',trip))
    function queue(low:boolean){
      const stream=new StreetStream(tiles,bridges)
      return (x:number,z:number,visible:boolean,position:number)=>{
        stream.update(x,z,low)
        if(!visible)return
        // 仅起始首屏等待近景。进出隧道沿用原队列，不把洞外场景重置成满载。
        if(position===0){
          for(let tick=0;!stream.ready;tick++){
            assert(tick<layout.length*2+1,line.id+' 初始地块未装入')
            stream.update(x,z,low)
          }
        }
        for(const b of layout){
          if(!b.road)continue
          const dx=Math.max(0,b.left-x,x-b.right)
          const dz=Math.max(0,b.top-z,z-b.bottom)
          if(dx*dx+dz*dz>400*400)continue
          result.checks++
          if(!stream.visible.has(b.name)){
            result.missing++
            if(result.missing<5)console.error(line.id,reverse?'反向':'正向',track.chainage(position),'近景路面地块未到位',b.name)
          }
        }
        for(const key of stream.visible){
          for(const other of bridges.get(key)??[]){
            result.bridgeEnds++
            assert(stream.visible.has(other) || stream.background.get(other)===WHOLE_STREET_BLOCK,
              [line.id,position,key,other,'进出洞时整桥未就绪'].join(' '))
          }
        }
      }
    }
    const low=queue(true),high=queue(false)
    let previous=-1,wasVisible=false
    let upcoming:{x:number;z:number}|undefined
    for(let d=0;d<track.length;d+=step){
      const block=Math.floor(d/BLOCK)
      if(previous!==block){
        previous=block
        upcoming=undefined
        if(track.environment(d)==='tunnel'){
          const end=Math.min(track.length,block*BLOCK+1580)
          for(let offset=(block+1)*BLOCK;offset<=end;offset+=56){
            if(track.environment(offset)==='tunnel')continue
            upcoming=track.frame(offset)
            break
          }
        }
      }
      const visible=track.daylight(d)>0
      if(visible && !wasVisible && d>0)result.transitions++
      wasVisible=visible
      const point=visible?track.frame(d):upcoming
      if(!point)continue
      if(visible)result.visible++
      else result.preload++
      low(point.x,point.z,visible,d)
      high(point.x,point.z,visible,d)
    }
  }
  assert.equal(result.missing,0,line.id+' 进出隧道时路网加载不完整')
  return result
}
