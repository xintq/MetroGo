import * as T from 'three'
import { Batch, type Materials, type XYZ, mix, smooth } from './primitives'
import { RailFrame, type Track } from './track'
import type { RoadSpace } from './viaduct'
import { atmosphere, landscapeHaze } from './weather'

/** 岸线按 OSM 多边形与轨道中心线相交的位置标定。各支承点按线路首站的测绘里程定位。
 * main 是主跨的两端。墩间距参考公开桥跨资料，纵向位置、塔高、色彩按沿线地形拟合。 */
export interface Crossing {
  name:string
  from:number
  to:number
  design:'arch'|'truss'|'cable'|'box'|'suspension'|'strut'
  color:number
  supports:number[]
  main:[number,number]
  height?:number
  roadAbove?:boolean
  /** 同层车道桥面相对正向轨道中线的左右外缘。 */
  sideDeck?:[number,number]
  upperHalf?:number
  centralStays?:boolean
  median?:[number,number]
  singleTower?:boolean
  splitRoad?:boolean
}
export const crossings:Record<string,Crossing[]>={
  cq1:[{name:'璧南河',from:43126,to:43255,design:'box',color:0x9ca7a5,
    main:[43149,43231],supports:[43149,43231]}],
  cq2:[{name:'鱼洞长江大桥',from:26812,to:27762,design:'box',color:0x9ca7a5,sideDeck:[-15.3,15.3],
    main:[27027,27287],supports:[26882,27027,27287,27547,27692]}],
  cq3:[
    {name:'菜园坝长江大桥',from:23450,to:24485,design:'arch',color:0xc43c28,roadAbove:true,upperHalf:18.25,
      main:[23745,24165],height:85,supports:[23524,23632,23745,24165,24277,24394]},
    {name:'渝澳大桥轨道专用桥',from:26184,to:26570,design:'box',color:0x96a6a4,
      main:[26325,26485],supports:[26325,26485,26536]},
  ],
  cq5:[{name:'红岩村嘉陵江大桥',from:26134,to:26742.9,design:'cable',color:0x9daeb7,roadAbove:true,
    upperHalf:14.5,sideDeck:[-11.98,12.42],centralStays:true,
    main:[26235,26610],height:94,supports:[26235,26610,26670]}],
  cq6:[
    {name:'东水门长江大桥',from:11816,to:12477,design:'cable',color:0xd54d2a,roadAbove:true,upperHalf:12.45,centralStays:true,median:[-2.8,-1.98],
      main:[11930,12375],height:109,supports:[11930,12375]},
    {name:'千厮门嘉陵江大桥',from:13396,to:13985,design:'cable',color:0xd95327,roadAbove:true,upperHalf:12,centralStays:true,
      main:[13638,13950],height:93,singleTower:true,median:[-1.42,.26],supports:[13452,13638,13950]},
    {name:'蔡家嘉陵江轨道大桥',from:37702,to:38306,design:'cable',color:0xbacaca,
      main:[37879,38129],height:39,supports:[37744,37879,38129,38264]},
  ],
  cq9:[{name:'嘉华轨道专用桥',from:8848,to:9410,design:'box',color:0x909fa3,
    main:[9041,9293],supports:[8903,9041,9293,9356]}],
  cq10:[
    {name:'南纪门长江轨道大桥',from:4993,to:5877,design:'cable',color:0xd35a43,
      main:[5200,5680],height:116,supports:[5019,5200,5680,5855]},
    {name:'曾家岩嘉陵江大桥',from:8619,to:9009,design:'truss',color:0x8ba9ad,roadAbove:true,upperHalf:11.5,
      main:[8680,8950],supports:[8680,8950]},
  ],
  cq15:[
    {name:'御临河大桥',from:1586,to:1910,design:'box',color:0x9aaba9,roadAbove:true,upperHalf:13.6,splitRoad:true,
      main:[1668,1788],supports:[1668,1788,1860]},
    {name:'廖家溪轨道专用桥',from:46530,to:47012,design:'strut',color:0x8eabb3,
      main:[46637,46882],supports:[46637,46882,46946]},
  ],
  cq18:[
    {name:'白居寺长江大桥',from:9126,to:10254,design:'cable',color:0xb6b9b7,roadAbove:true,upperHalf:20,
      main:[9358,10018],height:135,supports:[9225,9358,10018,10151]},
    {name:'李家沱长江复线桥',from:15634,to:16619,design:'cable',color:0xbfc4c9,sideDeck:[-23.35,7.63],
      main:[15915,16369],height:97,supports:[15713,15816,15915,16369,16470,16573]},
  ],
  cqgb:[{name:'后河',from:10553,to:10664,design:'box',color:0x929e9f,
    main:[10571,10642],supports:[10571,10642]}],
  cqloop:[
    {name:'高家花园嘉陵江轨道大桥',from:4951,to:5434,design:'cable',color:0xa1adba,
      main:[5024,5364],height:76,supports:[5024,5364]},
    {name:'朝天门长江大桥',from:20387,to:21212,design:'arch',color:0xc73928,roadAbove:true,
      upperHalf:18.25,sideDeck:[-17.41,12.44],main:[20560,21112],height:119,supports:[20456,20560,21112,21203]},
    {name:'鹅公岩轨道专用桥',from:34584,to:35686,design:'suspension',color:0xa9aeb6,
      main:[34826,35426],height:84,supports:[34616,34826,35426,35636]},
  ],
}

