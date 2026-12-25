import type {Batch} from './primitives'

/** 环线海峡路站。两端为敞口路堑，站台在平顶站房内，两股道贯通端墙。 */
export function enclosedHall(b:Batch,mid:number,center:number,length:number){
  const half=length*.5
  const bays=Math.ceil(length/7.8)
  const spacing=length/bays
  const wall=10.76
  b.box(0x9ca39e,mid,-.96,center,22.16,.94,length)
  b.box(0x949e9d,mid,6.51,center,22.76,.55,length+.4)
  b.box(0xd0d5d0,mid,6.89,center,22.9,.26,length+.55)
  for(const side of [-1,1]){
    const x=mid+side*wall
    b.box(0xe4e4dc,x,2.88,center,.32,6.92,length)
    b.box(0x5d686b,x-side*.2,1.24,center,.11,.44,length)
    b.box(0xe1b743,x-side*.19,4.44,center,.08,.19,length)
    b.box(0x657173,x-side*.21,4.25,center,.085,.12,length)
    b.box(0x465059,mid+side*4.31,5.97,center,.4,.32,length)
    for(const dx of [5.26,5.53,5.8,8.48]){
      b.box(0x9ca6a8,mid+side*dx,5.91,center,.135,.145,length)
    }
    for(let i=0;i<bays;i++){
      const z=center-half+(i+.5)*spacing
      b.box(0xb4bbb7,x-side*.18,2.91,z,.037,5.65,.042)
      b.box(0x444f57,mid+side*3.97,5.57,z,.31,.16,spacing-.37)
      b.box(0xfcfff7,mid+side*3.97,5.472,z,.245,.07,spacing-.5,b.m.flat)
      b.box(0xe9f8fa,mid+side*8.15,5.65,z,.19,.085,spacing-.61,b.m.flat)
    }
    for(const end of [-1,1]){
      const z=center+end*half
      b.box(0xadb4b5,mid+side*8.23,2.88,z,5.6,6.98,.61)
      b.box(0x414f55,mid+side*5.52,2.9,z,.285,6.9,.64)
    }
  }
  for(let i=0;i<=bays;i++){
    const z=center-half+i*spacing
    b.box(0x8c9797,mid,6.13,z,21.5,.356,.41)
  }
}
