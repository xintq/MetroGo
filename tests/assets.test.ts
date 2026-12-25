import {describe,test,expect} from 'bun:test'
import {gunzipSync} from 'node:zlib'
import {catalog} from '../src/audio/catalog'
import {doorCue} from '../src/audio/doors'
import {lines,fullTrip} from '../src/game/network'
import {Train,advance,DWELL_SECONDS} from '../src/game/train'
import {rideFor,rideSample,rides,seasonalRides} from '../src/game/recordings'
import {areaOf,photoPositions,alongViews,railImage} from '../src/world/street-data'
import welcomes from '../src/audio/welcome-cues.json'
import originals from '../src/audio/traction-cues.json'
import {streetImage} from '../src/world/street-projection'
import {Fleet} from '../src/game/fleet'

function media(name:string) {
  return Bun.file(new URL('../public/'+name,import.meta.url))
}

describe('本地声音与实拍',()=>{
  test('每一站均有下一站和到站两段广播，大连 1 号线另有经典版',async()=>{
    let count=0
    for(const line of lines){
      for(const key of line.id==='dl1'?['dl1','dl1classic']:[line.id]){
        const source=catalog[key]
        expect(await media('audio/'+key+'.mp3').exists()).toBeTrue()
        for(const i of line.stations.keys()){
          for(const cue of [source.arrival[i],source.next[i]]) {
            expect(cue[0]).toBeGreaterThanOrEqual(0)
            expect(cue[1]).toBeGreaterThan(.1)
            count++
          }
        }
      }
    }
    expect(count).toBe(1732)
  })
  test('每条线路分别采用自己实录的提示、开门和落锁时间，录音不同步时禁止牵引',async()=>{
    const source=await media('api/door-sources.json').json()
    const starts=new Set<number>()
    for(const line of lines) {
      const f=new Fleet()
      f.assign(fullTrip(line.id))
      let t=f.active
      for(const action of ['open','close'] as const) {
        const cue=doorCue(line.id,action)
        starts.add(cue.offset)
        expect(cue.seconds-cue.lead).toBeGreaterThan(1.6)
        const clip=source[line.id][action]
        expect(clip.end-clip.start).toBeCloseTo(cue.seconds,2)
        expect(clip.id.startsWith('BV')).toBeTrue()
        expect(t.toggleDoor()).toBe('')
        advance(t,cue.lead*.5)
        expect(t.state.door).toBe(action==='open'?0:1)
        expect(t.setPower(4)).toContain('关门')
        if(action==='open'){
          t=Fleet.restore(f.serialize()).active
          expect(t.state.doorDelay).toBeCloseTo(cue.lead*.5)
        }
        advance(t,cue.seconds-cue.lead*.5-.05)
        expect(t.state.door).toBeGreaterThan(0)
        expect(t.state.door).toBeLessThan(1)
        advance(t,.09)
        if(action==='open')advance(t,DWELL_SECONDS+.05)
      }
      expect(t.doorLocked).toBeFalse()
      expect(t.setPower(4)).toBe('')
    }
    expect(starts.size).toBe(78)
    expect(source.dl1.close.id).toBe('BV17NxVzmEh5')
    expect(source.dl1.open.id).toBe('BV1syeMeyEy7')
  })
  test('78 个始发方向和全部线路的实录驾驶声有可追溯的分段时码',async()=>{
    const voice=await media('api/welcome-sources.json').json()
    const motor=await media('api/traction-sources.json').json()
    const sourcePattern=/^BV[0-9A-Za-z]{10}(?:_p\d+)?$/
    expect(await media('audio/welcome.mp3').exists()).toBeTrue()
    const spans:number[][]=[]
    let samples=0
    for(const line of lines){
      for(const sign of ['+','-']){
        const key=(line.id+sign) as keyof typeof welcomes
        const [start,duration,short]=welcomes[key]
        expect(voice[key].video).toMatch(sourcePattern)
        expect(voice[key].toSecond-voice[key].fromSecond).toBeCloseTo(duration,3)
        expect(duration).toBeGreaterThan(1)
        expect(short).toBeGreaterThanOrEqual(0)
        expect(short).toBeLessThanOrEqual(duration+.0001)
        spans.push([start,start+duration])
      }
      const clips=originals[line.id as keyof typeof originals]
      expect((await media('audio/traction/'+line.id+'.mp3').stat()).size).toBeGreaterThan(100000)
      expect(clips.Power).toBeDefined()
      expect(clips.Brake).toBeDefined()
      let previous=0
      for(const [name,[start,duration]] of Object.entries(clips)){
        const recording=motor[line.id][name]
        expect(recording.id).toMatch(sourcePattern)
        expect(start).toBeGreaterThan(previous)
        expect(duration).toBeGreaterThan(3)
        const overlap=(name==='Cruise' || name==='Slow') ? .72 : 0
        expect(recording.end-recording.start-overlap).toBeCloseTo(duration,4)
        previous=start+duration
        samples++
      }
    }
    spans.sort((a,b)=>a[0]-b[0])
    expect(spans).toHaveLength(78)
    for(let i=1;i<spans.length;i++)expect(spans[i][0]).toBeGreaterThan(spans[i-1][1])
    expect(samples).toBe(100)
  })
  test('大连 12 号线逆向随季节选择原片，短线和越站仍按原始车站定位',async()=>{
    const trip={lineId:'dl12',from:6,to:2,skip:[3,4]}
    const train=new Train('DL1201',trip)
    const used=new Set<string>()
    for(const season of ['spring','summer','autumn','winter'] as const){
      const ride=rideFor(train,season)!
      expect(ride.id).toBe(season==='winter'?'dl12-hekou':season==='spring'?'dl12-hekou-spring':'dl12-hekou-summer')
      expect(await media('rides/'+ride.id+'.mp4').exists()).toBeTrue()
      used.add(ride.id)
      let last=-1
      train.state.current=0
      for(let d=0;d<=train.end.distance;d+=21){
        while(!train.last && train.next.distance<=d)train.state.current=train.nextIndex
        const sample=rideSample(train,ride,d)
        if(sample.seconds<last || !Number.isFinite(sample.seconds) || sample.index<1 || sample.index>4){
          throw Error(season+' '+d+' 米，原片定位错误')
        }
        last=sample.seconds
      }
    }
    expect(used.size).toBe(3)
  })
  test('实拍区间按方向覆盖每座站，时码递增且不会溢出',async()=>{
    let count=0
    for(const line of lines)for(const backwards of [false,true]){
      const trip=fullTrip(line.id)
      if(backwards)[trip.from,trip.to]=[trip.to,trip.from]
      const train=new Train('DL1201',trip)
      const video=rideFor(train)
      if(!video)continue
      count++
      expect((await media('rides/'+video.id+'.mp4').stat()).size).toBeGreaterThan(10_000_000)
      expect(video.clips.length).toBe(train.stops.length-1)
      let last=0
      for(const [index,stop] of train.stops.entries()){
        train.state.current=index
        const current=rideSample(train,video,stop.distance)
        expect(current.seconds).toBeGreaterThan(last)
        expect(current.index).toBeLessThan(video.clips.length)
        last=current.seconds
      }
    }
    expect(count).toBe(Object.keys(rides).length)
    const expected=[...Object.values(rides),...Object.values(seasonalRides)].map(video=>video!.id)
    const published=await media('api/rides.json').json() as string[]
    expect(published.sort()).toEqual(expected.sort())
  })
  test('街口原片等灯时段不占用行车时间，截短区间和越站的定位仍然递增',()=>{
    let jumps=0
    for(const id of ['dl201','dl202','cq2','cq3'])for(const reverse of [false,true]){
      if(id==='cq3' && reverse)continue
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const train=new Train('DL20101',trip)
      const ride=rideFor(train)!
      let previous=0
      for(const [index,[a,b]] of ride.clips.entries()){
        expect(a).toBeGreaterThanOrEqual(previous)
        const cuts=ride.waits?.[index]??[]
        previous=a
        for(const [lo,hi] of cuts){
          expect(lo).toBeGreaterThan(previous)
          expect(hi).toBeGreaterThan(lo)
          previous=hi
          jumps++
        }
        expect(b).toBeGreaterThan(previous)
        previous=b
      }
      trip.from+=reverse?-1:1
      trip.to+=reverse?1:-1
      trip.skip=[3,6]
      const short=new Train('DL20102',trip)
      previous=0
      for(let d=0;d<short.end.distance;d+=3.5){
        while(!short.last && short.next.distance<=d)short.state.current=short.nextIndex
        const {index,seconds,slope}=rideSample(short,ride,d)
        const time=seconds+ride.offset
        if(!Number.isFinite(slope) || seconds<previous || ride.waits?.[index]?.some(([lo,hi])=>lo<=time && time<hi)){
          throw Error(ride.id+' 在 '+d+' 米的定位异常')
        }
        previous=seconds
      }
    }
    expect(jumps).toBeGreaterThan(45)
  })
})