export function crossingAt(track:Track,d:number) {
  const ranges=crossings[track.line.id]
  if(!ranges)return
  const s=track.chainage(d)
  return ranges.find(b=>s>=b.from && s<b.to)
}

/** 给一整座桥建立统一的局部坐标。始发站和返程方向不改变桥梁造型与支承位置。 */
export function riverFrame(track:Track,at:number){
  const d=track.distanceAt(at)
  const f=track.deckFrame(d)
  const mid=f.local(-track.gap(d)*.5,0)
  const reverse=track.stops[0].index>track.stops.at(-1)!.index
  // 桥塔竖直，不能随轨面纵坡倾斜。桥面节段的俯仰由首尾两个断面独立计算。
  return new RailFrame(mid.x,mid.z,f.yaw+(reverse?Math.PI:0),mid.y)
}

export interface RiverSupport {
  at:number
  base:number
  frame:RailFrame
  width:number
  length:number
  tower:boolean
}

/** 柱脚逐角测地形。桥下的江面可以高于或低于地表网格，柱底须同时没入水面和河床。 */
export function riverSupports(track:Track,cross:Crossing,roads:RoadSpace){
  const water=track.rivers.map(row=>({level:row[0],contains:riverBanks([row])}))
  return cross.supports.map(at=>{
    const f=riverFrame(track,at)
    const tower=(cross.design==='cable' || cross.design==='suspension') &&
      (at===cross.main[0] || (!cross.singleTower && at===cross.main[1]))
    const width=tower?4.6:4.16
    const length=tower?4.92:4.6
    let base=Infinity
    for(const x of [-width*.5,0,width*.5])for(const z of [-length*.5,0,length*.5]){
      const foot=f.local(x,0,z)
      base=Math.min(base,roads.elevation(foot.x,foot.z))
      for(const row of water)if(row.contains(foot.x,-Infinity,foot.z))base=Math.min(base,row.level)
    }
    const fallback=f.y-Math.max(13,track.drop(track.distanceAt(at))+14)
    base=Math.min(f.y-5,Number.isFinite(base)?base-1.95:fallback)
    return {frame:f,at,base,width,length,tower}
  })
}

/** 区间横梁与车站侧站台共用桥面。在曾家岩、铜元局和牛角沱站头，桁架要让开整座站台。 */
function halfBeam(track:Track,at:number){
  const d=track.distanceAt(at)
  const station=track.nearest(d)
  const outside=Math.abs(d+track.trainLength*.5-station.distance)-track.trainLength*.5
  const shoulder=station.right?6.18*smooth((51-outside)/28):0
  return track.gap(d)*.5+3.36+shoulder
}

const xyz=(p:T.Vector3)=>p.toArray() as XYZ

