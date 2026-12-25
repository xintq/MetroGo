import {Group,type Object3D} from 'three'
import {byId} from '../game/network'
import {Batch,smooth,type Materials,type XYZ} from './primitives'
import {Pavement} from './roads'
import {pavingGrids,stationLevels} from './station-roads'
import {terrainHeight,type GeoTile} from './street-projection'
import {GROOVED_RAIL,TRAM_ISLAND,stationTrams,tramPanel,type StationTram,type TramPlatform,type TramSection} from './tram-paving'
import {RoadSpace} from './viaduct'

type Tiles=Record<string,GeoTile>

/** 地面断面与街道共面。引道高度由两股轨道中较短的一侧限坡。 */
export function tramRows(tiles:Tiles,plan:StationTram,rows:[number,number,number,number][]){
  const road=stationLevels(tiles)[0].tiles
  if(rows.length!==plan.rows.length)throw Error('电车轨道和路面断面数量不符')
  return rows.map(([x,,z,offset],i):[number,number,number,number]=>{
    const [u,v,,,distance,level]=plan.rows[i]
    if(Math.abs(distance-offset)>.001)throw Error('电车断面里程不符')
    return [x,level??terrainHeight(road,u,v)+.12,z,offset]
  })
}

/** 上桥之初钢轨仍有少量路拱，随后沿引坡逐渐过渡到平直的桥面。 */
function railHeight(road:Tiles,row:TramSection,side:number){
  const x=row[0]+row[2]*side,z=row[1]+row[3]*side
  const land=terrainHeight(road,x,z)+.12
  const level=row[5]
  if(level===null)return land
  const middle=terrainHeight(road,row[0],row[1])+.12
  const camber=(land-middle)*smooth(1-(level-middle)/3.2)
  return Math.max(land,level+camber)
}

function point(road:Tiles,row:TramSection,side:number,height=0):XYZ {
  return [row[0]+row[2]*side,railHeight(road,row,side)+height,row[1]+row[3]*side]
}

/** 同一组平面断面投影侧墙、桥底与站台。第一、末排保留路面上的全部地形切点。 */
function tramDeck(road:Tiles,plan:StationTram,pavement:Pavement,height:number){
  // 路堤的抬高量在接地处并非线性。两侧地块都按相同格距剖分，避免粗、细网格
  // 的共边两端已经接上，中间额外的高程点却在桥面产生台阶。
  const divisions=Math.max(...Object.values(road).map(tile=>tile.slopes?.divisions??1))
  const grids=pavingGrids(road,divisions)
  const open=new Set(plan.open)
  const {xyz,uv,indices,kerb,walls,shade}=pavement
  function section(i:number,platform?:TramPlatform){
    const from=plan.rows[i],to=plan.rows[i+1]
    if(!platform && from[5]===null && to[5]===null)return
    const base=xyz.length/3,start=indices.length
    const half=platform?.width??plan.half
    const paint={half,rank:platform?TRAM_ISLAND:GROOVED_RAIL,lanes:-2}
    const upper=!platform && open.has(i)
    // 接地的过渡段沿四根轨头各留一条剖分线，横坡的转折不会落在钢轨中间。
    const bands=platform?[0,half]:upper?[-half,half]:[-half,-2.968,-1.532,0,1.532,2.968,half]
    for(let n=1;n<bands.length;n++){
      const strip=tramPanel(plan,i,platform,[bands[n-1],bands[n]])
      for(let k=2;k<strip.length;k++){
        const triangle=[strip[0],strip[k-1],strip[k]]
        for(const draw of grids)draw(pavement,triangle,paint)
      }
    }
    const bottom=kerb.length/3
    const land:number[]=[]
    for(let k=base;k<xyz.length/3;k++){
      const ground=xyz[3*k+1]
      const t=(uv[k*2+1]-from[4])/(to[4]-from[4])
      const across=uv[k*2]
      const side=platform?platform.side*(across+plan.half):across
      const y=railHeight(road,from,side)*(1-t)+railHeight(road,to,side)*t
      const top=Math.max(ground,y)+(platform?height:0)
      xyz[3*k+1]=top
      land.push(ground-.39)
      if(!upper)continue
      kerb.push(xyz[3*k],top-.78,xyz[3*k+2])
      shade.push(.168,.185,.193)
    }
    const below=(k:number)=>upper?xyz[k*3+1]-.78:land[k-base]
    function seal(a:number,b:number){
      const distance=uv[2*a],end=uv[2*b]
      const s=uv[2*a+1],t=uv[2*b+1]
      const along=Math.abs(distance-end)<1.e-6
        && (Math.abs(distance-(platform?0:-half))<1.e-6 || Math.abs(distance-half)<1.e-6)
      const first=platform?platform.first===i:!upper && open.has(i-1)
      const last=platform?platform.last===i+1:!upper && open.has(i+1)
      const across=Math.abs(s-t)<1.e-6 && (first && Math.abs(s-from[4])<1.e-6 || last && Math.abs(s-to[4])<1.e-6)
      if(!along && !across)return
      const edge=kerb.length/3
      for(const k of [a,b]){
        const x=xyz[k*3],z=xyz[k*3+2]
        kerb.push(x,xyz[k*3+1],z,x,below(k),z)
        shade.push(.406,.418,.421,.209,.211,.198)
      }
      walls.push(edge,edge+1,edge+2,edge+2,edge+1,edge+3)
    }
    for(let k=start;k<indices.length;k+=3){
      const a=indices[k],b=indices[k+1],c=indices[k+2]
      if(upper)walls.push(bottom+a-base,bottom+b-base,bottom+c-base)
      seal(a,b)
      seal(b,c)
      seal(c,a)
    }
  }
  for(let i=0;i<plan.rows.length-1;i++)section(i)
  for(const stop of plan.platforms){
    if(stop.mark)continue
    for(let i=stop.first;i<stop.last;i++)section(i,stop)
  }
}

