import * as T from 'three'
import {Batch, type Materials, paint, text} from './primitives'
import {buildCrossingRails} from './railway-bridges'
import {byId} from '../game/network'
import {groundAt,type GeoTile} from './street-projection'

type Hall=NonNullable<GeoTile['crossingStation']>
const steel=0x516a70, concrete=0xa9b8ba, edge=0xdce6e6
const sidePlatforms=[[-8.98,-3.56],[3.99,9.43]] as const

/** 3 号线望向下层 2 号线。局部里程从原过街梁端起算，按实有偏距放样两侧站台。 */
export function buildCrossingStation(parent:T.Group,m:Materials,hall:Hall,low:boolean,night:boolean,tile:GeoTile){
  const [x,z,yaw,level]=hall.axis
  const group=new T.Group()
  group.name='牛角沱下层站房'
  group.userData.supports=hall.columns.length*2
  const b=new Batch(m)
  const green=byId.cq2.color
  b.at(x,level,z,yaw)
  const center=-70.95
  const foot=-6.25
  const length=125.4
  b.box(concrete,1.42,foot+.34,center,19.86,.68,length)
  b.box(0x99a6a6,1.42,-2.16,center,20.23,.86,length)
  for(const [at,left,right] of hall.columns){
    b.box(0x879595,1.48,foot-.48,-at,19.89,1.03,1.95)
    for(const [side,soil] of [[-4.6,left],[8.35,right]]){
      const base=soil-level
      const top=foot-.9
      b.box(concrete,side,(base+top)/2,-at,1.96,top-base,1.83)
      const east=x+side*Math.cos(yaw)-at*Math.sin(yaw)
      const south=z-side*Math.sin(yaw)-at*Math.cos(yaw)
      const ground=groundAt(tile,east,south)
      if(ground!==undefined){
        const crown=Math.min(top-.72,ground-level+.51)
        if(crown>base+.26){
          b.box(0x677978,side,(base+crown)/2,-at,2.18,crown-base,2.05)
          b.box(0x96a6a4,side,crown-.074,-at,2.19,.15,2.08)
        }
      }
      b.box(0x819191,side,top-.58,-at,2.4,1.27,2.02)
      b.beam(concrete,[side,top-3.84,-at],[side+Math.sign(side)*3.3,top-.05,-at],.98)
    }
  }
  // 两面外墙只包围上一层的站台和下方站厅，坡脚与站厅之间保持开敞。
  for(const side of [-1,1]){
    const outer=side<0?-8.44:11.27
    b.box(0x385566,outer,-3.93,center,.24,3.54,length)
    b.box(edge,outer+side*.13,-5.22,center,.19,.64,length+.27)
    b.box(green,outer+side*.18,-2.57,center,.22,.35,length+.41)
    const bays=low?20:36
    for(let i=0;i<bays;i++){
      const span=length/bays
      const s=center-length*.5+(i+.5)*span
      b.box(night?0xeedbb3:0x82a7b3,outer+side*.14,-3.83,s,.13,1.77,span-.17,night?m.flat:m.lit)
      b.box(0xc9d6d6,outer+side*.23,-3.84,s+.5*span,.18,2.52,.11)
    }
    // 两端站厅封口位于单轨梁以下。
    b.box(0x54717c,1.42,-4.05,center+side*(length*.5-.07),19.6,3.77,.24)
  }
  for(const [left,right] of sidePlatforms){
    const mid=(left+right)*.5
    const width=right-left
    const side=Math.sign(mid)
    const back=mid+side*(width*.5-.18)
    b.box(0xb7c5c6,mid,-.49,center,width,2.39,118.06)
    b.box(0xe6e5dc,mid,.878,center,width,.35,118.21)
    b.box(0xedbc41,mid-side*(width*.5-.42),1.08,center,.24,.062,118.18)
    b.box(0x587682,back,1.63,center,.18,1.24,118.44)
    b.box(0xa6cacc,back,3.085,center,.087,1.73,118.34,m.glass)
    b.box(0x63858c,back,3.98,center,.17,.13,118.55)
    for(let j=0;j<=18;j++){
      const s=center-59.1+118.2*j/18
      b.box(edge,back,3.61,s,.29,5.25,.25)
      b.box(steel,mid,5.93,s,width+.72,.24,.16)
      if(!low)b.beam(steel,[back,4.52,s],[mid-side*.16,5.98,s],.119)
    }
    b.box(0x7d9097,mid,6.18,center,width+.93,.34,123.81)
    b.box(0xe1eae9,mid,6.41,center,width+1.01,.22,124.01)
    b.box(green,back+side*.548,6.15,center,.19,.64,124.1)
    if(!low){
      for(let j=-2;j<=2;j++)b.box(0xbfcecd,mid+j*1.17,6.59,center,.092,.145,123.91)
      for(let j=-7;j<=7;j++)b.box(night?0xffefcf:0xe9f1ef,mid,5.91,center+j*7.63,.18,.13,4.92,night?m.flat:m.lit)
    }
  }
  // 跨梁雨棚和上方天窗。站名在沿江和靠山两侧均可读。
  b.box(0x8eaaae,.19,6.29,center,6.91,.236,123.66)
  b.box(0xcbdadb,.19,6.62,center,5.03,.403,119.85)
  for(let i=-8;i<=8;i++)b.box(steel,.19,5.94,center+i*7.35,7.3,.27,.25)
  if(typeof document!=='undefined'){
    const sign=m.surface('cq2-niujiaotuo-hall',()=>paint(768,158,c=>{
      c.fillStyle='#f9fcff'
      c.fillRect(0,0,768,158)
      c.fillStyle=green
      c.fillRect(0,0,143,158)
      c.fillRect(0,144,768,14)
      text(c,'2',71,76,108,'white','center',110)
      text(c,'牛角沱',447,52,81,'#142d34','center',506,800)
      text(c,'Niujiaotuo',447,119,35,'#253f4a','center',518)
    }),true)
    for(const side of [-1,1]){
      const border=side<0?-9.17:9.66
      for(const s of [-37,-99])b.panel(sign,border,4.93,s,9.35,1.91,side*Math.PI*.5)
    }
  }
  b.finish(group,!low,true)
  buildCrossingRails(group,m,hall.tracks,low)
  parent.add(group)
}