/** 沿测绘中心线逐段搭接。普通公轨合建桥只绘制公路下面的承重层，路面与车辆由路网提供。 */
function deck(b:Batch,track:Track,cross:Crossing){
  const {color,from,to,roadAbove,upperHalf,sideDeck}=cross
  // 菜园坝北岸的分流匝道从公路层沿两侧降到江岸。这里保留两条开口，不能横铺一整块顶板。
  const ramp=(at:number)=>cross.design==='arch' && track.line.id==='cq3' && at>=24094 && at<=24251
  const mono=track.line.kind==='monorail'
  const count=Math.ceil((to-from)/4)
  for(let i=0;i<count;i++){
    const start=mix(from,to,i/count)
    const end=mix(from,to,(i+1)/count)
    const at=(start+end)*.5
    const first=riverFrame(track,start),last=riverFrame(track,end)
    const pos=riverFrame(track,at)
    const length=Math.hypot(last.x-first.x,last.y-first.y,last.z-first.z)
    const yaw=Math.atan2(first.x-last.x,first.z-last.z)
    const pitch=Math.asin((last.y-first.y)/length)
    const span=length+.18
    b.at(pos.x,pos.y,pos.z,yaw,1,pitch)
    const half=halfBeam(track,at)
    const left=Math.min(-half,sideDeck?.[0]??0)
    const right=Math.max(half,sideDeck?.[1]??0)
    const center=(left+right)*.5
    const width=right-left
    const railTop=mono?-1.447:-1.73
    b.box(0x89989b,center,-1.936,0,width,.55,span)
    b.box(0x697b7e,0,railTop-.16,0,half*2-.45,.33,span+.035)
    if(sideDeck){
      // 道路面标高为轨面上方约 23 厘米，道路自己的铺装厚度为 90 厘米。
      for(const sign of [-1,1]){
        const edge=sign<0?-left:right
        if(edge<half+.63)continue
        const reach=edge-half+.14
        b.box(0x99a6a4,sign*(half+reach*.5-.14),-1.26,0,reach,1.29,span+.075)
        b.box(color,sign*(edge-.138),-1.024,0,.33,1.614,span+.08)
      }
    }
    for(const side of [-1,1]){
      const x=side*half
      b.box(color,x,-2.14,0,.57,.72,span+.16)
      if(!roadAbove)continue
      b.box(color,x,7.68,0,.64,.65,span+.17)
    }
    if(upperHalf){
      const roadWidth=Math.max(upperHalf,half+.56)
      if(cross.splitRoad){
        for(const side of [-1,1]){
          const x=side*(roadWidth*.5+.32)
          b.box(0xa6b2b1,x,8.35,0,roadWidth-.66,.71,span+.18)
          b.box(0x515e64,x,8.83,0,roadWidth-.68,.29,span+.19)
          for(const s of [-1,1])b.box(0xc0c7c4,x+s*(roadWidth*.5-.56),9.35,0,.26,.88,span+.14)
          for(const dx of [-2.03,2.03])b.box(0xe4e9d7,x+dx,8.997,0,.12,.026,2.68)
        }
      }else if(ramp(at)){
        b.box(0x869599,-.73,8.214,0,20.56,.541,span+.2)
        b.box(0x6d7f87,-.73,8.67,0,20.21,.42,span+.19)
        for(const s of [-1,1])b.box(color,s*roadWidth,8.42,0,1.26,.87,span+.18)
      }else{
        b.box(0x869599,0,8.214,0,2*roadWidth,.541,span+.2)
        b.box(0x6d7f87,0,8.67,0,2*roadWidth-.38,.42,span+.19)
        for(const s of [-1,1]){
          b.box(color,s*roadWidth,8.42,0,.45,.87,span+.18)
          b.box(0xd0d5c8,s*roadWidth,9.34,0,.17,.89,span+.22)
        }
      }
    }
  }
  // 斜腹杆两端取各自的真实断面，区块分界、反向或曲线都不会改变桁架节距。
  const panels=Math.ceil((to-from)/(roadAbove?11.8:15.5))
  for(let i=0;i<=panels;i++){
    const at=mix(from,to,i/panels)
    const f=riverFrame(track,at)
    const half=halfBeam(track,at)
    f.batch(b)
    if(mono)for(const side of [-1,1]){
      b.box(0x727d7b,side*2.25,-1.574,0,1.19,.23,1.41)
    }
    const width=sideDeck?sideDeck[1]-sideDeck[0]:half*2+.72
    const middle=sideDeck?(sideDeck[1]+sideDeck[0])*.5:0
    b.box(color,middle,-2.262,0,width,.61,.65)
    if(!roadAbove)continue
    b.box(color,0,7.611,0,ramp(at)?19.62:Math.max(half,upperHalf!)*2,.634,.62)
    for(const s of [-1,1])b.box(color,s*half,2.67,0,.51,9.756,.56)
    if(i===panels)continue
    const next=mix(from,to,(i+1)/panels)
    const other=riverFrame(track,next)
    b.at()
    for(const s of [-1,1]){
      const a=f.local(s*half,i%2?7.68:-2.06)
      const z=other.local(s*halfBeam(track,next),i%2?-2.06:7.68)
      b.beam(color,xyz(a),xyz(z),.46)
    }
  }
}