describe('车站与周边',()=>{
  test('高架侧窗实拍的截取时刻和近似里程落在同一区间，全景入口仍保留',async()=>{
    const line=lines.find(item=>item.id==='sy3')!
    const photos=alongViews(line.id)
    const ride=rides['sy3+']
    const names=[]
    let previous=-1
    for(const shot of photos){
      expect(shot.at).toBeGreaterThan(previous)
      previous=shot.at
      if(!('seconds' in shot))continue
      const [from,to]=ride.clips[shot.from]
      expect(shot.seconds).toBeGreaterThan(from)
      expect(shot.seconds).toBeLessThan(to)
      expect(shot.at).toBeGreaterThan(line.stations[shot.from].at)
      expect(shot.at).toBeLessThan(line.stations[shot.from+1].at)
      const nearest=line.stations.reduce((a,b)=>Math.abs(a.at-shot.at)<Math.abs(b.at-shot.at)?a:b)
      names.push(nearest.name)
      expect((await media(railImage(shot).slice(1)).stat()).size).toBeGreaterThan(10000)
    }
    expect(names).toEqual(['李达','铁西汽车工厂','马贝','中德大街','宁官'])
    expect(photos.length).toBe(photoPositions(line.id).length+5)
  })
  test('沿线全景有方向、里程和拍摄年月，全部可独立环视',async()=>{
    let count=0
    for(const line of lines){
      let last=-1
      for(const camera of photoPositions(line.id)){
        expect(await media(streetImage(camera.id).slice(1)).exists()).toBeTrue()
        expect(Number.isFinite(camera.track)).toBeTrue()
        expect(camera.at).toBeGreaterThanOrEqual(last)
        expect(camera.date).toMatch(/^20\d{6}$/)
        last=camera.at
        count++
      }
    }
    expect(count).toBe(62)
    expect(photoPositions('cq3').map(s=>s.road)).toEqual(['新溉大道','碧津往机场'])
    expect(photoPositions('cq9')[0].road).toBe('悦港大道')
    const crossing=photoPositions('dl13').find(camera=>camera.road==='钓五线')
    expect(crossing?.at).toBe(22358)
    expect(crossing?.facing).toBeCloseTo(-32.78,1)
    expect(photoPositions('dl12')).toHaveLength(33)
  })
  test('737 处地形、681 处实拍全景和 56 张补充照片均可本地读取',async()=>{
    const used=new Set<number>()
    let scenery=0,interior=0,exterior=0
    const terrain=new Set<string>()
    for(const line of lines)for(const station of line.stations) {
      const area=areaOf(line,station)
      if(used.has(area.point))continue
      used.add(area.point)
      const site=JSON.parse(gunzipSync(await media('api/places/'+area.point+'.gz').bytes()).toString())
      for(const key of Object.keys(site.tiles))terrain.add(key)
      if(area.pano) {
        scenery++
        expect(await media(streetImage(area.pano.id).slice(1)).exists()).toBeTrue()
      } else {
        expect(area.still?.name).toBe(station.name)
        if(area.still?.kind==='interior')interior++
        if(area.still?.kind==='exterior')exterior++
        expect(await media('world/station-photos/'+area.point+'.webp').exists()).toBeTrue()
      }
    }
    for(const key of terrain){
      const [,x,y]=key.split('-').map(Number)
      expect(await media('world/places/'+key+'.jpg').exists()).toBeTrue()
      expect(await media(`api/cover/${x>>2}-${y>>2}.gz`).exists()).toBeTrue()
    }
    expect([used.size,scenery,exterior,interior]).toEqual([737,681,47,9])
  },60000)
})
