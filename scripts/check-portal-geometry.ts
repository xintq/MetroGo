#!/usr/bin/env bun
/** 直接读取洞门的实例网格，从两侧沿轨向发射射线。每处拱肩都应遮住拱顶以上的天空，
 * 门洞内部不能被补上的混凝土挡住。 */
import {strict as assert} from 'node:assert'
import {InstancedMesh,Matrix4,Raycaster,Vector3} from 'three'
import {lines,fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {Materials} from '../src/world/primitives'
import {buildRightOfWay,disposeRightOfWay,BLOCK,liningWidth} from '../src/world/infrastructure'
import {staggeredTunnels} from '../src/world/paired-track'

const m=new Materials()
m.surface=()=>m.lit
const ray=new Raycaster(new Vector3(),new Vector3(0,0,1),0,4)
const report=[]
const summary={lines:0,directions:0,portals:0,independent:0,solid:0,clear:0}
for(const line of lines){
  summary.lines++
  for(const back of [false,true]){
    const trip=fullTrip(line.id)
    if(back)[trip.from,trip.to]=[trip.to,trip.from]
    const t=new Track(new Train('T01',trip))
    let count=0,solid=0,clear=0,independent=0
    for(let d=4;d<t.length;d+=4){
      const tunnel=t.environment(d-2)==='tunnel'
      if(tunnel===(t.environment(d+2)==='tunnel'))continue
      const center=d+(tunnel?-2:2)
      const block=buildRightOfWay(m,t,Math.floor(center/BLOCK)*BLOCK,true)
      block.updateMatrixWorld()
      const arch=block.children.find(o=>o instanceof InstancedMesh && o.geometry.name==='隧道口拱肩')
      assert(arch instanceof InstancedMesh,line.id+' 未建拱肩 '+d)
      const separate=t.singlePortal(d)
      let at=d
      if(separate){
        const entry=staggeredTunnels[line.id].find(row=>Math.abs((back?row.back:row.first)-t.chainage(d))<6)
        assert(entry)
        at=t.distanceAt(back?entry.back:entry.first)
        independent++
      }
      const frame=t.frame(at)
      const gap=t.gap(at)
      const label=line.id+(back?' 返程 ':' 正向 ')+t.chainage(at).toFixed(2)
      const matrix=new Matrix4()
      const position=new Vector3()
      let halves=0
      for(let j=0;j<arch.count;j++){
        arch.getMatrixAt(j,matrix)
        position.setFromMatrixPosition(matrix)
        if(position.distanceTo(frame.local(0,0))<.025)halves++
      }
      assert.equal(halves,2,label+' 半拱未对齐')
      for(const facing of [-1,1]){
        for(const side of [-1,1]){
          const width=liningWidth(gap,side<0)
          for(const ratio of [.16,.25,.35,.47,.59,.72,.83,.92,.975]){
            const x=side*width*ratio
            const top=2.86+Math.sqrt(1-ratio*ratio)*3.076
            const hit=(y:number):boolean=>{
              const a=frame.local(x,y,2*facing)
              const b=frame.local(x,y,-2*facing)
              ray.set(a,b.sub(a).normalize())
              return ray.intersectObject(arch,false).length>0
            }
            assert(hit(top+.055),label+' 拱面有天光孔 '+ratio)
            solid++
            // 用真实圆弧和内接折线的最大弓高留量检验，外边缘的投影差较大。
            assert(!hit(top-.09),label+' 拱肩侵占隧道 '+ratio)
            clear++
            if(Math.abs(x)<1.55){
              assert(!hit(4.15),label+' 进入车体上缘')
              assert(!hit(2.62),label+' 进入驾驶员视线')
              clear+=2
            }
          }
        }
      }
      count++
      disposeRightOfWay(block)
    }
    summary.directions++
    summary.portals+=count
    summary.independent+=independent
    summary.solid+=solid
    summary.clear+=clear
    report.push({id:line.id,back,count,independent,solid,clear})
  }
}
m.dispose()
console.log(JSON.stringify(summary))
assert.deepEqual([summary.lines,summary.directions,summary.portals],[39,78,324])
if(process.argv.includes('--report')){
  await Bun.write('docs/map-update/portal-geometry.json',JSON.stringify({summary,report},null,2)+'\n')
}