function piers(b:Batch,cross:Crossing,sites:RiverSupport[]){
  for(const {at,frame:f,base,width,length,tower} of sites){
    const high=f.y-base
    const half=cross.design==='box' && !cross.roadAbove?5.36:7.25
    const column=0x9ca9aa
    b.at(f.x,f.y,f.z,f.yaw)
    const depth=high-3.1
    if(cross.splitRoad){
      // 御临河主桥双肢外倾，横向联结梁置于轨面下方。
      for(const s of [-1,1]){
        b.beam(column,[s*1.04,-high,0],[s*4.2,-3.14,0],1.85)
        b.beam(0xacb9bb,[s*1.04,-high,1.01],[s*4.2,-3.14,1.01],1.55)
      }
      b.box(0xb2bcb9,0,-high*.54,.5,6.1,1.11,2.64)
    }else{
      b.box(column,0,-3.1-depth*.5,0,width,depth,length)
      for(const s of [-1,1]){
        b.box(0xb2bebb,s*width*.44,-3.1-depth*.5,0,width*.186,depth,length+.18)
        b.box(0x748788,s*width*.2,-3.1-depth*.5,length*.5,.34,depth*.96,.094)
      }
    }
    const left=cross.sideDeck?.[0]??-half
    const right=cross.sideDeck?.[1]??half
    const horizontal=(left+right)*.5
    const widthTop=right-left
    b.box(0xaebabb,horizontal,-3.094,0,widthTop,1.54,5.63)
    b.box(0x687a80,horizontal,-2.26,0,widthTop-.19,.43,4.78)
    for(const s of [-1,1]){
      const reach=s<0?left:right
      const length=Math.max(3,Math.min(11,depth*.65))
      b.beam(column,[0,-length-2.27,0],[reach*.81,-3.37,0],tower?2.16:1.75)
    }
    if(cross.design==='strut'){
      for(const sign of [-1,1]){
        const reach=Math.min(at-cross.from,cross.to-at,44)
        if(reach<20)continue
        for(const side of [-1,1]){
          b.beam(0x8c9c9b,[side*1.1,-Math.min(32,high*.65),0],[side*3.13,-2.66,sign*reach],1.86)
        }
      }
    }
  }
}

function arch(b:Batch,track:Track,cross:Crossing){
  const {main:[start,end],color,height,upperHalf}=cross
  const n=Math.ceil((end-start)/8.5)
  const crown=(u:number)=>4*u*(1-u)*height!
  const point=(u:number,side:number,offset=0)=>{
    const f=riverFrame(track,mix(start,end,u))
    const y=crown(u)
    return f.local(side*(upperHalf!+.58-y*.028),8.54+y+offset)
  }
  b.at()
  for(let i=0;i<n;i++){
    const u=i/n,v=(i+1)/n
    const center=crown(u)
    for(const s of [-1,1]){
      const low=point(u,s),high=point(v,s)
      b.beam(color,xyz(low),xyz(high),1.71)
      b.beam(color,xyz(point(u,s,4.08)),xyz(point(v,s,4.08)),1.54)
      b.beam(color,xyz(point(u,s,i%2?0:4.08)),xyz(point(v,s,i%2?4.08:0)),.72)
      if(i%2===0 && center>3){
        const anchor=low.clone()
        anchor.y-=center
        b.beam(0xe7d2b4,xyz(low),xyz(anchor),.204)
      }
    }
    if(i%3===0 && center>11){
      b.beam(color,xyz(point(u,-1,2.12)),xyz(point(u,1,2.12)),.92)
      b.beam(color,xyz(point(u,-1,2.12)),xyz(point(v,1,2.12)),.39)
    }
  }
}

