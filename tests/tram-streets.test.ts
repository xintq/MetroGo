import {describe,expect,test} from 'bun:test'
import {Fleet} from '../src/game/fleet'
import {tramBlend} from '../src/game/client'
import {practiceFleet} from '../src/game/practice'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {carLength,doorCenters} from '../src/world/vehicle-layout'
import {footways} from '../src/world/tram-way'
import {walkingLines,streetPoint,motorLane,MotorLane} from '../src/world/tram-street'
import {waitingSpots,tramIsland,walkLane,exitLane,waitingLane,walkCycle,queueFirst,queuePitch} from '../src/world/tram-island'

describe('大连有轨电车的街道和安全岛',()=>{
  test('两侧汽车按车道里程匀加减速，往返和短线都能准确换算通行时间',()=>{
    for(const id of ['dl201','dl202'])for(const reverse of [false,true]){
      const route=fullTrip(id)
      if(reverse)[route.from,route.to]=[route.to,route.from]
      for(const from of [route.from,4]){
        const track=new Track(new Train('T03',{...route,from}))
        const lanes=[new MotorLane(track,1),new MotorLane(track,-1)]
        let capacity=0
        for(let d=0;d<track.length;d+=3){
          let count=0
          for(const lane of lanes){
            const duration=lane.atTrack(d+330).seconds-lane.atTrack(d-330).seconds
            count+=Math.ceil((duration+lane.stagger)/lane.interval)
          }
          capacity=Math.max(capacity,count)
        }
        // 即使恰好全是同一车型也不能溢出实例缓存。
        expect(capacity).toBeLessThanOrEqual(40)
        for(const lane of lanes){
          let minSpeed=Infinity,maxSpeed=0
          let acceleration=0,braking=0,error=0
          let previous=lane.atTrack(-330)
          for(let d=-329.5;d<=track.length+330;d+=.5){
            const current=lane.atTrack(d)
            error=Math.max(error,Math.abs(current.meters-lane.metersAt(current.seconds)))
            minSpeed=Math.min(minSpeed,current.speed)
            maxSpeed=Math.max(maxSpeed,current.speed)
            const change=(current.speed-previous.speed)*lane.direction/(current.seconds-previous.seconds)
            acceleration=Math.max(acceleration,change)
            braking=Math.max(braking,-change)
            previous=current
          }
          expect(error).toBeLessThan(.000001)
          expect(maxSpeed).toBeCloseTo(lane.cruise,6)
          expect(minSpeed).toBeGreaterThan(2.8)
          if(from===route.from)expect(minSpeed).toBeLessThan(maxSpeed-.5)
          // 和平广场至兴工街的顺行车道曲率较小，整段都能按巡航速度行驶。
          if(id==='dl202' && from===4 && reverse && lane.direction===1)expect(minSpeed).toBeCloseTo(maxSpeed,6)
          expect(acceleration).toBeLessThanOrEqual(1.35001)
          expect(braking).toBeLessThanOrEqual(1.90001)
        }
      }
    }
  })

  test('街区初次载入时分帧赶上积压的时钟，正常帧和 8 倍速仍按服务器进度',()=>{
    for(const rate of [1,2,4,8]){
      for(const dt of [1/60,1/30,1/15]){
        let visible=300
        let latest=visible+.35*rate
        const advance=()=>{
          const fraction=tramBlend(visible,latest,visible,1,rate,dt)
          expect(fraction).toBeGreaterThan(0)
          expect(fraction).toBeLessThanOrEqual(1)
          visible+=(latest-visible)*fraction
        }
        advance()
        expect(visible-300).toBeLessThan(.10*rate)
        for(let i=0;i<24;i++){
          latest+=dt*rate
          advance()
        }
        expect(visible).toBeCloseTo(latest,6)
      }
      expect(tramBlend(0,.032*rate,0,.7,rate,1/60)).toBe(.7)
      expect(tramBlend(99,99,99,1,rate,1/60)).toBe(1)
      expect(tramBlend(99,100,0,.75,rate,1/60)).toBe(.75)
    }
  })
  test('候车点、排队区和步行道避开站牌、玻璃雨棚及门区',()=>{
    for(const id of ['dl201','dl202']){
      const {line}=new Train('T01',fullTrip(id))
      const dock=tramIsland(line)
      const spots=waitingSpots(line)
      const doors=Array.from({length:line.cars},(_,i)=>
        doorCenters(line,i).map(z=>z+(i+.5)*carLength(line)))
      expect(dock.signX-exitLane).toBeGreaterThan(.67)
      expect(dock.shelter-walkLane).toBeGreaterThan(.72)
      expect(walkLane-exitLane).toBeGreaterThan(.93)
      expect(exitLane-waitingLane).toBeGreaterThan(.93)
      expect(spots.length).toBe(14)
      for(const [i,z] of spots.entries()){
        expect(z).toBeGreaterThan(-6.34)
        expect(z).toBeLessThan(dock.trainLength+6.34)
        for(const other of spots.slice(i+1))expect(Math.abs(z-other)).toBeGreaterThan(1.02)
        for(const [car,centers] of doors.entries())for(const center of centers){
          const end=center+queueFirst+(car===0?3*queuePitch:0)
          expect(z<center-.95 || z>end+.82).toBeTrue()
        }
      }
    }
  })

  test('同一趟步行在端部停步再转身，每帧移动量不超过步速',()=>{
    let previous=0
    let stops=0
    for(let i=0;i<1800;i++){
      const now=walkCycle(i/60,0,6,1.3)
      expect(now.at>=0 && now.at<=6).toBeTrue()
      if(Math.abs(now.at-previous)>1.301/60)throw Error('步行跳跃 '+i)
      if(!now.traveling)stops++
      previous=now.at
    }
    expect(stops).toBeGreaterThan(300)
  })

  test('电车双向和自选起点均按线路里程选择步道，车道跨分块连续',()=>{
    for(const id of ['dl201','dl202'])for(const reverse of [false,true]){
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      for(const from of [trip.from,6]){
        const track=new Track(new Train('T02',{...trip,from}))
        const routes=footways(track)
        expect(routes.length).toBeGreaterThan(30)
        for(const section of routes){
          expect(walkingLines).toContain(section.offset)
          expect(section.start>=0 && section.end<=track.length).toBeTrue()
        }
        for(let d=0;d<track.length;d+=2){
          for(const direction of [-1,1]){
            const a=streetPoint(track,d-.0001,direction,motorLane,0)
            const b=streetPoint(track,d+.0001,direction,motorLane,0)
            if(Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)>.0004)throw Error(id+' 车道断开 '+d)
            if(Math.abs(Math.sin(a.yaw-b.yaw))>.0001)throw Error(id+' 车道转角突变 '+d)
          }
        }
      }
    }
  })
})

test('车外观察通过独立车队进入目标区间，保留原行程和季节',()=>{
  const saved=new Fleet()
  saved.setWeather('summer','rain')
  const before=saved.serialize()
  for(const [key,line,name,camera] of [
    ['tram201','dl201','民主广场','outside'],['tram202','dl202','功成街','outside'],
    ['sy9','sy9','淮河街沈医二院','outside'],['xinghai','dl202','化物所','front'],
    ['shengli','dl201','胜利桥','front'],
  ] as const){
    const example=practiceFleet(key,saved.options)
    expect(example.trains.length).toBe(1)
    expect(example.options.camera).toBe(camera)
    expect(example.options.season).toBe('summer')
    const train=example.active
    expect(train.line.id).toBe(line)
    expect(train.state.auto).toBeTrue()
    expect(train.next.name).toBe(name)
    expect(train.remaining).toBeGreaterThan(100)
    expect(new Track(train).environment(train.state.position)).toBe(key==='sy9'?'tunnel':'ground')
    expect(saved.serialize()).toBe(before)
  }
})
