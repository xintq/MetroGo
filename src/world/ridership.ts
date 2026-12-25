import type { Stop } from '../game/network'
import {randomSeed} from './primitives'

import {cast,models,isChild,isSenior} from './cast'
export {models,isChild,isSenior,isMale} from './cast'

const ids=models.map((_,i)=>i)
export const commuters=ids.filter(i=>!isChild(i) && !isSenior(i))
export const children=ids.filter(isChild)
export const elders=ids.filter(isSenior)
export interface Rider {model:number;seed:number}
type Riders=(Rider|undefined)[]
export interface Exchange {before:Riders;after:Riders}
export interface Seat {side:number;z:number;door:number;standing?:boolean}

/** 每个位置固定使用附近的一扇门。站立区避开车厢中部镜头和扶杆。 */
export const seats:Seat[]=[
  {side:-1,z:-4.73,door:0},{side:-1,z:-3.96,door:1},
  {side:1,z:-4.73,door:0},{side:1,z:-3.96,door:1},
  {side:-1,z:-.38,door:1},{side:1,z:.47,door:2},
  {side:1,z:4.59,door:3},{side:-1,z:4.15,door:3},
  {side:1,z:7.88,door:3,standing:true},{side:-1,z:-7.75,door:0,standing:true},
  {side:1,z:-8.34,door:0,standing:true},{side:-1,z:3.37,door:2,standing:true},
]

export function shuffled<T>(items:readonly T[],random:()=>number){
  const copy=items.slice()
  for(let i=copy.length-1;i>0;i--){
    const j=Math.floor(random()*(i+1))
    const value=copy[i]
    copy[i]=copy[j]
    copy[j]=value
  }
  return copy
}

/** 候车、沿站台散步和准备上车的人互不重复。预留两组同行的长辈和孩子。 */
export function platformRoster(doors:number,random:()=>number){
  const kids=shuffled(children,random)
  const older=shuffled(elders,random)
  const families=[older[0],kids[0],older[1],kids[1]]
  const order=shuffled([...commuters,...older.slice(2)],random)
  const waiting=order.splice(0,12)
  const entering=order.splice(0,doors)
  // 最繁忙的站台有五扇门同时乘降。复用时分布到相距较远的位置，换一套着装。
  const leaving=order.concat(shuffled(waiting.slice(5,10),random))
  const visible=waiting.slice()
  for(let i=0;i<doors;i++)visible.push(leaving[i],entering[i])
  return {visible,families}
}

/** 只在开门的车站交换乘客。每扇门轮换一个座位或站位，最后一站分批清客。 */
export function planPassengers(stops:Stop[],seed:number):Exchange[]{
  const rng=randomSeed(seed)
  const groups=[0,1,2,3].map(door=>shuffled(seats.flatMap((s,i)=>s.door===door?[i]:[]),rng))
  const family=rng()<.5?0:2
  const guardian=family
  const child=family+1
  const result:Exchange[]=[]
  let aboard:Riders=seats.map(()=>undefined)
  let served=0
  const lastSeen=models.map(()=>-1)
  const variants=models.map(()=>-1)
  for(const [index,stop] of stops.entries()){
    if(stop.pass){
      result.push({before:aboard,after:aboard})
      continue
    }
    const before=aboard
    if(index===stops.length-1){
      result.push({before,after:seats.map(()=>undefined)})
      break
    }
    const changing=index===0?seats.map((_,i)=>i):groups.map(list=>list[(served-1)%list.length])
    aboard=before.slice()
    for(const slot of changing)aboard[slot]=undefined
    const occupied=new Set(aboard.flatMap(p=>p?[p.model]:[]))
    const assign=(slot:number,pool:number[])=>{
      const choices=shuffled(pool,rng).filter(i=>!occupied.has(i))
      if(!choices.length)return false
      // 优先让上一站没出现的乘客进来。即使角色模型复用，也更换其外套和动作相位。
      choices.sort((a,b)=>lastSeen[a]-lastSeen[b])
      const neighbor=aboard[slot^1]
      const silhouette=(i:number)=>cast[i].wardrobe??models[i]
      const model=choices.find(i=>i!==before[slot]?.model && (!neighbor || silhouette(i)!==silhouette(neighbor.model)))??
        choices.find(i=>i!==before[slot]?.model)??choices[0]
      let appearance=Math.floor(rng()*0x3fffffff)
      if((appearance%9)===variants[model])appearance++
      variants[model]=appearance%9
      occupied.add(model)
      aboard[slot]={model,seed:appearance}
      return true
    }
    for(const slot of changing){
      if(slot===guardian){assign(slot,elders);continue}
      if(slot===child){assign(slot,children);continue}
      if(slot===2-guardian && rng()<.37 && assign(slot,elders))continue
      if(slot===4-child && rng()<.37 && assign(slot,children))continue
      if(slot>=8 && rng()<.28)continue
      assign(slot,commuters)
    }
    for(const person of aboard)if(person)lastSeen[person.model]=served
    result.push({before:index===0?aboard:before,after:aboard})
    served++
  }
  return result
}
