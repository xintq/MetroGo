import {describe,expect,test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {fullTrip,byId} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,trackStructure} from '../src/world/track'
import {TrackClearance} from '../src/world/clearance'
import {bishanCut,islandWidth,pairedViews,skewEnds,staggeredTunnels} from '../src/world/paired-track'
import {dalianCrossings} from '../src/world/short-bridges'
import {dataset} from '../src/data/service'
import {practiceFleet} from '../src/game/practice'
import {Fleet} from '../src/game/fleet'
import {doorCenters} from '../src/world/vehicle-layout'

function pair(id:string){
  const route=fullTrip(id)
  return [new Track(new Train('T01',route)),new Track(new Train('T02',{...route,from:route.to,to:0}))]
}

describe('按物理股道而非当前行车方向定位高架',()=>{
  test('璧铜线从科创新城出发，压在同一桥头时与全程返程一致',()=>{
    const full=pair('cqbt')[1]
    const local=new Track(new Train('T03',{lineId:'cqbt',from:5,to:3,skip:[4]}))
    for(const [track,d] of [[full,21117.5],[local,13948.5]] as const){
      expect(track.chainage(d)).toBe(15457.1)
      expect(track.environment(d-.001)).toBe('elevated')
      expect(track.environment(d)).toBe('elevated')
      expect(track.environment(d+.001)).toBe('ground')
    }
  })

  test('从任一站出发，桥台、洞口、路堑、顶棚边界可精确往返换算',async ()=>{
    type Profile={sections:[number,number][];cuttings?:[number,number][];canopies?:[number,number][]}
    const data=await dataset<Record<string,Profile>>('tracks')
    let checks=0
    for(const [id,p] of Object.entries(data)){
      const ends=new Set([
        ...p.sections.slice(1).map(s=>s[0]),...(p.cuttings??[]).flat(),...(p.canopies??[]).flat(),
        ...(skewEnds[id]??[]).flatMap(end=>[end.back,end.forward]),
        ...(staggeredTunnels[id]??[]).flatMap(end=>[end.back,end.first]),
        ...(id==='cqbt'?bishanCut:[]),
        ...(id==='dl13'?dalianCrossings.flatMap(x=>[x.from,x.to]):[]),
      ])
      if(!ends.size)continue
      for(const full of pair(id)){
        const to=full.stops.at(-1)!.index
        for(const {index:from} of full.stops.slice(0,-1)){
          const route=new Track(new Train('T01',{lineId:id,from,to,skip:[]}))
          for(const at of ends){
            const d=route.distanceAt(at)
            if(d<0 || d>route.length)continue
            expect(route.chainage(d)).toBe(at)
            for(const delta of [-.001,0,.001]){
              const s=at+delta
              const a=route.distanceAt(s),b=full.distanceAt(s)
              expect(route.chainage(a)).toBeCloseTo(s,8)
              for(const opposite of [false,true]){
                expect(route.environment(a,opposite)).toBe(full.environment(b,opposite))
                expect(route.canopy(a,opposite)).toBe(full.canopy(b,opposite))
              }
            }
            checks++
          }
        }
      }
    }
    expect(checks).toBe(7151)
  })

  test('78 个运营关系分别投影，返程大间距段和电车街缺少的关系成员都有依据',()=>{
    const file=join(import.meta.dir,'../scripts/geo/bridge-directions.json.gz')
    const data=JSON.parse(gunzipSync(readFileSync(file)).toString())
    expect(Object.keys(data).sort()).toEqual(Object.keys(byId).sort())
    const seen=new Set()
    for(const id of Object.keys(data)){
      expect(data[id]).toHaveLength(2)
      for(const row of data[id]){
        seen.add(row.relation)
        expect(row.projected).toBe(row.length)
        expect(row.matched).toBeLessThanOrEqual(row.projected)
      }
    }
    expect(seen.size).toBe(78)
    expect(data.dl201[1].supplemental).toEqual([1206241363])
    expect(data.dl202.map((v:{spans:unknown[]})=>v.spans.length)).toEqual([6,5])
    expect(data.cqbt[1].structures).toContainEqual([1496754691,1266.26,1375.58,'cutting'])
  })
  test('两线分开后、进入不同洞口时，换向或单独发车不会移动轨道',()=>{
    for(const [id,start,end,index] of [['cq18',3160,4490,1],['cqbt',0,1760,0]] as const){
      const [a,b]=pair(id)
      const route={lineId:id,from:index+1,to:index,skip:[]}
      const short=new Track(new Train('T03',route))
      let widest=0,worst=0
      for(let s=start;s<end;s+=.5){
        const d=a.distanceAt(s)
        widest=Math.max(widest,a.gap(d))
        for(const track of [b,short]){
          const r=track.distanceAt(s)
          for(const opposite of [false,true]){
            if(track.environment(r,opposite)!==a.environment(d,!opposite))throw Error(id+' 结构漂移 '+s)
            const f=a.frame(d,!opposite),g=track.frame(r,opposite)
            worst=Math.max(worst,Math.hypot(f.x-g.x,f.z-g.z,f.y-g.y))
            if(Math.cos(f.yaw-g.yaw)>-.99999)throw Error(id+' 切线不一致 '+s)
          }
        }
      }
      expect(widest).toBeCloseTo(id==='cq18'?41.34:72.51,2)
      expect(worst).toBeLessThan(.001)
    }
  })
  test('金鳌山双岛站台与两洞之间的山体各自保留净空',()=>{
    for(const track of pair('cq18')){
      const s=track.distanceAt(3600)
      const clear=new TrackClearance(track)
      clear.align(s)
      const a=track.frame(s),b=track.frame(s,true)
      for(const f of [a,b])expect(clear.excludes(f.x,f.y+3,f.z)).toBeTrue()
      expect(clear.excludes((a.x+b.x)*.5,a.y+3,(a.z+b.z)*.5)).toBeFalse()
      clear.dispose()
      const stop=track.stops.find(s=>s.name==='金鳌山')!
      expect(track.gap(stop.distance)).toBeCloseTo(36.44,2)
      expect(track.gap(stop.distance)-2*(islandWidth+1.57)).toBeGreaterThan(8)
      const nose=track.platformFrame(stop)
      for(let i=0;i<track.line.cars;i++){
        const car=track.frame(track.carCenter(stop.distance,i))
        for(const door of doorCenters(track.line,i)){
          const mark=nose.local(0,1.08,(i+.5)*track.carLength+door)
          expect(car.local(0,1.08,door).distanceTo(mark)).toBeLessThan(.01)
        }
      }
    }
    expect(trackStructure('cq18',3610)).toBe('tunnel')
    expect(trackStructure('cq18',3610,true)).toBe('elevated')
  })
  test('返程列车沿实际曲线排布，控制车间间距误差',()=>{
    for(const [id,start,end] of [['cq18',3200,4500],['cqbt',0,2000]] as const){
      const [,track]=pair(id)
      let error=0
      for(let s=start;s<end;s++){
        const d=track.distanceAt(s)
        let previous=track.frame(track.carCenter(d,0))
        for(let i=1;i<track.line.cars;i++){
          const next=track.frame(track.carCenter(d,i))
          const distance=Math.hypot(next.x-previous.x,next.y-previous.y,next.z-previous.z)
          error=Math.max(error,Math.abs(distance-track.carLength))
          previous=next
        }
      }
      expect(error).toBeLessThan(.012)
    }
  })
  test('铁山至旅顺新港和李达出站按实际轨长排车，整线和站间试驾在换块时均连续',()=>{
    for(const [id,index,from,to] of [['dl12',6,38100,38900],['sy3',0,800,1400],['dl202',10,6210,6840]] as const){
      for(const [side,full] of pair(id).entries()){
        const trip={lineId:id,from:index+side,to:index+1-side,skip:[]}
        const section=new Track(new Train('T03',trip))
        let worst=0,offset=0
        for(let meter=from;meter<=to;meter++){
          for(const opposing of [false,true]){
            let previous
            for(let i=0;i<full.line.cars;i++){
              const a=full.frame(full.carCenter(full.distanceAt(meter),i,opposing),opposing)
              const b=section.frame(section.carCenter(section.distanceAt(meter),i,opposing),opposing)
              if(previous){
                const gap=Math.hypot(a.x-previous.x,a.y-previous.y,a.z-previous.z)
                worst=Math.max(worst,Math.abs(gap-full.carLength))
              }
              offset=Math.max(offset,Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z))
              previous=a
            }
          }
        }
        expect(worst).toBeLessThan(.02)
        expect(offset).toBeLessThan(.001)
      }
    }
  })
  test('各地表线路以停稳时的首尾车厢对齐站台和屏蔽门',()=>{
    let stops=0,doors=0,longitudinal=0,side=0,rise=0
    for(const line of Object.values(byId)){
      if(line.stations.every(s=>s.type==='tunnel'))continue
      for(const track of pair(line.id))for(const stop of track.stops){
        const f=track.platformFrame(stop)
        const sin=Math.sin(f.yaw),cos=Math.cos(f.yaw)
        for(let i=0;i<line.cars;i++){
          const car=track.frame(track.carCenter(stop.distance,i))
          for(const door of doorCenters(line,i)){
            const edge=car.local(0,0,door)
            const dx=edge.x-f.x,dz=edge.z-f.z
            const localZ=dx*sin+dz*cos
            const along=localZ*Math.cos(f.pitch)-(edge.y-f.y)*Math.sin(f.pitch)
            longitudinal=Math.max(longitudinal,Math.abs(along-(i+.5)*track.carLength-door))
            side=Math.max(side,Math.abs(dx*cos-dz*sin))
            rise=Math.max(rise,Math.abs(localZ*Math.sin(f.pitch)+(edge.y-f.y)*Math.cos(f.pitch)))
            doors++
          }
        }
        stops++
      }
    }
    expect(stops).toBe(1018)
    expect(doors).toBe(20276)
    expect(longitudinal).toBeLessThan(.01)
    expect(side).toBeLessThan(.03)
    expect(rise).toBeLessThan(.03)
  })
  test('路堑、斜交梁和错位洞口的分界只影响对应的一股',()=>{
    for(const [line,at,first,back] of [
      ['cqbt',1320,'elevated','ground'],['cqbt',1570,'ground','elevated'],
      ['cqbt',14020,'ground','elevated'],['dl13',26301,'ground','elevated'],
      ['dl13',26349,'elevated','ground'],['qd11',43710,'ground','elevated'],
      ['cq6',11740,'elevated','tunnel'],['cq6',38788,'elevated','tunnel'],
      ['cqloop',19700,'elevated','tunnel'],
    ] as const){
      const [a,b]=pair(line)
      for(const [track,right,left] of [[a,first,back],[b,back,first]] as const){
        const d=track.distanceAt(at)
        expect(track.environment(d)).toBe(right)
        expect(track.environment(d,true)).toBe(left)
      }
    }
  })
  test('核查页按对应股道标注真实的桥头边界差，前后半米的整线和站间判定一致',()=>{
    interface Head {back:boolean;marked:number;modeled:number}
    interface Section {start:number;end:number;heads?:Head[]}
    const root=process.env.METRO_DIR??'public/api'
    const guide=JSON.parse(readFileSync(join(root,'bridge-guide.json'),'utf8')) as {lines:{id:string;sections:Section[]}[]}
    const counts=[0,0],meters=[0,0]
    let segments=0
    for(const {id,sections} of guide.lines){
      const tracks=pair(id)
      for(const [index,s] of sections.entries()){
        if(!s.heads)continue
        segments++
        for(const {marked,modeled,back} of s.heads){
          const direction=Number(back)
          counts[direction]++
          const difference=Math.abs(modeled-marked)
          expect(difference).toBeGreaterThan(0)
          expect(difference).toBeLessThanOrEqual(4)
          meters[direction]+=difference
          const local=new Track(new Train('T03',{lineId:id,from:index+direction,to:index+1-direction,skip:[]}))
          for(const m of [modeled-.5,modeled+.5]){
            expect(m).toBeGreaterThanOrEqual(s.start)
            expect(m).toBeLessThan(s.end)
            const full=tracks[direction]
            const kind=full.environment(full.distanceAt(m))
            expect(local.environment(local.distanceAt(m))).toBe(kind)
            expect(kind==='elevated').toBe(marked<modeled?m>modeled:m<modeled)
          }
        }
      }
    }
    expect(counts).toEqual([27,62])
    expect(meters).toEqual([30,76])
    expect(segments).toBe(43)
  })
  test('五个观察点按两个方向试驾，并只在有差异的区间另列返程',()=>{
    const root=process.env.METRO_DIR??'public/api'
    const guide=JSON.parse(readFileSync(join(root,'bridge-guide.json'),'utf8'))
    const fleet=new Fleet()
    let shown=0
    for(const view of pairedViews){
      const line=guide.lines.find((l:{id:string})=>l.id===view.id)
      const i=line.sections.findIndex((s:{start:number;end:number})=>s.start<=view.at && view.at<s.end)
      expect(line.sections[i].sights.some((s:{at:number})=>s.at===view.at)).toBeTrue()
      for(const [from,to] of [[i,i+1],[i+1,i]]){
        const drive=practiceFleet('section',fleet.options,{lineId:view.id,from,to,skip:[]},view.at)
        expect(drive.options.camera).toBe('outside')
        expect(drive.active.state.auto).toBeTrue()
        shown++
      }
    }
    expect(shown).toBe(10)
    expect(guide.total.differentSections).toBe(9)
    expect(guide.total.gameSpans).toBe(171)
    expect(guide.total.returnSpans).toBe(172)
  })
})