/** 索塔两腿在公路外侧，所有跨车道的横梁都在最高车顶以上。 */
function towers(b:Batch,cross:Crossing,sites:RiverSupport[]){
  const height=cross.height!
  const central=cross.centralStays
  const paint=cross.design==='suspension'?0xc9cfcb:0xb6bfbf
  const outside=cross.upperHalf?cross.upperHalf+1.65:cross.design==='suspension'?9.1:8.51
  const x1=cross.sideDeck && !cross.roadAbove?cross.sideDeck[0]-1.28:-outside
  const x2=cross.sideDeck && !cross.roadAbove?cross.sideDeck[1]+1.28:outside
  const top=(x:number)=>central?0:x*.854
  const waist=central?height*.49:height*.86
  for(const site of sites.filter(p=>p.tower)){
    const {frame:f}=site
    b.at(f.x,f.y,f.z,f.yaw)
    b.box(0xb7c0bb,(x1+x2)*.5,-2.72,0,x2-x1+3.62,1.485,5.88)
    for(const x of [x1,x2]){
      const shoulder=cross.roadAbove?16.8:7.4
      b.box(paint,x,(shoulder-2.47)*.5,0,2.845,shoulder+2.68,4.587)
      b.beam(paint,[x,shoulder-.47,0],[top(x),waist,0],3.24)
      if(!central){
        b.box(paint,top(x),(height+waist)*.5,0,2.96,height-waist+.61,4.09)
        b.box(0xe0e5dd,top(x),height+.352,0,3.39,.38,4.6)
        b.box(0xe45637,top(x),height+.72,0,.406,.32,.412,b.m.flat)
      }
    }
    if(central){
      b.box(paint,0,(height+waist)*.5,0,4.324,height-waist+1.68,5.46)
      b.box(cross.color,0,(height+waist)*.5,2.74,.81,height-waist,.103)
      b.box(0xe45637,0,height+1.09,0,.54,.42,.46,b.m.flat)
    }else{
      b.box(paint,top((x1+x2)*.5),height*.918,0,top(x2-x1),2.02,3.71)
    }
  }
  return {x1,x2,top}
}

function cableStays(b:Batch,track:Track,cross:Crossing,sites:RiverSupport[]){
  const {x1,x2,top}=towers(b,cross,sites)
  const [first,second]=cross.main
  const height=cross.height!
  b.at()
  for(const site of sites.filter(p=>p.tower)){
    const at=site.at
    for(const direction of [-1,1]){
      const inside=at===first?direction>0:direction<0
      const extent=direction<0?at-cross.from:cross.to-at
      const reach=inside && !cross.singleTower?(second-first)*.486:Math.min(extent-6,second-first-9)
      const count=Math.max(2,Math.round(reach/15))
      for(let j=1;j<=count;j++){
        const portion=j/count
        const length=16+(reach-16)*portion
        const target=riverFrame(track,at+direction*length)
        const y=height*(.555+portion*.422)
        for(const x of cross.centralStays?[0]:[x1,x2]){
          const median=cross.median?mix(...cross.median,(at+direction*length-cross.from)/(cross.to-cross.from)):0
          const anchor=target.local(x===0?median:x-Math.sign(x)*1.62,cross.roadAbove?8.66:-.61)
          const u=Math.min(1,Math.max(0,(y-7.4)/(height*.86-7.4)))
          const tower=site.frame.local(x===0?0:mix(x,top(x),u),y)
          b.beam(0xe5e6db,xyz(anchor),xyz(tower),.194)
        }
      }
    }
  }
}

