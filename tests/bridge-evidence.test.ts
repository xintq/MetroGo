import {describe,expect,test} from 'bun:test'
import {join} from 'node:path'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {Train} from '../src/game/train'
import {byId,fullTrip} from '../src/game/network'
import {Track,trackStructure} from '../src/world/track'
import {regularPier} from '../src/world/viaduct'
import {stationForLine,type SurfaceSite} from '../src/world/overground'
import {Fleet} from '../src/game/fleet'
import {practiceFleet} from '../src/game/practice'
import {crossings,riverFrame} from '../src/world/river-city'

const root=process.env.METRO_DIR??'public/api'
function directions(id:string){
  const trip=fullTrip(id)
  return [new Track(new Train('T01',trip)),new Track(new Train('T02',{...trip,from:trip.to,to:0}))]
}

describe('高架、填方及路堑的相邻断面',()=>{
  test('向家岗至龙凤溪只在两洞之间沿露天路堑行驶，前后的高架都保留',()=>{
    const tracks=directions('cq6')
    for(const [from,to] of [[23,24],[24,23]]){
      tracks.push(new Track(new Train('T01',{lineId:'cq6',from,to,skip:[]})))
    }
    for(const t of tracks){
      for(const opposite of [false,true]){
        for(const [s,kind] of [[46600,'elevated'],[47108.39,'tunnel'],[47108.4,'ground'],
          [47230.29,'ground'],[47230.3,'tunnel'],[52118,'elevated']] as const){
          expect(t.environment(t.distanceAt(s),opposite)).toBe(kind)
        }
        for(let meter=47108.5;meter<47230;meter++){
          const d=t.distanceAt(meter)
          expect(t.cutting(d,opposite)).toEqual([47108.4,47230.3])
          expect(t.sheltered(d)).toBeFalse()
          expect(regularPier(t,d)).toBeFalse()
          expect(t.frame(d,opposite).y).toBeLessThan(305)
        }
      }
    }
  })

  test('大坪和郑家院子从隧道经低位梁上桥，反向仍在同一桩号下桥',()=>{
    for(const [id,a,b] of [['cq2',8217.9,8334],['cq3',32288.7,32474]] as const){
      for(const t of directions(id)){
        for(const opposite of [false,true]){
          expect(t.environment(t.distanceAt(a-.01),opposite)).toBe('tunnel')
          expect(t.environment(t.distanceAt(b+.01),opposite)).toBe('elevated')
          for(let at=a+.1;at<b;at++){
            const d=t.distanceAt(at)
            if(t.environment(d,opposite)!=='ground' || !t.cutting(d,opposite) || regularPier(t,d)){
              throw Error(id+' 低位梁和架空段混淆 '+at)
            }
          }
        }
      }
    }
  })
  test('悦港大道跨溪桥、丛岩寺及鹅公岩大桥东端的顶棚挡雨，经过时仍按高架行驶',()=>{
    for(const [id,a,b] of [['cq5',1529,1644.5],['cq9',37871,38741],['cqloop',34272,34577]] as const){
      for(const t of directions(id)){
        for(let at=a+.5;at<b;at++){
          const d=t.distanceAt(at)
          if(!t.sheltered(d) || !t.canopy(d,true) || t.environment(d)!=='elevated'){
            throw Error(id+' 顶棚遮雨或桥面断开 '+at)
          }
        }
        expect(t.canopy(t.distanceAt(a-.5))).toBeFalse()
        expect(t.canopy(t.distanceAt(b+.5))).toBeFalse()
      }
    }
  })
  test('海峡路的封闭侧站台以两端敞口路堑连接隧道',()=>{
    for(const track of directions('cqloop')){
      const hall=track.stops.find(s=>s.name==='海峡路')!
      expect(hall.enclosedHall && hall.right && hall.type==='ground').toBeTrue()
      for(const s of [33512,33580,33636,33731,33874,33956]){
        const d=track.distanceAt(s)
        expect(track.environment(d)).toBe('ground')
        expect(regularPier(track,d)).toBeFalse()
        expect(track.sheltered(d)).toBe(s===33731)
        expect(!!track.cutting(d)).toBe(s!==33731)
      }
      for(const s of [33499,33540,33963]){
        expect(track.environment(track.distanceAt(s))).toBe('tunnel')
      }
    }
  })
  test('地面单轨站、覆顶高架和明挖隧道各自保留其上下关系',()=>{
    for(const [id,lo,hi] of [['cq3',37135.2,37601],['cq9',17852.4,17990],['cq15',47087,47555],
      ['cqjt',7726.3,8256]] as const){
      for(const t of directions(id)){
        for(let x=lo+.25;x<hi;x+=1){
          const d=t.distanceAt(x)
          if(t.environment(d)!=='ground' || regularPier(t,d))throw Error(id+' 路堤或路堑中出现桥墩 '+x)
        }
        expect(t.environment(t.distanceAt(hi+.25))).toBe('elevated')
      }
    }
    for(const [id,s] of [['cqloop',30632],['cqgb',10610],['cq9',7530],['cqjt',8326],['cq3b',2032]] as const){
      for(const t of directions(id)){
        const d=t.distanceAt(s)
        expect(t.sheltered(d)).toBeTrue()
        expect(t.environment(d)).toBe('elevated')
      }
    }
    expect(trackStructure('cq4',33043.8)).toBe('tunnel')
    for(const t of directions('cq9')){
      for(const s of [39322.5,39351])expect(t.environment(t.distanceAt(s))).toBe('tunnel')
      expect(t.environment(t.distanceAt(39390))).toBe('elevated')
    }
    const [out,back]=directions('cq9')
    expect(out.canopy(out.distanceAt(39390))).toBeTrue()
    expect(back.canopy(back.distanceAt(39390))).toBeFalse()
    expect(back.canopy(back.distanceAt(39390),true)).toBeTrue()
  })
  test('换乘站鸟瞰跟随所选线路，切换不改动共享地块',()=>{
    for(const [point,id] of [[492,'cq10'],[493,'cq3'],[524,'cqloop'],[613,'cqjt']] as const){
      const site=JSON.parse(gunzipSync(readFileSync(join(root,'places',point+'.gz'))).toString()) as SurfaceSite
      const original=site.rail
      const snapshot=JSON.stringify(site)
      const selected=stationForLine(site,id)
      expect(selected.rail?.line).toBe(id)
      expect(byId[id].stations[selected.rail!.station].type).toBe('elevated')
      expect(site.rail).toBe(original)
      if(JSON.stringify(site)!==snapshot)throw Error('地块对象被篡改 '+point)
    }
  })
  test('全部跨河桥主跨和塔位双向一致，包含悬索、双层公轨、单塔斜拉及路轨并排',()=>{
    expect(Object.values(crossings).flat().length).toBe(19)
    for(const [id,bridges] of Object.entries(crossings)){
      const [out,back]=directions(id)
      for(const bridge of bridges){
        expect(bridge.supports).toContain(bridge.main[0])
        expect(bridge.supports).toContain(bridge.main[1])
        for(const at of bridge.supports){
          const a=riverFrame(out,at),b=riverFrame(back,at)
          expect(a.local(1,0,1).distanceTo(b.local(1,0,1))).toBeLessThan(.003)
        }
      }
    }
    const suspension=crossings.cqloop.find(bridge=>bridge.design==='suspension')!
    expect(suspension.main[1]-suspension.main[0]).toBe(600)
    expect(crossings.cqloop[0].design).toBe('cable')
    expect(crossings.cq15[0].splitRoad).toBeTrue()
    expect(crossings.cq18[1].sideDeck).toBeDefined()
    expect(crossings.cq6[1].singleTower).toBeTrue()
  })
  test('跨铁路和跨水入口都能双向驶近，贴着站台端头的交叉提前一站发车',()=>{
    const source=JSON.parse(readFileSync(join(root,'bridge-guide.json'),'utf8')) as {
      lines:{id:string;sections:{sights?:{kind:string;at:number}[]}[]}[]
    }
    const original=new Fleet()
    const saved=original.serialize()
    const early=[]
    let rail=0,river=0,divided=0
    for(const {id,sections} of source.lines)for(const [i,row] of sections.entries()){
      for(const {at,kind} of row.sights??[]){
        const crossing=kind==='跨铁路'
        for(const [from,to] of [[i,i+1],[i+1,i]]){
          const trip={lineId:id,from,to,skip:[]}
          const drive=practiceFleet('section',original.options,trip,crossing?undefined:at,undefined,crossing?at:undefined)
          const t=new Track(drive.active)
          const entry=t.distanceAt(at+.5)
          expect(t.environment(entry)).toBe('elevated')
          expect(drive.options.camera).toBe('outside')
          expect(drive.active.state.auto).toBeTrue()
          expect(entry-drive.active.state.position).toBeGreaterThan(24)
          expect(entry-drive.active.state.position).toBeLessThan(160)
          if(from!==drive.active.state.trip.from)early.push([id,from,drive.active.state.trip.from])
          if(crossing)rail++
          else if(kind==='分幅高架')divided++
          else river++
        }
      }
    }
    expect([rail,river,divided]).toEqual([28,128,10])
    expect(early).toEqual([['cq3',18,17],['cq10',6,7]])
    expect(original.serialize()).toBe(saved)
  })
})
