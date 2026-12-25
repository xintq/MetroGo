import {describe,expect,test} from 'bun:test'
import {drivingAdvice,type Cue} from '../src/game/advice'
import {lines,fullTrip} from '../src/game/network'
import {advance,Train,PRECISION} from '../src/game/train'

describe('进站指导',()=>{
  test('手动模式按照建议每 0.4 至 1.3 秒操作一次，四城线路双向均能停准',()=>{
    for(const seconds of [.4,.7,1,1.3])for(const line of lines)for(const backwards of [false,true]) {
      const trip=fullTrip(line.id)
      if(backwards)[trip.from,trip.to]=[trip.to,trip.from]
      const train=new Train('DL1201',trip)
      const state=train.state
      train.setPower(4)
      let changes=0
      const seen=new Set<Cue>()
      for(let elapsed=0;elapsed<700 && state.phase==='driving';elapsed+=seconds){
        const hint=drivingAdvice(train,{assist:false,rate:1})
        if(hint){
          seen.add(hint.cue)
          if(hint.action==='emergency')train.emergencyBrake()
          else if(hint.notch!==undefined && hint.notch!==state.power){
            train.setPower(hint.notch)
            changes++
          }
        }
        advance(train,seconds,false)
        if(state.speed===0 && state.power<=0)break
      }
      expect(state.phase).toBe('arrived')
      expect(Math.abs(state.error)).toBeLessThanOrEqual(PRECISION)
      expect(seen.has('brake')).toBeTrue()
      expect(changes).toBeLessThanOrEqual(10)
    }
  })
  test('大连 12 号线辅助驾驶先提示松开加速，随后提示自动制动',()=>{
    const train=new Train('DL1201',fullTrip('dl12'))
    train.setPower(3)
    const sequence:Cue[]=[]
    for(let i=0;i<3200 && train.state.phase==='driving';i++){
      const hint=drivingAdvice(train,{assist:true,rate:1})
      if(hint && sequence.at(-1)!==hint.cue)sequence.push(hint.cue)
      if(hint?.action==='coast')train.setPower(0)
      advance(train,.1,true)
    }
    expect(sequence).toEqual(['run','prepare','coast','brake','stopping'])
    expect(train.current.name).toBe('蔡大岭')
    expect(train.state.error).toBe(0)
  })
  test('过晚制动提示紧急停车，停稳时退出进站指导',()=>{
    const train=new Train('DL1201',fullTrip('dl12'))
    train.setPower(4)
    train.state.position=train.next.distance-48
    train.state.speed=22
    expect(drivingAdvice(train,{assist:false,rate:1})?.action).toBe('emergency')
    train.emergencyBrake()
    expect(drivingAdvice(train,{assist:false,rate:1})).toBeUndefined()
  })
})