function suspension(b:Batch,track:Track,cross:Crossing,sites:RiverSupport[]){
  const {x1,x2,top}=towers(b,cross,sites)
  const height=cross.height!
  const [first,second]=cross.main
  const anchors=cross.supports
  b.at()
  for(const x of [x1,x2]){
    for(let i=0;i<anchors.length-1;i++){
      const left=anchors[i],right=anchors[i+1]
      const middle=left===first && right===second
      const count=Math.round((right-left)/10)
      const cable=(t:number)=>{
        const u=left===first?t:left===second?1-t:t
        const y=middle?height-4*t*(1-t)*(height-12.5):1.24+(height-1.24)*(.46*u+.54*u*u)
        return {p:riverFrame(track,mix(left,right,t)).local(top(x),y),y}
      }
      let prev=cable(0)
      for(let j=1;j<=count;j++){
        const node=cable(j/count)
        b.beam(0x80939a,xyz(prev.p),xyz(node.p),.754)
        if(j<count){
          const foot=node.p.clone()
          foot.y-=node.y+1.07
          b.beam(0xb3c3c4,xyz(foot),xyz(node.p),.16)
          b.beam(0x738a8c,xyz(foot),xyz(riverFrame(track,mix(left,right,j/count)).local(Math.sign(x)*5.1,-1.97)),.46)
        }
        prev=node
      }
    }
  }
}

/** 公轨合建桥的梁体和路面共用地景雾效。单独持有材质，保持隧道与车身原有的近景雾。 */
function bridgeFinish(m:Materials) {
  const key='跨水桥梁地景雾'
  const cached=m.textures.get(key)
  if(cached)return cached
  const finish=m.lit.clone()
  finish.customProgramCacheKey=()=>key
  finish.onBeforeCompile=shader=>{
    shader.uniforms.bridgeAir=atmosphere.airColor
    shader.uniforms.bridgeHaze=atmosphere.cloudHaze
    shader.vertexShader='varying vec3 bridgeView;\n'+shader.vertexShader
      .replace('#include <project_vertex>','#include <project_vertex>\nbridgeView=mvPosition.xyz;')
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <fog_pars_fragment>',`
        varying vec3 bridgeView;
        uniform vec3 bridgeAir;
        uniform float bridgeHaze;
        ${landscapeHaze}`)
      .replace('#include <fog_fragment>','')
      .replace('#include <colorspace_fragment>',`
        gl_FragColor.rgb=mix(gl_FragColor.rgb,bridgeAir,landscapeFog(length(bridgeView),bridgeHaze));
        #include <colorspace_fragment>`)
  }
  m.textures.set(key,finish)
  return finish
}

/** 桥塔、主缆和桥面作为整座桥加载，避免切换方向或回望时只剩半座桥。 */
export function buildRiverBridge(m:Materials,track:Track,cross:Crossing,roads:RoadSpace){
  const group=new T.Group()
  group.name=cross.name
  const sites=riverSupports(track,cross,roads)
  const b=new Batch(m)
  deck(b,track,cross)
  piers(b,cross,sites)
  if(cross.design==='arch')arch(b,track,cross)
  if(cross.design==='cable')cableStays(b,track,cross,sites)
  if(cross.design==='suspension')suspension(b,track,cross,sites)
  b.finish(group)
  for(const mesh of group.children){
    mesh.userData.riverBridge=cross.name
    if(mesh instanceof T.InstancedMesh && mesh.material===m.lit)mesh.material=bridgeFinish(m)
  }
  return group
}

export type UnderWater=(x:number,y:number,z:number)=>boolean

