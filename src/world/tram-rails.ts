import * as T from 'three'
import type {RailFrame,Track} from './track'
import {detachedRails,tramSections} from './tram-avenue'

/** 同一条带的相邻三角形共用横断面的端点。分块边界处的位置和法线由同一轨道断面确定。 */
export class RailSweep {
  private positions:number[]=[]
  private normals:number[]=[]
  private colors:number[]=[]
  private indices:number[]=[]

  face(frames:RailFrame[],x0:number,y0:number,x1:number,y1:number,color:number){
    const tint=new T.Color(color)
    const length=Math.hypot(x1-x0,y1-y0)
    const nx=(y0-y1)/length,ny=(x1-x0)/length
    for(let i=0;i<frames.length;i++){
      const frame=frames[i]
      const index=this.positions.length/3
      const a=frame.local(x0,y0),b=frame.local(x1,y1)
      const cos=Math.cos(frame.yaw),sin=Math.sin(frame.yaw)
      const up=ny*Math.sin(frame.pitch)
      const x=nx*cos+up*sin,y=ny*Math.cos(frame.pitch),z=-nx*sin+up*cos
      this.positions.push(a.x,a.y,a.z,b.x,b.y,b.z)
      this.normals.push(x,y,z,x,y,z)
      this.colors.push(tint.r,tint.g,tint.b,tint.r,tint.g,tint.b)
      if(i)this.indices.push(index-2,index-1,index,index,index-1,index+1)
    }
  }

  strip(frames:RailFrame[],center:number,width:number,top:number,bottom:number,color:number,suspended=false){
    const left=center-width*.5,right=center+width*.5
    this.face(frames,left,top,right,top,color)
    this.face(frames,left,bottom,left,top,color)
    this.face(frames,right,top,right,bottom,color)
    if(suspended)this.face(frames,right,bottom,left,bottom,color)
  }

  curbEnd(frame:RailFrame,center:number,facing:number){
    const index=this.positions.length/3
    const color=new T.Color(0x909795)
    const normal=new T.Vector3(0,0,facing).applyEuler(new T.Euler(frame.pitch,frame.yaw,0,'YXZ'))
    for(const y of [-.055,.2195])for(const x of [-.1395,.1395]){
      const p=frame.local(center+x*facing,y)
      this.positions.push(p.x,p.y,p.z)
      this.colors.push(color.r,color.g,color.b)
      this.normals.push(normal.x,normal.y,normal.z)
    }
    this.indices.push(index,index+1,index+2,index+2,index+1,index+3)
  }

  geometry(){
    const geo=new T.BufferGeometry()
    geo.setAttribute('position',new T.Float32BufferAttribute(this.positions,3))
    geo.setAttribute('normal',new T.Float32BufferAttribute(this.normals,3))
    geo.setAttribute('color',new T.Float32BufferAttribute(this.colors,3))
    geo.setIndex(this.indices)
    return geo
  }
}

