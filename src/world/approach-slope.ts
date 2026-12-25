import * as T from 'three'
import {randomSeed,smooth,mix} from './primitives'
import type {Track} from './track'
import type {RoadSpace} from './viaduct'
import {bishanCut,firstTunnelEnd,returnTunnelEnd,staggeredTunnels} from './paired-track'

/** 公开高程网格在这里每格约 33 米。两座洞门错开 60 米，不能靠升高整格地面来包住洞身。
 * 在既有地形上方铺一层局部坡面。按相同里程和横距选取树根，返程看到相同的植被。 */
export function approachSlope(track:Track,start:number,meters:number,roads:RoadSpace){
  const cut=track.line.id==='cqbt'
  const entry=track.line.id==='cq6'
  if(!cut && !entry && track.line.id!=='cq18')return
  const positions:number[]=[],colors:number[]=[],uv:number[]=[],indices:number[]=[]
  const plants:T.Vector3[]=[]
  const lattice:T.Vector3[][][]=[]
  const seed=cut?1496754691:entry?327734433:1153733537
  const turf=new T.Color(0x71944c),shade=new T.Color(0x456938)
  const rock=new T.Color(0x9e977f),soilTone=new T.Color(0x877e5c)
  const vertex=(p:T.Vector3,u:number,v:number,tint:T.Color)=>{
    positions.push(p.x,p.y,p.z)
    colors.push(tint.r,tint.g,tint.b)
    uv.push(u,v)
  }
  for(const back of [false,true]){
    if(cut && !back)continue
    const tunnel=staggeredTunnels.cq6[0]
    const end=cut?bishanCut[1]:entry?(back?tunnel.back:tunnel.first):back?returnTunnelEnd:firstTunnelEnd
    const begin=cut?bishanCut[0]:end-(entry?98:78)
    const anchor=track.distanceAt(entry?end+(end-begin)*.5:(begin+end)*.5)
    if(anchor<start || anchor>=start+meters)continue
    const rng=randomSeed(seed+Number(back))
    const opposite=track.isReturn()!==back
    const steps=cut?80:76
    const outer=28
    const margin=Math.ceil(16*steps/(end-begin))
    for(const side of [-1,1]){
      const sign=track.isReturn()?-side:side
      let previous=-1
      let previousToe=-1
      const ribs:T.Vector3[][]=[]
      if(cut)lattice.push(ribs)
      // 洞顶包至中心线。路堑只从挡墙外开始，保留列车上方整片天空。
      const width=cut?outer+1:outer+4
      for(let i=cut?-margin:0;i<=steps+margin;i++){
        const s=begin+(end-begin)*i/steps
        const inset=Math.min(s-begin,end-s)
        const beyond=Math.max(0,-inset)
        const at=track.distanceAt(entry?end+(end-s):s)
        const frame=track.frame(at,opposite)
        // 刘家坪处为反向洞口。地面道路的铺装紧贴顶板，另一层引桥又从其上方跨过。
        const cover=cut?.53+smooth(inset/28)*5.19:entry?7.04+.48*smooth((s-end+23)/23):7.46+4.17*smooth((end-s)/58)
        const shoulder=cut?3.43+cover*.86:4.19+smooth(beyond/12)*2.65
        const rim=frame.y+cover
        // 两端收窄，避开航片中的住宅地块。路堑中段在左侧顺山脊抬高，右侧向另一幅桥舒展开。
        const ridge=smooth((inset-10)/29)
        const opening=back?(side<0?15.83:22.3):side<0?24.55:12.1+23*smooth((s-3595)/26)
        const spread=cut?6.97+(side<0?31.5:24.63)*ridge:opening
        const inner=side===(back?1:-1)
        const reach=entry?(inner?Math.max(.7,track.gap(at)*.5-shoulder-.19):12.6):
          spread*(.94+.062*Math.sin(s*.118+side))
        const base=positions.length/3
        function add(x:number,y:number,color:T.Color){
          const p=frame.local(x*sign,0)
          p.y=y
          vertex(p,s,x*side,color)
        }
        if(!cut){
          // 门额与洞顶只在隧道内一侧搭接，禁止将横断面延伸到列车上方。
          for(const x of [0,2.4,3.83]){
            const p=frame.local(sign*x,0)
            const ground=roads.elevation(p.x,p.z)
            const crest=entry?.23+.067*Math.cos(s*.25+x):.6+1.16*smooth((end-s)/16)+.53*Math.cos(s*.239+x*.11)
            const height=Math.max(rim+crest*(1-x/6),ground-.39)
            const tone=turf.clone().lerp(shade,.61+.22*Math.sin(s*.31+x*.46))
            add(x,height,tone)
            if(!entry && end-s>6 && end-s<58 && height>ground+.34 && rng()<.6){
              plants.push(new T.Vector3(p.x,height,p.z))
            }
          }
        }
        for(let j=0;j<=outer;j++){
          const ratio=j/outer
          const x=shoulder+reach*ratio
          const p=frame.local(x*sign,0)
          const soil=roads.elevation(p.x,p.z)
          const varied=.56*Math.cos(s*.216+x*.15)+.54*Math.sin(x*.48-s*.43)
          const relief=cut?ridge*(side<0?4.7:1.55):entry?0:1.78*smooth((end-s+3)/23)
          const crest=rim+(cut?0:.24+.25*Math.sin(s*.28+side))+(varied+relief)*Math.sin(Math.PI*ratio)
          const edge=cut?.17:.015
          // 随洞门翼墙向外放坡，坡脚沿着原山脊收窄，避免露出整面垂直的衬砌。
          const flare=smooth(ratio/.42)
          const apron=1-smooth(beyond/(cut?5.7+flare*2.15:6.3+flare*9.15))
          const edgeNoise=(.055*Math.cos(x*.58+s*.31)+.052*Math.sin(s*.38-x*.28))*smooth(ratio/.72)
          const weight=apron*(1-smooth((ratio+edgeNoise-edge)/(1-edge)))
          const height=mix(soil-.71,cut?crest:Math.max(soil-.19,crest),weight)
          const tint=shade.clone().lerp(turf,.53+.3*varied+.12*Math.sin(s*.37))
          if(!cut)tint.lerp(rock,.57*smooth((7-end+s)/6)*smooth((.34-ratio)/.31))
          else tint.lerp(soilTone,smooth((ratio-.45)/.55)*.54)
          add(x,height,tint)
          if(entry && (inner || end-s>27))continue
          if(x<shoulder+2.85 || weight<.12 || height<soil+.45 || rng()>.32)continue
          if(roads.occupied(p.x,p.z,height,2.38))continue
          plants.push(new T.Vector3(p.x,height,p.z))
        }
        const prior=previous
        previous=base
        if(prior<0)continue
        for(let j=0;j<width-1;j++){
          if(!cut && i>steps && j<3)continue
          const p=prior+j,q=base+j
          if(side>0)indices.push(p,q,p+1,p+1,q,q+1)
          else indices.push(p,p+1,q,p+1,q+1,q)
        }
        if(cut && i>=0 && i<=steps){
          const toe=positions.length/3
          const rib:T.Vector3[]=[]
          for(let j=0;j<=3;j++){
            const x=3.43+cover*.86*j/3
            const y=frame.y+cover*j/3
            add(x,y,turf.clone().lerp(shade,.33+.17*Math.sin(.28*s+j*.49)+.12*Math.cos(.53*s-j)))
            const p=frame.local((x-.033)*sign,0)
            p.y=y+.041
            rib.push(p)
            if(j===0 || !i)continue
            const a=toe-1+j,b=previousToe-1+j
            if(side>0)indices.push(b,a,b+1,b+1,a,a+1)
            else indices.push(b,b+1,a,b+1,a+1,a)
          }
          previousToe=toe
          ribs.push(rib)
          if(!i || i===steps){
            // 路堑端面用收窄的灰石翼墙，随坡顶落到轨旁。
            const edge=positions.length/3
            for(const p of [rib[0],rib[3]]){
              vertex(p,p.x,0,rock)
              const v=p.clone()
              v.y=roads.elevation(v.x,v.z)-1.2
              vertex(v,p.x,p.y-v.y,rock)
            }
            indices.push(edge,edge+1,edge+2,edge+2,edge+1,edge+3)
          }
        }
        // 桥台内缘收口。露天处只有边坡，不能在两幅高架之间生成一堵横墙。
        if((!cut && i>steps) || (cut && (i<=0 || i>steps))){
          const p=base+(cut?0:3),q=prior+(cut?0:3)
          const lower=positions.length/3
          for(const k of [q,p]){
            const v=new T.Vector3().fromArray(positions,k*3)
            const floor=roads.elevation(v.x,v.z)-1.21
            vertex(v,uv[2*k],0,rock)
            const depth=v.y-floor
            v.y=floor
            vertex(v,uv[2*k],depth,rock.clone().multiplyScalar(.69))
          }
          indices.push(lower,lower+1,lower+2,lower+2,lower+1,lower+3)
        }
      }
    }
  }
  if(!indices.length)return
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return {geometry,plants,seed,lattice}
}
