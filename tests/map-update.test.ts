import {describe,expect,test} from 'bun:test'
import {InstancedMesh,Matrix4,Vector2,Vector3} from 'three'
import {Fleet} from '../src/game/fleet.ts'
import {lines,fullTrip} from '../src/game/network.ts'
import {practiceFleet,selectedSection} from '../src/game/practice.ts'
import {Train} from '../src/game/train.ts'
import {roofBands} from '../src/world/transport-hall.ts'
import {Track,trackStructure,surveyAt} from '../src/world/track.ts'
import {dalianCrossings,shortBridgeView} from '../src/world/short-bridges.ts'
import {pierPhase,regularPier} from '../src/world/viaduct.ts'
import {verifyBridgeRuns,verifyDeckBlocks} from '../scripts/observe-bridges'
import {BLOCK,buildRightOfWay,disposeRightOfWay} from '../src/world/infrastructure'
import {Materials} from '../src/world/primitives'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {screenSide,runningSign} from '../src/world/tram-bridge.ts'
import {cityAvenue,tramSections} from '../src/world/tram-avenue.ts'

describe('四城站间试驾和站区浏览',()=>{
  test('805 个站间区间允许独立双向发车，不写原存档',()=>{
    const original=new Fleet()
    const old=original.serialize()
    let count=0
    for(const line of lines)for(let i=1;i<line.stations.length;i++){
      for(const [a,b] of [[i-1,i],[i,i-1]]){
        const params=new URLSearchParams({line:line.id,from:String(a),to:String(b)})
        const route=selectedSection(params)!
        const drive=practiceFleet('section',original.options,route)
        expect(drive.trains.length).toBe(1)
        expect(drive.active.state.auto).toBe(true)
        expect(drive.active.current.name).toBe(line.stations[a].name)
        expect(drive.active.next.name).toBe(line.stations[b].name)
        expect(Fleet.restore(drive.serialize()).active.state.trip).toEqual(route)
        count++
      }
    }
    expect(count).toBe(1610)
    expect(original.serialize()).toBe(old)
    for(const query of ['line=dl3&from=1&to=10','line=cq2&from=1','line=dl3&from=-1&to=0',
      'line=bad&from=1&to=0','line=dl202&from=18&to=19','line=qd1&from=5&to=5']){
      expect(selectedSection(new URLSearchParams(query))).toBeUndefined()
    }
  })
  test('北九水在进站前 400 米自动驾驶，鸟瞰则停在指定站',()=>{
    const fleet=new Fleet()
    const run=practiceFleet('beijiushui',fleet.options)
    expect(run.active.next.name).toBe('北九水')
    expect(run.active.remaining).toBe(400)
    expect(run.active.speedKmh).toBeCloseTo(60)
    for(const [mode,station] of [['beijiushui-map','北九水'],['zaoshanlu','枣山路'],['tianlilu','天梨路'],['shapingba','沙坪坝']] as const){
      const trip=practiceFleet(mode,fleet.options)
      expect(trip.options.camera).toBe('street')
      expect(trip.active.current.name).toBe(station)
      expect(trip.active.state.position).toBe(0)
      expect(trip.active.state.auto).toBe(false)
    }
  })
  test('屋顶板缝和玻璃采光带不能越过 L 形缺口或横条中间的凹口',()=>{
    const points=[[0,0],[12,0],[12,4],[5,4],[5,4.2],[11,4.2],[11,7],[0,7]].map(([x,y])=>new Vector2(x,y))
    expect(roofBands(points,3,.4)).toEqual([[0,12]])
    expect(roofBands(points,4.4,.54)).toEqual([[0,5]])
    expect(roofBands(points,5.1,.54)).toEqual([[0,11]])
    expect(roofBands(points,.08,.54)).toEqual([])
  })
  test('车站缓冲区不截掉相邻桥跨，碧津往机场的主线保持在隧道内',()=>{
    for(const [id,at] of [['dl13',29083],['cqbt',5133],['cqbt',23932],['cqbt',29366],['cq9',39452]] as const){
      const track=new Track(new Train('T01',fullTrip(id)))
      expect(track.environment(at-track.trainLength*.5)).toBe('elevated')
    }
    expect(trackStructure('cq3',53450)).toBe('tunnel')
  })
  test('金家街、华新街、四公里、海峡路、九龙园两端正反向结构分界完全重合',()=>{
    for(const [id,at] of [['dl3',6900],['cq3',26974],['cqloop',30632],['cqloop',33731],['cqjt',8326]] as const){
      const route=fullTrip(id)
      const forward=new Track(new Train('T01',route))
      const reverse=new Track(new Train('T02',{...route,from:route.to,to:0}))
      for(let s=at-145;s<=at+145;s+=.25){
        const left=forward.environment(forward.distanceAt(s))
        const right=reverse.environment(reverse.distanceAt(s))
        if(left!==right)throw Error(id+' '+s+' 米的桥头或洞口在返程时移动')
      }
    }
  })
  test('逐一从高架位置双向试驾，包括环线接头和需按站距换算的区间',()=>{
    const root=process.env.METRO_DIR??'public/api'
    const guide=JSON.parse(readFileSync(join(root,'bridge-guide.json'),'utf8')) as {
      lines:{id:string;sections:{portions:[number,number][];returnTrip?:{portions:[number,number][]}}[]}[]
    }
    const original=new Fleet()
    let count=0
    for(const {id,sections} of guide.lines){
      for(const [index,section] of sections.entries())for(const back of [false,true]){
        const segments=back && section.returnTrip?section.returnTrip.portions:section.portions
        for(const [a,b] of segments){
          expect(a).toBeGreaterThanOrEqual(surveyAt(id,index))
          expect(b).toBeLessThanOrEqual(surveyAt(id,index+1))
          const [from,to,at]=back?[index+1,index,b-1]:[index,index+1,a]
          const trip={lineId:id,from,to,skip:[]}
          const drive=practiceFleet('section',original.options,trip,at)
          const train=drive.active
          const track=new Track(train)
          const entry=track.distanceAt(at+.5)
          expect(track.environment(entry)).toBe('elevated')
          expect(drive.options.camera).toBe('outside')
          expect(train.state.auto).toBeTrue()
          expect(train.state.position).toBeGreaterThanOrEqual(0)
          expect(train.state.position).toBeLessThan(train.next.distance)
          expect(entry-train.state.position).toBeLessThan(160)
          expect(Fleet.restore(drive.serialize()).active.state.position).toBeCloseTo(train.state.position,5)
          count++
        }
      }
    }
    expect(count).toBe(663)
  })
  test('桥下穿行入口留出前窗观察距离，发车时在桥下的车次增加上一段进站',()=>{
    const root=process.env.METRO_DIR??'public/api'
    const guide=JSON.parse(readFileSync(join(root,'bridge-guide.json'),'utf8')) as {
      lines:{id:string;sections:{under:{name:string;from:number;to:number}[]}[]}[]
    }
    const original=new Fleet()
    let count=0
    for(const {id,sections} of guide.lines){
      for(const [index,section] of sections.entries())for(const stop of section.under){
        for(const [from,to,at] of [[index,index+1,stop.from],[index+1,index,stop.to]]){
          const trip={lineId:id,from,to,skip:[]}
          const drive=practiceFleet('section',original.options,trip,undefined,at)
          const train=drive.active
          const track=new Track(train)
          const entry=track.distanceAt(at+.5)
          const distance=entry-train.state.position
          expect(train.state.trip.to).toBe(to)
          expect(drive.options.camera).toBe('front')
          expect(track.environment(entry)).not.toBe('tunnel')
          expect(train.state.auto).toBeTrue()
          expect(train.state.position).toBeGreaterThanOrEqual(0)
          expect(train.state.position).toBeLessThan(train.next.distance)
          expect(distance).toBeGreaterThan(24)
          expect(distance).toBeLessThan(160)
          expect(Fleet.restore(drive.serialize()).active.state.position).toBeCloseTo(train.state.position,5)
          count++
        }
      }
    }
    expect(count).toBe(136)
  })
  test('从始发站和中途站往返时，钓五线和连鑫路短桥共用桥孔、机位和墙式墩',()=>{
    const full=fullTrip('dl13')
    const all=[full,{...full,from:full.to,to:0},{...full,from:7,to:8},{...full,from:8,to:7}]
    const tracks=all.map(trip=>new Track(new Train('T01',trip)))
    for(const span of dalianCrossings){
      const sample=tracks[0]
      const at=sample.distanceAt(span.at)
      const camera=shortBridgeView(sample,at)!
      const center=sample.frame(at).local(-2.25,0)
      for(const track of tracks){
        const d=track.distanceAt(span.at)
        const shot=shortBridgeView(track,d)!
        expect(track.environment(d)).toBe('elevated')
        expect(regularPier(track,d)).toBeFalse()
        expect(track.environment(track.distanceAt(span.from-.5))).toBe('ground')
        expect(track.environment(track.distanceAt(span.to+.5))).toBe('ground')
        expect(track.frame(d).local(-2.25,0).distanceTo(center)).toBeLessThan(.003)
        expect(shot.position.distanceTo(camera.position)).toBeLessThan(.02)
        const phase=pierPhase(track,28)
        const design=phase+Math.floor((d-phase)/28)*28
        expect((track.chainage(design)-2)%28).toBeCloseTo(0,5)
      }
    }
    expect(trackStructure('dl3',21920)).toBe('ground')
  })
  test('桥段实测若缺失、采样落在桥外或没有绘制帧，复核时应拒绝通过',()=>{
    const track=new Track(new Train('T01',fullTrip('dl3b')))
    const full={before:0,first:0,last:track.length,after:track.length,samples:20}
    const samples={snapshots:20,maxStep:5,runs:[full]}
    expect(verifyBridgeRuns(track,samples,'完整线路').spans.length).toBe(1)
    expect(()=>verifyBridgeRuns(track,{...samples,runs:[]},'缺桥')).toThrow()
    expect(()=>verifyBridgeRuns(track,{...samples,snapshots:0},'未绘制')).toThrow()
    expect(()=>verifyBridgeRuns(track,{...samples,runs:[{...full,after:5}]},'提前结束')).toThrow()
  })
  test('只有列车状态没有主相机的桥面提交时不能通过复核',()=>{
    const points=[{start:BLOCK-8,end:BLOCK+9}]
    const first={first:0,last:BLOCK,triangles:12,draws:17}
    const second={...first,last:BLOCK*2}
    const records={'block:0':first,['block:'+BLOCK]:second}
    expect(verifyDeckBlocks(points,records,'两块桥面')).toEqual({blocks:2,submissions:34})
    expect(()=>verifyDeckBlocks(points,{'block:0':first},'漏绘')).toThrow()
    expect(()=>verifyDeckBlocks(points,{...records,'block:0':{...first,last:0}},'过早隐藏')).toThrow()
  })
  test('双碑、海棠溪、四公里外弯两股车轮下方都有连续的桥面板和箱梁',()=>{
    const materials=new Materials()
    materials.surface=()=>materials.lit
    const size=new Vector3()
    const position=new Vector3()
    const curves:[string,number,number][]=[['cq1',22112,22136],['cqloop',28663,28689],['cqloop',30480,30529]]
    for(const [id,from,to] of curves)for(const reverse of [false,true]){
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const track=new Track(new Train('T01',trip))
      const first=Math.min(track.distanceAt(from),track.distanceAt(to))
      const last=Math.max(track.distanceAt(from),track.distanceAt(to))
      const slabs:Matrix4[]=[],girders:Matrix4[]=[]
      for(let d=Math.floor((first-4)/BLOCK)*BLOCK;d<=last+4;d+=BLOCK){
        const group=buildRightOfWay(materials,track,d,true)
        for(const mesh of group.children){
          if(!(mesh instanceof InstancedMesh) || mesh.geometry!==materials.box)continue
          for(let index=0;index<mesh.count;index++){
            const matrix=new Matrix4()
            mesh.getMatrixAt(index,matrix)
            size.setFromMatrixScale(matrix)
            if(size.x<7)continue
            if(Math.abs(size.y-.61)<.001)slabs.push(matrix.invert())
            if(Math.abs(size.y-.94)<.001)girders.push(matrix.invert())
          }
        }
        disposeRightOfWay(group)
      }
      for(let d=first;d<last;d+=.01){
        for(const opposite of [false,true]){
          const frame=track.frame(d,opposite)
          for(const [parts,height] of [[slabs,-.63],[girders,-1.34]] as const){
            for(const x of [-.7175,.7175]){
              const center=frame.local(x,height)
              const covered=parts.some(part=>{
                position.copy(center).applyMatrix4(part)
                return Math.max(Math.abs(position.x),Math.abs(position.y),Math.abs(position.z))<=.5
              })
              if(!covered)throw Error(id+' 里程 '+track.chainage(d)+' 米，梁片未接合 '+height)
            }
          }
        }
      }
    }
    materials.dispose()
  })
})

