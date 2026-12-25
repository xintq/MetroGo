import { describe,expect,test } from 'bun:test'
import { Group,Mesh,Raycaster,Texture,Triangle,Vector3 } from 'three'
import { Fleet } from '../src/game/fleet.ts'
import { byId,fullTrip,lines,loopDirection,type Trip } from '../src/game/network.ts'
import { Train } from '../src/game/train.ts'
import { Track,LIZIBA_SPAN } from '../src/world/track.ts'
import { carLength,doorCenters,passengerCar,passengerLayout } from '../src/world/vehicle-layout.ts'
import { seats } from '../src/world/ridership.ts'
import { WetGlass } from '../src/world/wet-glass.ts'
import { bladeAngle, exteriorTravel, fullSweep, wiperAngles, wiperLayout, wiperRig } from '../src/world/wiper-motion.ts'
import { SideDeposits, sideWeather } from '../src/world/side-glass.ts'
import { queuePhoto, uploadPhoto } from '../src/world/photo-loader.ts'
import { vehicles } from '../src/world/livery-data.ts'
import { finishes } from '../src/world/body-paint.ts'
import { Batch,Materials,release } from '../src/world/primitives.ts'
import { carriageDoor,carriagePanel,windowGlass } from '../src/world/car-side.ts'
import { footways,tramRoadSurface } from '../src/world/tram-way.ts'
import { motorLane,streetPoint } from '../src/world/tram-street.ts'
import { BLOCK } from '../src/world/infrastructure.ts'

