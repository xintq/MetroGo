import type {Track} from './track'
import type {Batch} from './primitives'

/** 运营终点以外的道床收边。按每股道的位置设置缓冲器，分幅车站中间不跨空拉一堵墙。 */
export function stopBlock(b:Batch,track:Track,d:number,outward:-1|1){
  const mono=track.line.kind==='monorail'
  const sign=outward
  for(const opposite of [false,true]){
    const frame=track.frame(d,opposite)
    frame.batch(b)
    if(mono){
      b.box(0x515e62,0,-.52,0,.926,1.14,.11,b.m.metal)
      b.box(0xe4ac42,0,.244,sign*.77,.82,.473,1.48)
      b.box(0x434d52,0,.658,sign*.335,.595,.883,.406,b.m.metal)
    }else{
      // 双侧钢撑和液压缓冲头。前方余量完整留给列车停车对位。
      for(const side of [-1,1]){
        const x=side*.7175
        b.box(0x4b575e,x,.114,sign*1.67,.228,.255,2.96,b.m.metal)
        b.beam(0xbe5c39,[x,.16,sign*.55],[x,1.03,sign*2.39],.155,b.m.metal)
        b.box(0x7d4640,x,.639,sign*2.35,.174,.974,.178,b.m.metal)
      }
      if(track.line.city!=='qd'){
        const x=opposite?-1.98:1.98
        b.box(0x607172,x,2.89,sign*.33,.163,6.43,.182)
        for(const y of [5.06,5.66])b.beam(0x626963,[x,y+.17,sign*.33],[0,y,0],.065)
      }
    }
    const nose=sign*(mono?.63:2.55)
    b.box(0xc04134,0,.966,nose,1.89,.243,.18,b.m.metal)
    for(const side of [-1,1])b.box(0xffefd2,side*.672,.966,nose,.217,.254,.186,b.m.flat)
    b.box(0x323d44,0,.955,nose+sign*.16,.714,.361,.278)
    b.box(0x485156,0,1.34,nose,.105,.69,.086)
    b.box(0xe84b39,0,1.62,nose,.328,.221,.095,b.m.flat)
  }
  b.at()
}