function tramStops(b:Batch,road:Tiles,plan:StationTram,height:number){
  const line=byId[plan.line]
  for(const {side,shelter,mark} of plan.platforms){
    if(!shelter)continue
    const [i,across,width,length]=shelter
    const section=plan.rows[i]
    const [x,z,u,v]=section
    const X=x+side*u*across,Z=z+side*v*across
    const y=mark?terrainHeight(road,X,Z):point(road,section,side*across,height)[1]
    const roof=y+3.45
    b.at(X,roof,Z,Math.atan2(-v,u))
    b.box(0xd0e6ea,0,0,0,width,.19,length)
    b.box(line.color,-side*(width*.5-.056),-.104,0,.112,.29,length+.016)
    const post=side*(width*.5-.205)
    for(const along of [-.402*length,.402*length]){
      const foot=terrainHeight(road,X+u*post-v*along,Z+v*post+u*along)-.25
      const size=roof-foot
      b.pole(0x536974,post,-size*.5,along,.137,size)
      b.box(0x70858a,0,-.153,along,width-.08,.126,.126)
    }
    if(width>1.3){
      b.box(0x9dced2,post,-1.365,0,.068,2.24,length*.78,b.m.glass)
      b.box(0xfaf8ef,post-side*.089,-1.27,0,.091,.96,1.66)
      b.box(line.color,post-side*.141,-.907,0,.033,.194,1.67)
    }
    b.at()
  }
}

function tramApproach(b:Batch,road:Tiles,plan:StationTram,space:RoadSpace){
  const {rows,half}=plan
  const clear=new Set(plan.open)
  let lastPier=-Infinity
  for(let i=0;i<rows.length-1;i++){
    const a=rows[i],c=rows[i+1]
    for(const side of [-1,1]){
      const shift=side*2.25
      b.beam(0x3e4543,point(road,a,shift,5.18),point(road,c,shift,5.18),.046)
      // 护栏在完整离开平交段后开始，栏杆端柱不可占用相邻共面轨槽。
      if(a[5]===null || c[5]===null)continue
      if(plan.platforms.some(p=>p.side===side && i>=p.first && i<p.last))continue
      const edge=side*(half-.086)
      for(const y of [.23,1.11])b.beam(0x659082,point(road,a,edge,y),point(road,c,edge,y),.094)
      const [x,y,z]=point(road,a,edge)
      b.pole(0x658778,x,y+.55,z,.112,1.14)
    }
    if(!clear.has(i) || a[4]-lastPier<25 || a[5]===null || c[5]===null)continue
    const x=(a[0]+c[0])*.5,z=(a[1]+c[1])*.5,y=(a[5]+c[5])*.5
    if(space.occupied(x,z,y,1.89))continue
    const grade=space.elevation(x,z)
    const post=y-grade-.24
    b.at(x,y,z,Math.atan2(-a[3],a[2]))
    b.box(0x9ba9aa,0,-1.015,0,half*1.78,.53,1.94)
    b.box(0x9ca5a6,0,-1.23-post*.5,0,2.41,post,2.06)
    b.at()
    lastPier=a[4]
  }
}

export function stationTramModels(m:Materials,tiles:Tiles,parent:Object3D,plans:StationTram[]=stationTrams(tiles)){
  const group=new Group()
  group.name='站区电车'
  const fixture=new Batch(m)
  const paving=new Pavement()
  const road=stationLevels(tiles)[0].tiles
  const space=RoadSpace.forStation(tiles)
  for(const plan of plans){
    const height=plan.line==='dl201'?.272:.394
    tramDeck(road,plan,paving,height)
    tramApproach(fixture,road,plan,space)
    tramStops(fixture,road,plan,height)
  }
  paving.add(group,m,false,true)
  for(const part of group.children)part.name=part.name==='沿线实景路网'?'电车桥面与站台':'电车梁底与边墙'
  fixture.finish(group)
  parent.add(group)
}