describe('有轨电车、山城单轨和市区列车',()=>{
  test('贴图每帧只上传一张，换车时从队列移除已释放的车身照片',async()=>{
    const first=new Texture()
    const retired=new Texture()
    const last=new Texture()
    const queued=[first,retired,last].map(queuePhoto)
    const uploaded:Texture[]=[]
    const renderer={initTexture(texture:Texture){uploaded.push(texture)}}
    retired.dispose()
    expect(uploadPhoto(renderer)).toBe(true)
    expect(uploaded).toEqual([first])
    expect(uploadPhoto(renderer)).toBe(true)
    expect(uploaded).toEqual([first,last])
    expect(uploadPhoto(renderer)).toBe(false)
    await Promise.all(queued)
    first.dispose()
    last.dispose()
  })
  test('全部地铁客窗和门窗双侧都能透视，车皮、胶条和腰线不封住玻璃',()=>{
    for(const line of lines){
      if(line.kind==='tram')continue
      const m=new Materials()
      const photo=new Texture()
      m.image=()=>photo
      const glass=windowGlass(m)
      expect(glass.transparent).toBeTrue()
      expect(glass.depthWrite).toBeFalse()
      for(const side of [-1,1])for(const door of [false,true]){
        const batch=new Batch(m)
        if(door)carriageDoor(batch,line,side,1,0)
        else carriagePanel(batch,line,side,0,2.52,false)
        const group=batch.finish(new Group())
        group.updateMatrixWorld()
        group.traverse(object=>{
          if(!(object instanceof Mesh) || object.material!==glass)return
          const uv=object.geometry.getAttribute('uv')
          const u=Array.from({length:uv.count},(_,i)=>uv.getX(i))
          const v=Array.from({length:uv.count},(_,i)=>uv.getY(i))
          for(const values of [u,v]){
            expect(Math.min(...values)).toBeCloseTo(0,5)
            expect(Math.max(...values)).toBeCloseTo(1,5)
          }
        })
        for(const z of [-.128,.128])for(const h of [2.28,2.55,2.76]){
          const ray=new Raycaster(new Vector3(side*2,h,z),new Vector3(-side,0,0),0,1.08)
          const hits=ray.intersectObject(group,true)
          if(!hits.length || hits.some(hit=>!(hit.object instanceof Mesh) || hit.object.material!==glass)){
            throw Error(`${line.id} ${side} 侧${door?'门窗':'客窗'} ${h} 米视线被挡`)
          }
        }
        release(group)
      }
      photo.dispose()
      m.dispose()
    }
  },30000)
  test('每个车型都有车头、涂装和一一对应的实车门，站位和座椅留在车厢内',()=>{
    for(const line of lines){
      expect(vehicles[line.id]).toBeDefined()
      expect(finishes[line.id]).toBeDefined()
      const half=carLength(line)/2
      let total=0
      for(let car=0;car<line.cars;car++){
        const openings=doorCenters(line,car)
        total+=openings.length
        let last=-half-1
        for(const z of openings){
          expect(z).toBeGreaterThan(last+1.63)
          expect(Math.abs(z)+.74).toBeLessThan(half)
          last=z
        }
      }
      const expected=line.id==='dl201'?2:line.id==='dl202'?4:line.cars*(line.kind==='monorail'?2:4)
      expect(total).toBe(expected)
      const cabin=passengerLayout(line,seats)
      expect(cabin.door).toEqual(doorCenters(line,passengerCar(line)))
      if(line.kind==='monorail'){
        for(const entry of [0,1]){
          const pair=cabin.seats.filter(s=>s.standing && s.door===entry)
          expect(pair.map(s=>s.side).sort()).toEqual([-1,1])
        }
      }
      for(const [i,seat] of cabin.seats.entries()){
        expect(Number.isFinite(cabin.door[seat.door])).toBeTrue()
        expect(Math.abs(seat.z)+.24).toBeLessThan(half)
        if(!seat.standing)for(const other of cabin.seats.slice(0,i)){
          if(!other.standing && seat.side===other.side)expect(Math.abs(other.z-seat.z)).toBeGreaterThan(.57)
        }
      }
    }
    expect(doorCenters(byId.dl202,1)).toEqual([])
    expect(finishes.sy1.waist!.color).toBe(0xdd2532)
    expect(finishes.sy1.header!.color).toBe(0xdd2532)
  })
  test('新增车次能保存、读取和反向，内环和外环给出不同方向',()=>{
    const f=new Fleet()
    for(const [id,number] of [['dl201','DL20101'],['dl202','DL20201'],['cq2','CQ0201'],['cq3b','CQ3301'],['cqloop','CQ0001']]){
      expect(f.assign(fullTrip(id),true)).toBeTrue()
      expect(f.activeId).toBe(number)
      const restored=Fleet.restore(f.serialize())
      expect(restored.activeId).toBe(number)
      const train=restored.active
      expect(train.state.trip).toEqual(fullTrip(id))
      if(id==='cqloop'){
        expect(loopDirection(train.state.trip)).toBe('内环')
        expect(train.next.name).toBe('天星桥')
      }
      train.state.phase='complete'
      train.reverse()
      expect(train.end.index).toBe(0)
      if(id==='cqloop'){
        expect(train.directionLabel).toContain('外环')
        expect(train.next.name).toBe('凤鸣山')
      }
    }
  })
  test('旧电车存档按区间比例迁移，换向或越站后重复读取不会再次修改',()=>{
    for(const reverse of [false,true]){
      const f=new Fleet()
      const trip:Trip={lineId:'dl201',from:6,to:10,skip:[8]}
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      f.assign(trip)
      const old=JSON.parse(f.serialize())
      delete old.trackRevision
      const oldAt=reverse?5538:2815
      const midpoint=(3933+4795)/2
      const prior=old.trains.find((s:{id:string})=>s.id===f.activeId)
      Object.assign(prior,{phase:'driving',current:1,position:Math.abs(oldAt-midpoint),speed:6})
      const modern=Fleet.restore(JSON.stringify(old))
      const a=modern.active.stops.find(s=>s.index===7)!
      const b=modern.active.stops.find(s=>s.index===8)!
      expect(modern.active.state.position).toBeCloseTo((a.distance+b.distance)/2,4)
      expect(Fleet.restore(modern.serialize()).active.state.position).toBe(modern.active.state.position)
    }
  })
  test('四城全线双向轨迹和相邻车厢连续，杜绝道岔退行和原地转向',()=>{
    for(const line of lines)for(const reverse of [false,true]){
      const trip=fullTrip(line.id)
      if(reverse)[trip.from,trip.to]=[trip.to,trip.from]
      const track=new Track(new Train('T01',trip))
      let a=track.frame(-track.trainLength)
      for(let d=-track.trainLength+2;d<=track.length+12;d+=2){
        const b=track.frame(d)
        const change=Math.acos(Math.cos(a.yaw-b.yaw))
        const step=Math.hypot(a.x-b.x,a.z-b.z)
        const forward=(a.x-b.x)*Math.sin(a.yaw)+(a.z-b.z)*Math.cos(a.yaw)
        if(!(Number.isFinite(change) && change<.14 && forward>1.16 && step<2.88)){
          throw Error(`${line.id} ${reverse?'反向':'正向'} ${d} 米，转角 ${change}，前进 ${forward}，长度 ${step}`)
        }
        a=b
      }
    }
  },90000)
  test('李子坝两侧露天、楼内遮雨，沿正反线定位到同一座站楼',()=>{
    for(const reverse of [false,true]){
      const trip=fullTrip('cq2')
      if(reverse)[trip.from,trip.to]=[trip.to,trip.from]
      const track=new Track(new Train('CQ0201',trip))
      const {distance,center}=track.coveredStation!
      const side=track.frame(distance)
      expect(Math.hypot(center.x-side.x,center.z-side.z)).toBeCloseTo(track.gap(distance)/2,1)
      for(const sign of [-1,1]) {
        expect(track.sheltered(distance+sign*(LIZIBA_SPAN.length/2-1))).toBeTrue()
        expect(track.sheltered(distance+sign*(LIZIBA_SPAN.length/2+1))).toBeFalse()
      }
    }
  })
  test('街面车道在每处路块交界共用顶点，急弯无反转，轮胎接地点和路面一致',()=>{
    const up=new Vector3()
    const tri=new Triangle()
    const bary=new Vector3()
    let checks=0
    for(const id of ['dl201','dl202'])for(const reverse of [false,true]){
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const track=new Track(new Train('T01',trip))
      let seam:number[]|undefined
      for(let start=-BLOCK;start<track.length;start+=BLOCK){
        const {xyz,indices}=tramRoadSurface(track,start,BLOCK)
        if(seam)expect(xyz.slice(0,6)).toEqual(seam)
        seam=xyz.slice(-6)
        for(let i=0;i<indices.length;i+=6){
          const d=start+i/3+1
          for(const j of [i,i+3]){
            tri.a.fromArray(xyz,3*indices[j])
            tri.b.fromArray(xyz,3*indices[j+1])
            tri.c.fromArray(xyz,3*indices[j+2])
            if(!(tri.getNormal(up).y>.9))throw Error(`${id} ${d} m 路面三角形翻转`)
          }
          for(const dir of [-1,1])for(const offset of [-.86,.86]){
            const street=streetPoint(track,d,dir,motorLane+offset,0)
            const point=new Vector3(street.x,street.y,street.z)
            let hit=false
            for(const j of [i,i+3]){
              tri.a.fromArray(xyz,3*indices[j])
              tri.b.fromArray(xyz,3*indices[j+1])
              tri.c.fromArray(xyz,3*indices[j+2])
              const {y:a}=tri.a,{y:b}=tri.b,{y:c}=tri.c
              tri.a.y=tri.b.y=tri.c.y=point.y
              if(!tri.getBarycoord(point,bary) || Math.min(bary.x,bary.y,bary.z)<-.000001)continue
              const height=a*bary.x+b*bary.y+c*bary.z
              const gap=Math.abs(height-point.y)
              if(gap>.034)throw Error(`${id} ${d} m 车轮和街面相差 ${gap.toFixed(3)} m`)
              hit=true
              checks++
              break
            }
            if(!hit)throw Error(`${id} ${d} m 机动车道上有空隙`)
          }
        }
      }
    }
    expect(checks).toBeGreaterThan(70000)
  },60000)
  test('沿街步行路径不横穿路口、不上高架，落脚点都在有路缘的横断面内',()=>{
    for(const id of ['dl201','dl202'])for(const reverse of [false,true]){
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const track=new Track(new Train('T01',trip))
      const paths=footways(track)
      const limits=[-Infinity,-Infinity]
      expect(paths.length).toBeGreaterThan(80)
      for(const walk of paths){
        const lane=walk.side>0?0:1
        expect(walk.start-limits[lane]).toBeGreaterThan(1.1)
        limits[lane]=walk.end
        const x=walk.offset
        expect(x).toBeGreaterThan(10.98)
        expect(x).toBeLessThan(12.75)
        const start=Math.floor(walk.start/2)*2
        const {lanes}=tramRoadSurface(track,start,Math.ceil(walk.end-start)+2)
        // 丁字路口只在接入支路的一侧降坡。断面前四项是左侧，后四项是右侧。
        for(let i=walk.side<0?3:7;i<lanes.length;i+=8){
          if(lanes[i])throw Error(`${id} ${walk.start}−${walk.end} 米的步行范围越出人行道`)
        }
      }
    }
  },30000)
  test('手机竖屏和横屏、平板及桌面，双雨刮均覆盖前方轨道和地平线',()=>{
    for(const [width,height] of [[320,187],[360,413],[390,440],[430,495],[768,552],[844,208],[1366,532],[1440,614],[2560,716]]){
      const pane=wiperLayout(width,height)
      for(const x of [.25,.37,.45,.5,.55,.63,.75]){
        for(const y of [.42,.5,.61]){
          const a=bladeAngle(Math.abs(.5-x)*width/pane,1-y)
          expect(a).toBeGreaterThan(0)
          expect(a).toBeLessThanOrEqual(fullSweep)
        }
      }
      expect(bladeAngle(.91,.97)).toBe(Infinity)
    }
  })
  test('刮片收在下沿，向窗心扫动时与车外镜像一致，反算清扫位置不偏离胶条',()=>{
    const {units,pivotX,pivotY,heel,tip,rise}=wiperRig
    const rest=wiperAngles(0)
    expect(rest).toEqual({left:0,right:0})
    expect((pivotY+rise+8)/units).toBeLessThan(.02)
    let previous=Infinity
    for(let i=0;i<=200;i++){
      const angles=wiperAngles(i/200)
      const [outsideLeft,outsideRight]=exteriorTravel(angles)
      expect(outsideLeft).toBe(angles.right/fullSweep)
      expect(outsideRight).toBe(angles.left/fullSweep)
      for(const side of ['left','right'] as const){
        const angle=angles[side]*Math.PI/180
        for(const distance of [heel+1,(heel+tip)/2,tip-1]){
          const outward=(pivotX+distance*Math.cos(angle)-rise*Math.sin(angle))/units
          const up=(pivotY+distance*Math.sin(angle)+rise*Math.cos(angle))/units
          expect(outward).toBeGreaterThan(.009)
          expect(up).toBeLessThan(1)
          expect(bladeAngle(outward,up)).toBeCloseTo(angles[side],6)
          if(side!=='right' || distance!==tip-1)continue
          if(i<=100)expect(outward).toBeLessThanOrEqual(previous)
          else expect(outward).toBeGreaterThanOrEqual(previous)
          previous=outward
        }
      }
    }
    expect(wiperAngles(.5)).toEqual({left:fullSweep,right:fullSweep})
    expect(wiperAngles(1)).toEqual(rest)
  })
  test('帧间跨过折返点仍清除窗心的雨水，回程不误清边角',()=>{
    const film=new WetGlass()
    const near={left:85,right:86}
    film.update(1,1,0,9,near,near)
    const water=film.sectors.image.data!
    expect(Math.min(...water)).toBeGreaterThan(0)
    film.update(.08,1,0,9,near,near,true)
    expect(water[water.length/2-1]).toBe(0)
    expect(water[water.length-1]).toBe(0)
    expect(water[0]).toBeGreaterThan(0)
    film.dispose()
  })
  test('客窗进洞后雨雪逐渐消退，出洞后重新附着，换季和换车立即复位',()=>{
    const glass=new SideDeposits()
    glass.update(1,0,'summerRain',1)
    expect(sideWeather.rain.value).toBe(1)
    glass.update(0,0,'summerRain',1.08)
    expect(sideWeather.rain.value).toBeGreaterThan(.9)
    expect(sideWeather.rain.value).toBeLessThan(1)
    for(let i=1;i<=26;i++)glass.update(0,0,'summerRain',1.08+i*.1)
    expect(sideWeather.rain.value).toBe(0)
    glass.update(1,0,'summerRain',3.76)
    expect(sideWeather.rain.value).toBeGreaterThan(0)
    expect(sideWeather.rain.value).toBeLessThan(.2)
    glass.update(0,1,'winterSnow',3.81)
    expect(sideWeather.rain.value).toBe(0)
    expect(sideWeather.snow.value).toBe(1)
    glass.update(0,0,'winterSnow',3.91)
    expect(sideWeather.snow.value).toBeGreaterThan(.9)
    expect(sideWeather.snow.value).toBeLessThan(1)
    glass.update(0,0,'summerClear',3.94)
    expect(sideWeather.snow.value).toBe(0)
    glass.reset()
    expect(sideWeather.rain.value+sideWeather.snow.value).toBe(0)
  })
  test('雨雪都会附着，刮片仅清掉扫过的弧面，雪天换车后玻璃清空',()=>{
    const glass=new WetGlass()
    const both=(angle:number)=>({left:angle,right:angle})
    for(const snow of [0,1]){
      const rain=1-snow
      glass.update(1,rain,snow,12,both(0),both(0))
      const load=glass.centerLoad
      expect(load).toBeGreaterThan(.35)
      glass.update(.2,rain,snow,12,both(0),both(16))
      expect(glass.centerLoad).toBeGreaterThanOrEqual(load)
      glass.update(.1,rain,snow,12,both(16),{left:16,right:55})
      expect(glass.centerLoad).toBeGreaterThan(0)
      glass.update(.1,rain,snow,12,{left:16,right:55},both(55))
      expect(glass.centerLoad).toBeLessThan(.05)
      expect(glass.load).toBeGreaterThan(load)
      glass.update(1,rain,snow,12,both(55),both(55))
      expect(glass.centerLoad).toBeGreaterThan(.08)
      glass.reset()
      expect(glass.centerLoad).toBeLessThan(.05)
      expect(glass.load).toBe(0)
    }
    glass.dispose()
  })
})
