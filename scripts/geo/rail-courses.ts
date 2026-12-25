import {strict as assert} from 'node:assert'
import {fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {RailFrame,Track} from '../../src/world/track'
import {liujiaInnerGap,liujiaMainAt,liujiaOuterGap,pairedGap} from '../../src/world/paired-track'
import {mix,smooth} from '../../src/world/primitives'
import {groundAt,type GeoTile} from '../../src/world/street-projection'
import {railContacts,railSurvey,Way,type RailSite} from './rail-sites'
import type {CrossingRail} from '../../src/world/railway-bridges'

export function railCourse(track:Track,site:RailSite,tiles:Record<string,GeoTile>,companion=false){
  const id=track.line.id
  const relation=site.underProfile?'below':'above'
  const hits=railContacts(id).filter(e=>e.relation===relation && site.ways.includes(e.way))
  const first=hits.find(e=>e.way===site.ways[0])!
  const source=railSurvey[id]
  const extend=(way:number)=>{
    const [before,after]=source.extensions[way]
    const incoming=before && !before.tunnel?before.points.slice(1).reverse():[]
    const outgoing=after && !after.tunnel?after.points.slice(1):[]
    const route=new Way([...incoming,...source.ways[way],...outgoing])
    return {route,origin:route.meters[incoming.length]}
  }
  const {route:axis,origin}=extend(first.way)
  const mark=first.mid+origin
  const next=site.ways[1]
  const other=next?extend(next).route:undefined
  const start=axis.sample(mark)
  const anchor=track.frame(track.distanceAt(first.at),first.returnRail)
  const parcel=Object.keys(tiles).find(key=>groundAt(tiles[key],start.x,start.z)!==undefined)
  assert(parcel,site.name+' 桥位不在地块上')
  const type=first.kind==='monorail'?'beam':first.kind==='rail'?'rail':'metro'
  const mono=type==='beam'
  const style:CrossingRail['style']=site.form??type
  const gap=site.gap??other?.nearest(start).distance??0
  const section=gap*.5+(mono?1.13:2.33)
  const profile=site.underProfile??site.profile
  const datum=site.underProfile?0:anchor.y
  const shared=style==='shared'
  const river=style==='river'
  const adjacent=shared || river?new Track(new Train('T02',fullTrip(shared?'cq10':'cq3'))):undefined
  const link=shared?8625:26201
  const before=site.reach?.[0]??416
  const after=site.reach?.[1]??416
  // 两个驾驶场景使用不同的车站坐标原点。先取各自的站心，再将外线平顺地贴合到站台另一侧。
  const transfer=first.way===1217809642 || first.way===327734433
  const station=transfer?track.frame(track.distanceAt(id==='cq6'?liujiaMainAt:0)):undefined
  const stationAt=station?axis.nearest(station).meter-mark:0
  const platform=station?[stationAt-75,stationAt+75]:undefined
  const near=adjacent?.frame(adjacent.distanceAt(link))
  const paired=other?.nearest(start).point
  const forward=axis.sample(mark+5)
  const side=paired?Math.sign((paired.x-start.x)*(start.z-forward.z)+(paired.z-start.z)*(forward.x-start.x)):0
  const direction=near && (forward.x-start.x)*Math.sin(near.yaw)+(forward.z-start.z)*Math.cos(near.yaw)>0?-1:1
  const elevation=(s:number)=>{
    if(adjacent){
      const surveyed=adjacent.frame(adjacent.distanceAt(link+s*direction)).y
      // 上清寺路段的地表来自另一套采样，沿引桥渐变一米以留出公交车顶净空。
      return surveyed+(river?1.12*smooth((-s-47)/155):0)
    }
    if(!profile){
      assert(site.rise!==undefined,site.name+' 缺少梁面高程')
      return anchor.y+site.rise
    }
    let i=0
    while(i+2<profile.length && profile[i+1][0]<s)i++
    const a=profile[i],b=profile[i+1]
    const fraction=Math.min(1,Math.max(0,(s-a[0])/(b[0]-a[0])))
    return datum+mix(a[1],b[1],fraction)
  }
  // 取两条实测钢轨轴线的中点。分岔处平滑地回到该桥的双线间距，避免最近点跳到另一臂。
  const center=(s:number)=>{
    const meter=mark+s
    const a=axis.sample(meter)
    if(!other){
      if(id==='cq3'){
        // 鱼胡路出入段线在正线左侧起坡，给另一股单轨梁的导向轮留出安全间距。
        const ratio=1-smooth((s+62)/37)
        const opposite=track.frame(track.distanceAt(first.at+s),true)
        const nearby=(a.x-opposite.x)*Math.cos(opposite.yaw)-(a.z-opposite.z)*Math.sin(opposite.yaw)
        const offset=Math.max(0,nearby+5.67)*ratio
        return {x:a.x-Math.cos(opposite.yaw)*offset,z:a.z+Math.sin(opposite.yaw)*offset}
      }
      return a
    }
    const b=axis.sample(meter+2),c=axis.sample(meter-2)
    const length=Math.hypot(b.x-c.x,b.z-c.z)
    const dx=(c.z-b.z)/length*side,dz=(b.x-c.x)/length*side
    const second=other.nearest(a)
    const u=(second.point.x-a.x)*dx+(second.point.z-a.z)*dz
    const weight=smooth((u-gap*.52)/(.32*gap))*(1-smooth((u-gap*1.17)/(.7*gap)))
    const width=mix(gap,u,weight)
    const center={x:a.x+dx*width*.5,z:a.z+dz*width*.5}
    // 曾家岩下层梁从滨江路两幅车道之间通过。原来绕行的 59.78 平方米狭长轮廓
    // 全在两股单轨之间。保留车道净空及桥头支承所需的偏移，桥下长直线不再向江边绕行。
    if(id==='cq10' && site.underProfile){
      center.z-=2.81+1.99*smooth((s-99)/72)+2.53*smooth((-s-2)/51)
    }
    return center
  }
  const alignment=(s:number)=>{
    const raw=center(s)
    if(first.returnRail){
      // 车场引桥转入两幅正线之间。用原始交点固定跨线位置，用同一断面的两侧
      // 钢轨和支承净空修正平行段，避免道路底图与游戏轨道重采样的几米误差。
      const tieshan=first.way===404548103
      const tangjiatuo=first.way===1085235065
      const longfengxi=first.way===533137476
      const blend=tieshan?smooth((s-7)/56):tangjiatuo?smooth((Math.abs(s)-58)/84):longfengxi?smooth((s-161)/92):0
      if(!blend)return raw
      let d=track.distanceAt(first.at)+s*direction
      for(let i=0;i<3;i++){
        const f=track.frame(d)
        d-=(raw.x-f.x)*Math.sin(f.yaw)+(raw.z-f.z)*Math.cos(f.yaw)
      }
      const f=track.frame(d)
      const middle=track.gap(d)*.5
      const offset=(f.x-raw.x)*Math.cos(f.yaw)-(f.z-raw.z)*Math.sin(f.yaw)
      let inside=middle
      if(tangjiatuo)inside=s<0?Math.min(middle,Math.max(8.79,offset)):Math.max(middle*2+9.1,offset)
      const position=f.local(-inside,0)
      return {x:mix(raw.x,position.x,blend),z:mix(raw.z,position.z,blend)}
    }
    if(!station)return raw
    const lateral=id==='cq6'?-(liujiaOuterGap+liujiaInnerGap)*.5:-liujiaOuterGap*.5
    const local=s-stationAt
    const axis=station.local(lateral,0,id==='cq6'?local:-local)
    const weight=smooth((164-Math.abs(local))/86)
    return {x:mix(raw.x,axis.x,weight),z:mix(raw.z,axis.z,weight)}
  }
  const coursePoint=(s:number)=>{
    const p=alignment(s)
    if(!companion)return p
    assert(site.companion && id==='cq6')
    const before=alignment(s-7),after=alignment(s+7)
    const dx=after.x-before.x,dz=after.z-before.z
    const width=pairedGap('cq6b',s-stationAt)??4.92
    const k=Math.max(4.92,width)/Math.hypot(dx,dz)
    return {x:p.x+dz*k,z:p.z-dx*k}
  }
  const sample=(s:number)=>{
    const a=coursePoint(s-1.6),b=coursePoint(s),c=coursePoint(s+1.6)
    let y=(elevation(s-6)+2*elevation(s)+elevation(s+6))*.25
    if(station)y=mix(y,station.y,smooth((125-Math.abs(s-stationAt))/44))
    return {s,x:(a.x+2*b.x+c.x)*.25,z:(a.z+2*b.z+c.z)*.25,
      y}
  }
  const nodes:ReturnType<typeof sample>[]=[]
  for(let s=-before;s<after;s+=3)nodes.push(sample(s))
  nodes.push(sample(after))
  const trackSection=()=>{
    return nodes.map((p,i)=>{
      const a=nodes[Math.max(0,i-1)],b=nodes[Math.min(nodes.length-1,i+1)]
      const yaw=Math.atan2(a.x-b.x,a.z-b.z)
      const pitch=Math.atan2(b.y-a.y,Math.hypot(b.x-a.x,b.z-a.z))
      return new RailFrame(p.x,p.z,yaw,p.y,pitch)
    })
  }
  return {id,site,parcel,hits:companion?[]:hits,mono,style,gap,section,nodes,trackSection,anchor,platform,companion}
}

export type Course=ReturnType<typeof railCourse>