/** 轨头、内侧槽唇和接触线连续贯通。路口或站台只改变铺装与边线。 */
export function tramRails(track:Track,start:number,meters:number,intersections:number[]){
  const deck=new RailSweep(),steel=new RailSweep()
  const modern=track.line.id==='dl202'
  const cuts=tramSections(track,start,meters)
  for(const opposite of [false,true]){
    const side=opposite?-1:1
    const frames=[track.frame(start,opposite)]
    const distances=[start]
    for(let d=start;d<start+meters;d+=2){
      const end=track.frame(d+2,opposite)
      const turn=Math.abs(Math.sin(end.yaw-frames.at(-1)!.yaw))
      // 直线保留两米断面，弯中加密到一米或半米，不移动路口边界。
      const pieces=turn>.019?4:turn>.006?2:1
      for(let part=1;part<pieces;part++){
        const at=d+2*part/pieces
        distances.push(at)
        frames.push(track.frame(at,opposite))
      }
      frames.push(end)
      distances.push(d+2)
    }
    for(const sign of [-1,1]){
      const rail=sign*.7175
      steel.strip(frames,rail,.068,.02,.004,0xa6a7a4)
      steel.strip(frames,rail-sign*.083,.022,.018,.004,0x777e7a)
      deck.strip(frames,rail-sign*.021,.146,.004,-.028,0x393f40)
    }
    steel.strip(frames,0,.027,5.2505,5.2235,0x393e3d,true)
    if(modern)steel.strip(frames,0,.023,5.7095,5.6865,0x505c5b,true)

    // 钢轨和接触线连续贯通。只有梁板和路面需要在桥台处改变断面。
    let first=start
    function section(mid:number){
      const chainage=track.chainage(mid)
      const bridge=track.environment(mid)==='elevated'
      const crossing=!bridge && intersections.some(at=>Math.abs(at-chainage)<9)
      const exclusive=modern && chainage>3100 && !crossing
      const marked=!crossing && !track.platform(mid,3)
      const independent=modern && detachedRails(chainage) && marked
      return {exclusive,marked,independent,bridge,curb:!independent && marked && (exclusive || bridge)}
    }
    let active=section((cuts[0]+cuts[1])*.5)
    for(let i=1;i<cuts.length;i++){
      const to=cuts[i]
      const next=section(i+1<cuts.length?(to+cuts[i+1])*.5:to+1)
      if(i<cuts.length-1 && next.exclusive===active.exclusive &&
        next.marked===active.marked && next.curb===active.curb &&
        next.independent===active.independent && next.bridge===active.bridge)continue
      const run=frames.filter((_,index)=>distances[index]>=first && distances[index]<=to)
      if(!distances.includes(first))run.unshift(track.frame(first,opposite))
      if(!distances.includes(to))run.push(track.frame(to,opposite))
      if(active.independent){
        // 两条股道之间有中央接触网杆。只在专用桥上铺窄检修道，桥下公路另有自己的曲线和高度。
        if(!opposite){
          const center=-track.gap(start)*.5
          deck.strip(run,center,10.68,-.231,active.bridge?-.875:-1.45,0xaab0ae,active.bridge)
          deck.strip(run,center,.88,-.054,-.25,0xb7b5ac)
          if(!active.bridge)deck.strip(run,center,10.32,-1.44,-9.6,0x807961)
        }
        if(active.bridge){
          for(const dir of [-1,1]){
            deck.strip(run,dir*.718,.63,-.081,-.245,0x998474)
            deck.strip(run,dir*.718,.156,-.023,-.082,0x75543d)
          }
          deck.strip(run,0,.78,-.182,-.246,0x746352)
          deck.strip(run,side*2.091,1.932,-.032,-.239,0xc0bdb0)
          deck.strip(run,side*2.975,.235,.148,-.902,0xa1a8a1)
          deck.strip(run,side*1.83,.841,-.851,-1.422,0x969da0,true)
          deck.strip(run,side*2.768,.14,-.873,-1.032,0x718480,true)
        }else{
          deck.strip(run,0,3.92,-.176,-.244,0x8e785b)
          deck.strip(run,side*2.47,1.013,-.106,-.246,0xa3987e)
        }
      }else{
        deck.strip(run,0,3.839,-.021,-.257,active.exclusive?0x99938c:0x777b79)
        if(!opposite && modern && detachedRails(track.chainage((cuts[i-1]+to)*.5))){
          deck.strip(run,-track.gap(start)*.5,.87,-.026,-1.65,0x92928a)
        }
        if(active.marked)deck.face(run,side*1.72-.0575,-.012,side*1.72+.0575,-.012,0xefd883)
      }
      if(active.curb){
        const x=side*1.893
        deck.strip(run,x,.279,.2195,-.055,0xa5aaa8)
        if(first>start || !section(start-1).curb)deck.curbEnd(run[0],x,1)
        if(!next.curb)deck.curbEnd(run.at(-1)!,x,-1)
      }
      first=to
      active=next
    }
  }
  return {steel:steel.geometry(),deck:deck.geometry()}
}