describe('202 路独立高架',()=>{
  test('六座桥的十二个端点及双向站间试驾共用同一组桥台断面',()=>{
    const route=fullTrip('dl202')
    const full=new Track(new Train('T01',route))
    const ends=full.tramBridgeEnds.map(d=>+full.chainage(d).toFixed(2))
    expect(ends).toEqual([1401.6,1474.4,5455,5764.8,6036.9,6870.7,7158.2,7178.8,7835,8579.4,8911.7,8948.8])
    for(let i=0;i<route.to;i++)for(const back of [false,true]){
      const trip={...route,from:back?i+1:i,to:back?i:i+1}
      const track=new Track(new Train('T02',trip))
      for(const at of ends){
        const d=track.distanceAt(at)
        if(d<0 || d>=track.length)continue
        const start=Math.floor(d/BLOCK)*BLOCK
        const cuts=tramSections(track,start,BLOCK)
        expect(cuts).toContain(d)
        expect(track.environment(d-.001)).not.toBe(track.environment(d+.001))
        expect(cuts).toEqual([...new Set(cuts)].sort((a,b)=>a-b))
      }
    }
  })
  test('中山路和黄浦路的坐标、接触网、桥梁中心及隔声屏侧别不随方向变化',()=>{
    const route=fullTrip('dl202')
    const forward=new Track(new Train('T01',route))
    const reverse=new Track(new Train('T02',{...route,from:route.to,to:0}))
    const a=forward.chainage(0),b=reverse.chainage(0)
    for(let i=5350;i<8700;i+=2){
      const d=i-a,r=b-i
      const center=forward.frame(d).local(-2.25,0)
      const other=reverse.frame(r).local(-2.25,0)
      if(center.distanceTo(other)>.002)throw Error('桥梁偏移 '+i)
      const p=cityAvenue(forward,d),q=cityAvenue(reverse,r)
      if(p && q){
        if(Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)>.002)throw Error('公路偏移 '+i)
        if(Math.cos(p.yaw-q.yaw)>-.9999)throw Error('公路方向不符 '+i)
      }else expect(p).toEqual(q)
      expect(forward.environment(d)).toBe(reverse.environment(r))
    }
    expect(screenSide(6550)*runningSign(forward)).toBe(1)
    expect(screenSide(6550)*runningSign(reverse)).toBe(-1)
    expect(screenSide(8070)*runningSign(forward)).toBe(-1)
    expect(screenSide(8070)*runningSign(reverse)).toBe(1)
  })
  test('四个入口离下一段长桥均不足 100 米，均可驶上桥后回到地面',()=>{
    const fleet=new Fleet()
    for(const mode of ['heishijiao','heishijiao-return','xueyuan','xueyuan-return'] as const){
      const train=practiceFleet(mode,fleet.options).active
      const track=new Track(train)
      const d=train.state.position
      expect(track.environment(d)).toBe('ground')
      expect(track.environment(d+100)).toBe('elevated')
      expect(track.environment(d+700)).toBe('elevated')
      expect(track.environment(train.next.distance)).toBe('ground')
    }
  })
})
