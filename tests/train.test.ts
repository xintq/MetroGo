import { describe, test, expect } from 'bun:test'
import { cities, lines, byId, fullTrip, itinerary, transfers, validTrip, placeKey, limitFor } from '../src/game/network'
import { Train, advance, DWELL_SECONDS, PRECISION, type TrainEvent } from '../src/game/train'
import { Fleet } from '../src/game/fleet'

function fromDalian() {
  return new Train('DL0301',fullTrip('dl3'))
}

describe('四城线网',()=>{
  test('39 条线路及支段、737 个站点，没有零长度区间',()=>{
    expect(lines).toHaveLength(39)
    const stations = new Set<string>()
    for(const line of lines){
      expect(cities[line.city]).toBeDefined()
      for(const [i,s] of line.stations.entries()){
        stations.add(placeKey(line,s.name))
        if (i) expect(s.at-line.stations[i-1].at).toBeGreaterThan(300)
        expect(s.point.every(Number.isFinite)).toBe(true)
        expect(s.en.length).toBeGreaterThan(0)
      }
    }
    expect(stations.size).toBe(737)
    expect(transfers(byId.dl3,'大连站').map(t=>t.name)).toContain('5号线')
  })
  test('各线正反向行驶时均按所在区间限速',()=>{
    for(const line of lines){
      const trip=fullTrip(line.id)
      const forward=new Train('T01',trip)
      const reverse=new Train('T02',{...trip,from:trip.to,to:trip.from})
      for(let i=0;i<line.stations.length-1;i++){
        const middle=(line.stations[i].at+line.stations[i+1].at)/2
        forward.state.position=middle-line.stations[trip.from].at
        reverse.state.position=line.stations[trip.to].at-middle
        expect(forward.limit).toBe(limitFor(line,i))
        expect(reverse.limit).toBe(limitFor(line,i))
      }
    }
  })
  test('反向选区间和越站',()=>{
    const trip = {lineId:'dl3',from:3,to:0,skip:[1,2]}
    const stops = itinerary(trip)
    expect(stops.map(s=>s.name)).toEqual(['泉水','金家街','香炉礁','大连站'])
    expect(stops.at(-1)?.distance).toBe(11180)
    expect(validTrip({...trip,skip:[0]})).toBeFalse()
    expect(validTrip({...trip,from:0})).toBeFalse()
    expect(new Train('DL0301',trip).next.name).toBe('大连站')
  })
})

describe('牵引、制动及站台联锁',()=>{
  test('开门禁止发车，行驶禁止开门，辅助制动至标记，开关门后放行',()=>{
    const t=fromDalian()
    const events: TrainEvent[]=[]
    t.onEvent=ev=>events.push(ev)
    expect(t.toggleDoor()).toBe('')
    advance(t,1)
    expect(t.setPower(4)).toContain('关门')
    expect(t.toggleDoor()).toContain('乘客')
    advance(t,t.openingTime+DWELL_SECONDS-1+.04)
    expect(t.toggleDoor()).toBe('')
    advance(t,t.closingTime+.035)
    expect(t.setPower(4)).toBe('')
    advance(t,32)
    expect(t.speedKmh).toBeGreaterThan(80)
    expect(t.speedKmh).toBeLessThanOrEqual(100.01)
    expect(t.toggleDoor()).toContain('停稳')
    advance(t,130)
    expect(t.state.phase).toBe('arrived')
    expect(t.current.name).toBe('香炉礁')
    expect(t.state.error).toBe(0)
    expect(t.setPower(3)).toContain('开门')
    t.toggleDoor()
    advance(t,t.openingTime+DWELL_SECONDS+.04)
    expect(t.state.stopsServed).toBe(1)
    expect(t.state.score).toBe(100)
    t.toggleDoor()
    advance(t,t.closingTime+.035)
    expect(t.state.phase).toBe('ready')
    expect(t.setPower(3)).toBe('')
    expect(t.next.name).toBe('金家街')
    expect(events).toContain('near')
    expect(events).toContain('board')
    expect(events).toContain('brake')
  })
  test('紧急停车、惰行和恢复运行',()=>{
    const t=fromDalian()
    t.setPower(4)
    advance(t,12)
    t.setPower(0)
    advance(t,2)
    const speed=t.state.speed
    advance(t,5)
    expect(t.state.speed).toBeLessThan(speed)
    t.emergencyBrake()
    advance(t,20)
    expect(t.state.speed).toBe(0)
    expect(t.state.phase).toBe('driving')
    expect(t.toggleDoor()).not.toBe('')
    t.setPower(2)
    advance(t,180)
    expect(t.current.name).toBe('香炉礁')
  })
  test('全手动进站超出站台后可以重新对位，不得隔空上客',()=>{
    const t=fromDalian()
    t.setPower(4)
    advance(t,150,false)
    expect(t.state.phase).toBe('missed')
    expect(t.toggleDoor()).not.toBe('')
    t.align()
    expect(t.state.phase).toBe('arrived')
    expect(t.current.name).toBe('香炉礁')
    expect(t.toggleDoor()).toBe('')
  })
  test('逐线双向自动运行直至终点，任何列车都不会开门行车',()=>{
    for (const line of lines) for (const reverse of [false,true]) {
      const trip=fullTrip(line.id)
      if(reverse) [trip.from,trip.to]=[trip.to,trip.from]
      const t=new Train('DL0301',trip,true)
      let count=0
      let failure=''
      t.onEvent=ev=>{
        if (ev==='arrive'){
          count++
          if (Math.abs(t.state.error)>PRECISION) failure='超出停车范围'
        }
      }
      for(let elapsed=0;elapsed<9000 && t.state.phase!=='complete';elapsed++){
        advance(t,1,false)
        if(t.doorLocked && t.state.speed>0) failure='开门行车'
      }
      expect([line.id,count,failure,t.state.phase]).toEqual([line.id,line.stations.length-1,'','complete'])
      expect(t.state.passengers).toBe(0)
      const terminus=t.current.name
      advance(t,5)
      expect(t.current.name).toBe(terminus)
      expect(t.state.trip.to).toBe(trip.from)
    }
  },30000)
})

describe('调度与存档',()=>{
  test('接管、停运、新增、撤下、保存与恢复',()=>{
    const f=new Fleet()
    f.advance(10)
    expect(f.trains[1].state.speed).toBeGreaterThan(0)
    f.trains[1].state.held=true
    const pos=f.trains[1].state.position
    f.advance(20)
    expect(f.trains[1].state.position).toBe(pos)
    f.pick('SY0201')
    expect(f.active.state.held).toBeFalse()
    f.active.setPower(2)
    expect(f.active.state.auto).toBeFalse()
    f.assign(fullTrip('qd1'),true)
    expect(f.trains).toHaveLength(4)
    f.remove('DL0301')
    expect(f.trains).toHaveLength(3)
    const copy=Fleet.restore(f.serialize())
    expect(copy.active.line.id).toBe('qd1')
    expect(copy.active.state).toEqual(f.active.state)
    expect(Fleet.restore('{').active.line.id).toBe('dl3')
  })
})
