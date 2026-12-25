import type {Track} from './track'
import {smooth,type Batch} from './primitives'
import type {RoadSpace} from './viaduct'

/** 未在上下行 OSM 轨道中标出、但与道路立体交叉的短桥。
 * 里程以普兰店振兴街为原点。桥台端点从正射影像估计，钓五线另有地面全景。
 * 先用道路交点定位主孔，墙式墩和附孔的尺寸供游戏建模使用。 */
export const dalianCrossings=[
  {road:'钓五线',way:327438505,from:22310,to:22354,at:22339.7,interiorWall:22329,skew:-.764},
  {road:'连鑫路',way:402761376,from:25159,to:25187,at:25172.5,interiorWall:undefined,skew:.663},
]

/** 转向下穿道路一侧后定住机位，车头通过后仍能看清桥孔和后续车厢。 */
export function shortBridgeView(track:Track,d:number){
  if(track.line.id!=='dl13')return
  for(const span of dalianCrossings){
    const crossing=track.distanceAt(span.at)
    const nose=d-crossing
    const tail=nose-track.trainLength
    if(nose<=-132 || tail>=98)continue
    const weight=smooth((nose+132)/99)*smooth((98-tail)/86)
    const forward=track.stops[0].at<track.stops.at(-1)!.at
    // 镜头沿公路中心线靠近桥孔，落在两棵路肩树的内侧。返程仍从同一侧观察。
    const setback=span.interiorWall?23.5:19.8
    const side=forward?-setback:setback-4.5
    const frame=track.frame(crossing)
    const eye=frame.local(side,-.88,(forward?setback:-setback)*span.skew)
    const subject=frame.local(-2.25,1.05,0)
    const current=track.frame(d)
    const position=current.local(6.93,5.85,-10.73).lerp(eye,weight)
    position.y+=Math.sin(Math.PI*weight)*9.4
    const focus=current.local(.2,1.92,6.62).lerp(subject,weight)
    return {position,focus,fov:47+weight*11}
  }
}

/** 按桥孔实际里程归属到一个区块。翼墙顺着路堤延伸，不封住桥下道路。 */
export function shortBridgeSupports(batch:Batch,track:Track,start:number,meters:number,roads:RoadSpace){
  const forward=track.stops[0].at<track.stops.at(-1)!.at
  for(const span of dalianCrossings){
    for(const at of [span.from,span.interiorWall,span.to]){
      if(at===undefined)continue
      const d=track.distanceAt(at)
      if(d<start || d>=start+meters)continue
      const frame=track.frame(d)
      const center=frame.local(-2.25,0)
      const yaw=frame.yaw+(forward?0:Math.PI)
      const wing=at===span.from?1:at===span.to?-1:0
      const width=wing?9.72:8.25
      let depth=0
      for(const x of [-4.3,-2,0,2,4.3]){
        depth=Math.max(depth,roads.columnDepth(frame,x-2.25,1.65,track.drop(d)+5))
      }
      batch.at(center.x,frame.y,center.z,yaw)
      batch.box(0xb4b4aa,0,-1.65-depth*.5,0,width,depth,wing?1.64:1.04)
      batch.box(0xbec1ba,0,-1.842,0,width+.12,.58,wing?1.92:1.49)
      batch.box(0x747c7a,0,-2.14,0,width+.24,.042,wing?1.9:1.37)
      batch.box(0x8e918a,0,-1.65-depth*.8,0,width+.024,depth*.4,wing?1.68:1.09)
      // 背墙比中间支墩高，封住梁肩与路堤边坡之间的三角缺口。
      if(wing)batch.box(0xb1b5b0,0,-1.22,wing*.39,width-.22,.76,1.31)
      for(const side of [-1,1]){
        if(wing){
          const x=side*4.65
          batch.box(0xa6aba5,x,-1.25-depth*.5,wing*2.7,.45,depth+1,5.46)
          batch.box(0xd0cec1,x,-.72,wing*2.7,.51,.19,5.55)
          batch.box(0x808781,x,-1.65-depth*.5,-wing*.855,.14,depth,.14)
        }else{
          batch.pole(0xb7bbb4,side*width*.5,-1.65-depth*.5,0,1.036,depth)
        }
      }
    }
    // 钓五线地面照片中的浅灰横纹屏板和分段立柱。另一处按普通防护栏处理。
    if(!span.interiorWall)continue
    for(let at=span.from+1;at<span.to;at+=2){
      const d=track.distanceAt(at)
      if(d<start || d>=start+meters)continue
      const frame=track.frame(d)
      const center=frame.local(-2.25,0)
      batch.at(center.x,center.y,center.z,frame.yaw+(forward?0:Math.PI),1,forward?frame.pitch:-frame.pitch)
      for(const side of [-1,1]){
        const x=side*4.98
        batch.box(0xa7aaa6,side*4.55,-.676,0,1.12,.51,2.035)
        batch.box(0xd6d9d4,x,.38,0,.112,1.75,2.018)
        batch.box(0x858f8b,x,.39,.977,.174,1.9,.091)
        for(const y of [-.29,.078,.446,.814,1.182]){
          batch.box(0xa1aca7,x+side*.051,y,0,.039,.037,2.012)
        }
      }
    }
  }
}
