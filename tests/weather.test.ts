import {describe,expect,test} from 'bun:test'
import {Fleet} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import {practiceFleet} from '../src/game/practice'
import type {UpdatePacket} from '../src/game/protocol'
import {WeatherSchedule, type Weather} from '../src/game/weather'
import {Track} from '../src/world/track'
import {Simulation} from '../scripts/simulation'

describe('季节与气象',()=>{
  test('雨雪练习从塔河湾之后的露天段开始，不改变原车队、进度及雨刮模式',()=>{
    const regular=new Fleet()
    regular.assign(fullTrip('sy1'))
    regular.options.camera='platform'
    regular.options.wipers='on'
    regular.options.rate=4
    regular.options.motion=false
    regular.options.sound=false
    regular.options.volume=.25
    const prior=regular.serialize()
    for(const weather of ['rain','snow'] as const){
      const demo=practiceFleet(weather,regular.options)
      const train=demo.active
      expect(demo.trains).toHaveLength(1)
      expect(train.line.id).toBe('dl12')
      expect(train.current.name).toBe('塔河湾')
      expect(train.next.name).toBe('旅顺')
      expect(train.state.speed*3.6).toBeCloseTo(50)
      expect(train.state.auto).toBe(true)
      expect(train.state.held).toBe(false)
      expect(demo.options).toMatchObject({
        camera:'cab',rate:1,wipers:'off',weather,
        season:weather==='rain'?'summer':'winter',
        motion:false,sound:false,volume:.25,
      })
      const track=new Track(train)
      const start=train.state.position
      for(let elapsed=0;elapsed<30;elapsed++){
        expect(track.sheltered(train.state.position)).toBe(false)
        expect(demo.forecast.from).toBe(weather)
        expect(demo.forecast.to).toBe(weather)
        demo.advance(1)
      }
      expect(train.state.position).toBeGreaterThan(start)
      expect(regular.serialize()).toBe(prior)
    }
  })
  test('春、夏、秋的全部随机候选和过渡目标中都没有雪',()=>{
    for(const season of ['spring','summer','autumn'] as const){
      const seen=new Set<Weather>()
      for(let seed=0;seed<64;seed++){
        const plan=new WeatherSchedule(seed)
        for(let t=0;t<86400;t+=31) {
          const state=plan.at(t,'random',season)
          seen.add(state.from)
          seen.add(state.to)
          if(state.blend<0 || state.blend>1)throw new Error('过渡幅度越界')
        }
        const invalid=plan.at(90100,'snow',season)
        seen.add(invalid.from)
        seen.add(invalid.to)
      }
      expect([...seen].sort()).toEqual(['clear','clouds','mist','overcast','rain'])
    }
  })
  test('只有冬季可以下雪，切回夏季会清除积雪和雪天预报',()=>{
    const f=new Fleet()
    f.setWeather('winter','snow')
    expect(f.forecast.from).toBe('snow')
    f.setWeather('summer',f.options.weather)
    expect(f.forecast.from).not.toBe('snow')
    expect(f.forecast.to).not.toBe('snow')
    expect(f.options.weather).toBe('random')
    const frozen=new WeatherSchedule(4)
    expect(frozen.at(0,'random','winter').from).toBe('snow')
  })
  test('开行中换线、调度、折返、跨日和重载均不改变玩家选择的季节',()=>{
    const f=new Fleet()
    f.setWeather('summer','random')
    f.assign(fullTrip('dl12'))
    f.command({type:'power',notch:4})
    f.advance(36)
    f.command({type:'drive',id:'SY0201'})
    f.advance(114)
    f.pick('DL1201')
    f.active.state.phase='complete'
    f.active.state.current=f.active.stops.length-1
    f.active.reverse()
    f.elapsed=86406
    f.advance(.1)
    expect(f.options.season).toBe('summer')
    expect(f.active.stops[0].name).toBe('旅顺新港')
    const restored=Fleet.restore(f.serialize())
    expect(restored.options.season).toBe('summer')
    expect(restored.forecast).toEqual(f.forecast)
    expect(restored.active.line.id).toBe('dl12')
  })
  test('旧版雪天存档按默认夏季载入，保留列车与里程',()=>{
    const f=new Fleet()
    f.assign(fullTrip('dl12'))
    f.command({type:'power',notch:3})
    f.advance(47)
    const saved=JSON.parse(f.serialize())
    delete saved.options.season
    saved.options.weather='snow'
    saved.weatherSeed=8
    for(const train of saved.trains)delete train.doorDelay
    const t=Fleet.restore(JSON.stringify(saved))
    expect(t.options.season).toBe('summer')
    expect(t.options.weather).toBe('random')
    expect(t.forecast.from).not.toBe('snow')
    expect(t.active.state.position).toBe(f.active.state.position)
    expect(t.active.state.trip).toEqual(f.active.state.trip)
  })
  test('服务器按季节筛选设置并在暂停时冻结天气',()=>{
    let latest:UpdatePacket
    const last=()=>latest
    const fleet=new Fleet()
    const sim=new Simulation(raw=>{latest=JSON.parse(raw)})
    sim.receive(JSON.stringify({seq:1,type:'join',saved:fleet.serialize(),paused:false}),10)
    const preferences=(seq:number,season:string,weather:string,paused:boolean)=>{
      sim.receive(JSON.stringify({type:'preferences',seq,paused,options:{...fleet.options,season,weather}}),seq*40)
    }
    preferences(2,'winter','snow',false)
    expect(last().forecast.to).toBe('snow')
    preferences(3,'summer','snow',true)
    const stopped=last()
    sim.pump(3500)
    expect(last().elapsed).toBe(stopped.elapsed)
    expect(last().forecast.from).not.toBe('snow')
    expect(last().forecast.to).not.toBe('snow')
    preferences(4,'summer','rain',false)
    expect(last().forecast.from).toBe('rain')
    expect(last().forecast.to).toBe('rain')
  })
})