/** 与水面使用同一份外环和岛屿内环，按南北方向分带，林木加载时只检查相交的岸线段。 */
export function riverBanks(rivers:Track['rivers']):UnderWater{
  const bandSize=32
  const banks=rivers.map(([level,rings])=>{
    const bands=new Map<number,{x:number;z:number;end:number;slope:number}[]>()
    let west=Infinity,east=-Infinity
    for(const ring of rings){
      for(let i=0,j=ring.length-2;i<ring.length;j=i,i+=2){
        const x=ring[i],z=ring[i+1],end=ring[j+1]
        west=Math.min(west,x)
        east=Math.max(east,x)
        if(z===end)continue
        const edge={x,z,end,slope:(ring[j]-x)/(end-z)}
        const a=Math.floor(Math.min(z,end)/bandSize),b=Math.floor(Math.max(z,end)/bandSize)
        for(let band=a;band<=b;band++){
          if(!bands.has(band))bands.set(band,[])
          bands.get(band)!.push(edge)
        }
      }
    }
    return {level,bands,west,east}
  })
  return (x,y,z)=>{
    for(const bank of banks){
      if(y>bank.level+.14 || x<bank.west || x>bank.east)continue
      const edges=bank.bands.get(Math.floor(z/bandSize))
      if(!edges)continue
      let inside=false
      for(const edge of edges){
        if((edge.z>z)!==(edge.end>z) && x<edge.x+(z-edge.z)*edge.slope)inside=!inside
      }
      if(inside)return true
    }
    return false
  }
}

export function riverWater(track:Track,m:Materials,night:boolean) {
  const group=new T.Group()
  const seconds={value:0}
  const water=new T.MeshPhongMaterial({color:night?0x112f38:0x427e7d,side:T.DoubleSide,
    shininess:64,specular:0x617c83,emissive:night?0x041219:0x163433})
  water.onBeforeCompile=shader=>{
    shader.uniforms.seconds=seconds
    shader.uniforms.air=atmosphere.airColor
    shader.uniforms.rain=atmosphere.wetness
    shader.vertexShader='varying vec2 river;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      river=position.xz;
    `)
    shader.fragmentShader=`
      uniform float seconds,rain;
      uniform vec3 air;
      varying vec2 river;
      float riverHash(vec2 xy){
        vec3 p=fract(vec3(xy.xyx)*vec3(.1031,.1030,.0973));
        p+=dot(p,p.yzx+33.33);
        return fract((p.x+p.y)*p.z);
      }
      float riverNoise(vec2 st){
        vec2 i=floor(st),f=fract(st);
        f=f*f*(3.-2.*f);
        return mix(mix(riverHash(i),riverHash(i+vec2(1.,0.)),f.x),
          mix(riverHash(i+vec2(0.,1.)),riverHash(i+vec2(1.)),f.x),f.y);
      }
    `+shader.fragmentShader
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec2 p=mat2(.84,-.54,.54,.84)*river;
      vec2 motion=vec2(seconds*.11,seconds*.19);
      float current=riverNoise(p*.015-motion*.16);
      float wave=riverNoise(p*vec2(.084,.27)+current*3.3-motion);
      vec2 ripple=p*vec2(.31,1.52)+vec2(wave,current)*2.46+motion*1.7;
      float mask=1.-smoothstep(.42,1.57,length(fwidth(ripple)));
      float light=riverNoise(ripple);
      float glancing=pow(1.-clamp(normalize(vViewPosition).y+.34,.06,1.),2.);
      outgoingLight=mix(outgoingLight*(.72+.22*current),air,.085+.29*glancing+wave*.061);
      outgoingLight+=vec3(.089,.12,.128)*mask*smoothstep(.57,1.02,light+wave*.13)*(1.+rain*.35);
      #include <opaque_fragment>
    `)
  }
  m.textures.set('两江水面',water)
  for(const [level,rings] of track.rivers){
    const outline=rings.map(ring=>{
      const points:T.Vector2[]=[]
      for(let i=0;i<ring.length;i+=2)points.push(new T.Vector2(ring[i],ring[i+1]))
      return points
    })
    const triangles=T.ShapeUtils.triangulateShape(outline[0],outline.slice(1))
    const vertices=outline.flat().flatMap(v=>[v.x,level,v.y])
    const geometry=new T.BufferGeometry()
    geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
    geometry.setIndex(triangles.flat())
    geometry.computeVertexNormals()
    const mesh=new T.Mesh(geometry,water)
    mesh.name='江面'
    group.add(mesh)
    m.extra.push(geometry)
  }
  return {group,seconds,underWater:riverBanks(track.rivers)}
}
