import {describe,test,expect} from 'bun:test'
import {gunzipSync} from 'node:zlib'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {TrackClearance} from '../src/world/clearance'
import {GroundShade,WallShadeQueue} from '../src/world/ground-shade'
import {Materials} from '../src/world/primitives'
import {groundAt,type GeoTile} from '../src/world/street-projection'
import {liningWidth,signalPlacement} from '../src/world/infrastructure'

describe('隧道与地表接缝',()=>{
  test('两向核对站外和区间信号灯，灯箱位于弯道车端扫过的范围以外',()=>{
    let examined=0
    for(const line of lines){
      if(line.kind==='tram')continue
      for(const reverse of [false,true]){
        const trip=fullTrip(line.id)
        if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
        const track=new Track(new Train(line.id.toUpperCase()+'01',trip))
        const signals=track.stops.map(stop=>stop.distance+22)
        for(let d=2;d<=track.length;d+=420)if(!track.platform(d,62))signals.push(d)
        for(const d of signals){
          const {frame,x}=signalPlacement(track,d)
          const corners=[-.14,.36].flatMap(z=>[2.26,3.68].map(y=>frame.local(x-.28,y,z)))
          const reach=track.carLength*.5+2
          let gap=Infinity
          for(let offset=-reach;offset<=reach;offset+=.1){
            const car=track.frame(d+offset)
            const sin=Math.sin(car.yaw),cos=Math.cos(car.yaw)
            for(const point of corners){
              const dx=point.x-car.x,dz=point.z-car.z
              if(Math.abs(dx*sin+dz*cos)>track.carLength*.5+.2)continue
              gap=Math.min(gap,dx*cos-dz*sin-1.48)
            }
          }
          if(!Number.isFinite(gap) || gap<.1)throw Error(`${line.id} ${d} 米，信号灯与车体间距 ${gap}`)
          if(line.id==='cq2' && !reverse && d===4622)expect(gap).toBeGreaterThan(.6)
          examined++
        }
      }
    }
    expect(examined).toBeGreaterThan(7000)
  },15000)

  test('树影和建筑投影跨过地块边界和四角，兼容先后加载与异步补绘',()=>{
    for(const low of [false,true]){
      const owner=new Materials()
      const west=new GroundShade(owner,'27442-12541',low)
      const n=west.span
      west.stain(n-1,n-1,5,200)
      west.stain(n+.5,60,8,194,true)
      west.update()
      const south=new GroundShade(owner,'27442-12542',low)
      const diagonal=new GroundShade(owner,'27443-12542',low)
      const east=new GroundShade(owner,'27443-12541',low)
      east.stain(.25,136,18,248,true)
      east.update()
      const value=(tile:GroundShade,x:number,y:number)=>tile.texture.image.data![y*(tile.span+1)+x]
      for(let i=0;i<=n;i++){
        expect(value(west,n,i)).toBe(value(east,0,i))
        expect(value(west,i,n)).toBe(value(south,i,0))
        expect(value(south,n,i)).toBe(value(diagonal,0,i))
        expect(value(east,i,n)).toBe(value(diagonal,i,0))
      }
      expect(value(diagonal,0,0)).toBeGreaterThan(180)
      expect(value(west,n-2,136)).toBeGreaterThan(180)
      expect(value(east,1,60)).toBeGreaterThan(180)
      west.dispose()
      const reloaded=new GroundShade(owner,'27442-12541',low)
      expect(value(reloaded,n,136)).toBe(value(east,0,136))
      for(const block of [south,diagonal,east,reloaded])block.dispose()
      owner.dispose()
    }
  })
  test('提前计算的楼影在地块加入前不影响邻居，接入后逐像素一致',()=>{
    const tile={
      c:[100,0,200,0,100,100,200,100],e:[0,0,0,0],r:[],t:[],
      b:Array.from({length:18},(_,i)=>[0,6,100.1,5*i+2,105,5*i+2,105,5*i+4,100.1,5*i+4]),
    }
    const keys=['11-10']
    for(const low of [false,true]){
      const owner=new Materials(),direct=new Materials()
      const west=new GroundShade(owner,'10-10',low,true)
      const other=new GroundShade(direct,'10-10',low,true)
      for(const ground of [west,other])ground.stain(ground.span-1,86,7,246,true)
      const pixels=(shade:GroundShade)=>new Uint8Array(shade.texture.image.data!.buffer)
      const previous=pixels(west).slice()
      const queue=new WallShadeQueue({'11-10':tile},true)
      queue.advance(keys,low,1000)
      expect(pixels(west)).toEqual(previous)
      expect(queue.take(owner,keys[0],!low)).toBeUndefined()
      const east=queue.take(owner,keys[0],low)!
      const expected=new GroundShade(direct,'11-10',low,true)
      expected.projectWalls(tile)
      expect(pixels(east)).toEqual(pixels(expected))
      expect(pixels(west)).toEqual(pixels(other))
      expect(pixels(west)).not.toEqual(previous)
      expect(queue.take(owner,keys[0],low)).toBeUndefined()
      queue.dispose()
      for(const shade of [west,other,east,expected])shade.dispose()
      owner.dispose()
      direct.dispose()
    }
  })

  test('投影后的相邻四边形共享边线，第四个角不再产生取样缝隙',()=>{
    const left={c:[-3391.66,-2246.32,-2439.5,-2231.6,-3406.38,-1297.97,-2454.1,-1283.26],
      e:[11,20,19,30],b:[],r:[],t:[]}
    const right={...left,c:[-2439.5,-2231.6,-1487.35,-2217,-2454.1,-1283.26,-1501.83,-1268.65],e:[20,31,30,44]}
    for(let i=0;i<=100;i++){
      const x=left.c[2]+(left.c[6]-left.c[2])*i/100
      const z=left.c[3]+(left.c[7]-left.c[3])*i/100
      const height=(20+i*.1)*.2
      expect(groundAt(left,x,z)!).toBeCloseTo(height,7)
      expect(groundAt(right,x,z)!).toBeCloseTo(height,7)
    }
  })
  test('双向逐站检查站台净空和双线内侧间距',()=>{
    for(const line of lines)for(const backwards of [false,true]){
      const trip=fullTrip(line.id)
      if(backwards)[trip.from,trip.to]=[trip.to,trip.from]
      const track=new Track(new Train('DL1201',trip))
      for(const stop of track.stops){
        const edge=track.frame(stop.distance)
        const other=track.frame(stop.distance-track.trainLength)
        const offset=Math.abs((other.x-edge.x)*Math.cos(edge.yaw)-(other.z-edge.z)*Math.sin(edge.yaw))
        if(offset>.23)throw Error(`${line.id} ${stop.name} 站台轴线偏离 ${offset.toFixed(2)} 米`)
      }
      for(let d=0;d<track.length;d+=17){
        const gap=track.gap(d)
        const inside=liningWidth(gap,true)
        if(inside<1.89 || 2*inside>=gap)throw Error(`${line.id} ${d} 米隧道内壁侵入邻线`)
      }
    }
  })
  test('河口附近透过洞口看得见日光时，前挡仍处于遮蔽区',()=>{
    const track=new Track(new Train('DL1201',fullTrip('dl12')))
    expect(track.daylight(700)).toBe(0)
    expect(track.daylight(995)).toBeGreaterThan(.4)
    expect(track.daylight(1122)).toBeGreaterThan(.99)
    expect(track.sheltered(1122)).toBe(true)
    expect(track.sheltered(1145)).toBe(false)
    expect(track.daylight(1145)).toBe(1)
  })
  test('双向近洞保留实铺车道，连续深埋区继续避让，地形与挡墙仍按原高度裁切',()=>{
    for(const [id,deep,near] of [['dl12',702,1001],['cq6',11478,11524],['cqloop',19437,19475]] as const){
      for(const reverse of [false,true]){
        const trip=fullTrip(id)
        if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
        const track=new Track(new Train('T01',trip))
        const mask=new TrackClearance(track)
        mask.align(track.distanceAt(near))
        for(const at of [deep,near]){
          const d=track.distanceAt(at)
          for(const other of [false,true]){
            expect(track.environment(d,other)).toBe('tunnel')
            const f=track.frame(d,other)
            expect(mask.excludes(f.x,f.y+2,f.z)).toBeTrue()
            expect(mask.excludes(f.x,f.y+7,f.z)).toBeFalse()
            expect(mask.excludes(f.x,f.y+2,f.z,f.y+3)).toBe(at===deep)
            expect(mask.excludes(f.x,f.y+2,f.z,f.y+9)).toBeFalse()
          }
        }
        mask.dispose()
      }
    }
  })
  test('双向检查所有进出洞口的光照过渡，地表和远山不侵入轨道和司机眼位',async()=>{
    let portals=0,actualIntersections=0
    const previouslyBlocked=[1084,4117,5586,8810,10080,13750,15066,15672,16512]
    for(const line of lines) {
      if(line.stations.every(stop=>stop.type==='tunnel'))continue
      const binary=await Bun.file(new URL('../public/api/scenes/'+line.id+'.gz',import.meta.url)).bytes()
      const regions=Object.values(JSON.parse(gunzipSync(binary).toString()).tiles) as GeoTile[]
      for(const reverse of [false,true]){
        const trip=fullTrip(line.id)
        if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
        const track=new Track(new Train('DL1201',trip))
        const layer=new TrackClearance(track)
        let tunnel=track.environment(0)==='tunnel'
        const boundaries:number[]=[]
        for(let d=1;d<track.length;d++) {
          const inside=track.environment(d)==='tunnel'
          if(tunnel!==inside)boundaries.push(d)
          tunnel=inside
        }
        portals+=boundaries.length
        if(line.id==='dl12')expect(boundaries).toHaveLength(9)
        for(const portal of boundaries) {
          layer.align(portal-110)
          let tile:GeoTile|undefined
          let previous=track.daylight(portal-302)
          for(let d=portal-300;d<=portal+300;d+=2){
            const light=track.daylight(d)
            if(!(light>=0 && light<=1 && Math.abs(light-previous)<.022)){
              throw Error(`${line.id} ${d} 米洞口光照突变 ${previous} → ${light}`)
            }
            if(track.environment(d)!=='tunnel' && light!==1)throw Error(`${line.id} ${d} 米地面光照异常`)
            previous=light
            // 花石沟洞门距终点不足 300 米。车挡以外已是街区，必须保留地表。
            if(d<track.railStart || d>track.railEnd)continue
            for(const opposing of [false,true]){
              const frame=track.frame(d,opposing)
              for(const x of [-1.52,0,1.52]) {
                const f=frame.local(x,2.61)
                if(!layer.excludes(f.x,f.y,f.z))throw Error(`${line.id} · ${d}m 驾驶区未受保护`)
                if(layer.excludes(f.x,frame.y+8,f.z))throw Error('地表挖空范围过大')
              }
              if(!tile || groundAt(tile,frame.x,frame.z)===undefined) {
                tile=regions.find(block=>groundAt(block,frame.x,frame.z)!==undefined)
              }
              if(!tile)continue
              const height=groundAt(tile,frame.x,frame.z)!
              if(height>=frame.y && height<=frame.y+5.9) {
                actualIntersections++
                if(!layer.excludes(frame.x,height,frame.z))throw Error(`${line.id} · ${d}m 地形侵入`)
              }
            }
          }
        }
        if(line.id==='dl12' && !reverse)for(const d of previouslyBlocked){
          layer.align(d)
          const axis=track.frame(d)
          expect(layer.excludes(axis.x,axis.y+2.613,axis.z)).toBeTrue()
        }
        layer.dispose()
      }
    }
    // 海峡路为下沉式封闭站台，站房两端接路堑，不在站房本身再设隧道口。
    expect(portals).toBe(324)
    expect(actualIntersections).toBeGreaterThan(50)
  },30000)
})
