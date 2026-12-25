import {describe,expect,test} from 'bun:test'
import {fullTrip} from '../src/game/network'
import {Train,advance,MAX_STEP} from '../src/game/train'
import {openRailEnds} from '../src/game/rail-limits'
import {Track} from '../src/world/track'
import {TrackClearance} from '../src/world/clearance'
import {oppositeTrain} from '../src/world/rolling-stock'
import {tramEnds,terminalLanePoint} from '../src/world/tram-terminals'
import {MotorLane} from '../src/world/tram-street'
import {frontAxle,rearAxle} from '../src/world/vehicles'

const lines=[...Object.keys(openRailEnds),'dl201','dl202']

function* approaches(){
  for(const id of lines)for(const reverse of [false,true]){
    const trip=fullTrip(id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const train=new Train('DL0301',trip)
    const track=new Track(train)
    const tram=track.line.kind==='tram'?tramEnds(track):undefined
    const limit=tram?tram.last.cut:track.railEnd
    const start=tram?tram.first.cut:track.railStart
    yield {trip,train,track,tram,start,limit}
  }
}

describe('露天端站的正线、折返线和接街区间',()=>{
  test('双向端站均留有车挡余量，区间终点不会被当成全线终点',()=>{
    let count=0
    for(const {trip,train,track,tram,limit} of approaches()){
      if(!Number.isFinite(limit)){
        expect(train.endLimit).toBe(Infinity)
        continue
      }
      count++
      expect(train.endLimit).toBe(limit-6)
      expect(train.endLimit-track.length).toBeGreaterThan(10)
      const direction=Math.sign(trip.to-trip.from)
      const last=new Train('DL0302',{...trip,from:trip.to-direction})
      const segment=new Track(last)
      const physical=tram?tramEnds(segment).last.cut:segment.railEnd
      expect(last.endLimit).toBe(physical-6)
      expect(Math.abs((limit-track.length)-(physical-segment.length))).toBeLessThan(4)
      const short=new Train('DL0303',{...trip,to:trip.to-direction})
      const shortTrack=new Track(short)
      expect(short.endLimit).toBe(Infinity)
      expect(tram?tramEnds(shortTrack).last.cut:shortTrack.railEnd).toBe(limit)
      expect(shortTrack.length).toBeLessThan(limit-100)
    }
    expect(count).toBe(30)
    for(const id of ['cqloop','dl1']){
      const train=new Train('DL0301',fullTrip(id))
      expect(train.endLimit).toBe(Infinity)
      expect(new Track(train).railStart).toBe(-Infinity)
    }
  })
  test('车挡内保护司机眼位，外侧街道不再被虚拟轨道挖空',()=>{
    for(const {track,limit,tram} of approaches()){
      if(tram || !Number.isFinite(limit))continue
      const field=new TrackClearance(track)
      field.align(track.length)
      for(const opposite of [false,true]){
        const last=track.frame(limit,opposite)
        const outside=track.frame(limit+28,opposite)
        expect(field.excludes(last.x,last.y+2.6,last.z)).toBeTrue()
        expect(field.excludes(outside.x,outside.y+2.6,outside.z)).toBeFalse()
      }
      field.dispose()
    }
  })
  test('对向列车首尾都留在轨道上，实际端站有减速过程',()=>{
    for(const {track,start,limit} of approaches()){
      let previous=oppositeTrain(track,0,0)
      for(let elapsed=.25;elapsed<=60;elapsed+=.25){
        const position=oppositeTrain(track,0,elapsed)
        expect(position).toBeGreaterThan(start)
        expect(position).toBeLessThanOrEqual(previous+.0001)
        expect(previous-position).toBeLessThanOrEqual(13.8*.25+.0001)
        previous=position
      }
      for(const d of [track.length-60,track.length]){
        for(let elapsed=0;elapsed<360;elapsed+=3.5){
          const position=oppositeTrain(track,d,elapsed)
          expect(position+track.trainLength).toBeLessThan(limit)
          expect(position).toBeGreaterThan(start)
        }
      }
    }
  })
  test('关闭辅助后全速冲向终点也会提前制动，越标后仍能重新对位',()=>{
    let guarded=0
    for(const {train,track,limit} of approaches()){
      if(!Number.isFinite(limit))continue
      const s=train.state
      s.current=train.stops.length-2
      s.position=train.current.distance
      train.setPower(4)
      let emergency=false
      let jerk=0
      for(let frame=0;frame<60*540 && s.phase==='driving';frame++){
        const speed=s.speed
        train.tick(MAX_STEP,false)
        emergency ||= s.emergency
        jerk=Math.max(jerk,(speed-s.speed)/MAX_STEP)
      }
      if(emergency)guarded++
      expect(jerk).toBeLessThan(1.53)
      expect(s.position).toBeLessThan(limit-5.99)
      expect(s.speed).toBe(0)
      expect(train.canAlign).toBeTrue()
      train.align()
      expect(s.phase).toBe('arrived')
      expect(s.position).toBe(track.length)
    }
    expect(guarded).toBeGreaterThan(0)
  })
  test('恢复旧版越标存档时列车留在道床上，正常辅助进站和开门不受影响',()=>{
    for(const {train,limit} of approaches()){
      if(!Number.isFinite(limit))continue
      train.state.current=train.stops.length-2
      train.state.position=train.current.distance
      train.setPower(4)
      const missed=Train.restore({...train.state,phase:'missed',power:0,position:limit+35})
      expect(missed.state.position).toBe(limit-6)
      expect(missed.toggleDoor()).not.toBe('')
      missed.align()
      expect(missed.toggleDoor()).toBe('')
      advance(train,540,true)
      expect(train.state.phase).toBe('arrived')
      expect(Math.abs(train.state.error)).toBeLessThan(1.5)
      expect(train.state.corrected).toBeFalse()
    }
  })
  test('电车开始接街时，汽车两根车轴分别跟随两侧道路的实际起伏',()=>{
    for(const {tram,track} of approaches()){
      if(!tram)continue
      for(const direction of [1,-1] as const){
        const lane=new MotorLane(track,direction)
        for(const end of [tram.first,tram.last]){
          const length=4.69
          let topRoll=0
          let prior=lane.pose(lane.atTrack(end.distance).meters,length)
          for(let offset=.25;offset<110;offset+=.25){
            const d=end.distance+end.outward*offset
            const pose=lane.pose(lane.atTrack(d).meters,length)
            expect(Math.abs(pose.y-prior.y)).toBeLessThan(.063)
            expect(Math.hypot(pose.x-prior.x,pose.z-prior.z)).toBeLessThan(.36)
            expect(Math.abs(pose.pitch)).toBeLessThan(.20)
            prior=pose
            if(offset<3)continue
            for(const axle of [frontAxle,rearAxle]){
              const point=terminalLanePoint(end,d+direction*axle*length,direction)
              const roll=pose.roll+(axle===frontAxle?1:-1)*Math.atan(pose.twist)
              expect(Math.abs(roll-point.roll)).toBeLessThan(.008)
              topRoll=Math.max(topRoll,Math.abs(roll))
            }
          }
          expect(topRoll).toBeGreaterThan(0)
        }
      }
    }
  })
})
