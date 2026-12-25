import * as T from 'three'
import { type Materials } from './primitives'
import type { TerraceBed } from './terrace'
import type { CrossingRail } from './railway-bridges'
import type { Road } from './roads'
import type {JunctionSheet,Roadbed,StreetSites} from './road-plan'
import {gridElevation} from './terrain-grid'
import type {StationTram} from './tram-paving'
import type {LocalStreetEnd,WalkAccess} from './street-access'

/** 同一车站的道路可以分层。同层路口共用路床，匝道与下面的街道分别取高。 */
export interface StationPaving {
  name:string
  sources?:number[] // 由 OSM 桥跨索引匹配出的原道路编号
  // 第 0 层保留地面道路，后续各层只收录本层的原路段索引。
  rows?:Record<string,number[]>
  widths?:Record<string,Record<number,number>> // 两条平行路的可用净宽，单位米
  // 桥头步道按路缘绕行。保留原始道路行号，每行给出包含首尾在内的 X/Z 折线。
  walks?:Record<string,Record<number,number[]>>
  // 桥头与辅路共面时仅铺一次。每行含原三角面序号和未被邻路覆盖部分的 X/Z。
  joins?:number[][]
  anchors?:number[] // 另一层的共面接地点，按 X/Y/Z 存储。stationTies 中负序号引用此表。
  // 仅覆盖与原地形不同的道路小格。单位和对角线方向与 slopes 相同。
  surfaces:Record<string,{divisions:number;cells:Record<number,number[]>}>
  // 两端在同层路面上的顶点序号和毫米墙高，最后一项标明是否为桥缘。
  sides?:number[]
  // 柱心 X/Z、柱底、柱顶，单位为毫米。
  columns?:number[]
  // 两个柱心 (X/Z/底高) 和横梁顶部。跨过轨道或下层街道时两侧落柱。
  frames?:number[]
}

/** 洞门前保留实测的弯道。每个断面为中心 X/Y/Z、右侧半宽向量 X/Z、横向高差，单位毫米。 */
export interface StationPassage {
  row:number
  end:0|1
  way:number
  covered:boolean
  // 原路内退、地面向前接长、架空引道或仅负责路面导向的一幅路。
  mode:'inset'|'ground'|'ramp'|'guide'
  sharesWith?:number // 这一幅负责绘制共用洞门，记录另一幅的 OSM way 编号。
  sharedWith?:number // 这一幅只画进洞标线，借用对向道路的门楣和翼墙。
  // 贯通的双向公路通道。每个断面按毫米存中心 X/Z、横向半宽向量、墙脚、净顶、左右放坡宽和覆土厚度。
  gallery?:{first:number;last:number;rows:number[]}
  floor:number[]
  inner:number[]
  height:number
  compact:boolean
  through?:boolean // 两处洞口贯通，inner 接对侧门楣或连续衬砌，不加洞底远景面
  clearance:number // 两侧各自的净宽余量，毫米
  seam?:number[] // 引桥接缝沿路宽所占比例和该点真实高程（米）
  bank?:number[] // 洞顶覆土的起止里程、后坡长度、顶宽的一半、两侧坡脚宽和起拱高度，毫米
}

export interface GeoTile {
  c:number[] // 左上、右上、左下、右下四角的东向、南向坐标
  e:number[] // 底图高程，单位 0.2 米
  // 仅坡地单元细分。键为原网格行优先单元号，每格保存 (divisions+1)² 个相对底图的厘米高差。
  slopes?:{divisions:number;cells:Record<number,number[]>}
  // 每个挡墙断面为里程、坡脚、墙顶、埋入后坡的三维坐标，单位厘米。
  slopeWalls?:{rail:boolean;rows:[number,number,number,number,number,number,number,number,number,number][]}[]
  // 靠山住宅低侧的实体台地。楼号、墙中点 X/Z、万分之一弧度朝向、半长、深度、底和顶，长度均为厘米。
  aprons?:[number,number,number,number,number,number,number,number][]
  shore?:{
    skip:number[] // 地形中被水域覆盖或切开的三角形编号
    points:number[] // 岸线顶点，毫米坐标 x y z、百万分之一纹理坐标 u v
    indices:number[]
    edges:number[] // 起点、终点、河面高程厘米
  }
  b:number[][] // 原地面、楼高、建筑轮廓
  waterPlots?:number[] // 由水面与整栋占地求交得出的离岸轮廓。保留源楼号供核对。
  berths?:{way:number;kind:'walk'|'pier'|'pontoon';level:number;points:number[][]}[]
  surveyed?:Record<number,[number,string]> // 增量导入的楼栋索引，值为 OSM 轮廓编号和建筑用途
  roofFinish?:Record<number,'bands'|'array'|'slate'|'tiles'|'pale'> // 影像可辨的屋面，按楼栋编号记录
  towerBases?:Record<number,[number,number]> // 上层轮廓对应的裙楼序号、露出裙楼的起始标高（米）
  /** 地面车库按车道切开，完整顶板在其上跨越下层道路。院内住宅以板顶为首层基准。 */
  courts?:{
    way:number
    top:number
    thickness:number
    outline:number[]
    pads:number[]
    towers:{way:number;storeys:number;outline:number[]}[]
    gardens:[number,number][]
    entrances:[number,number][]
    gateHalf?:number // 由驾驶图上层便道的最后一个斜截面确定
  }[]
  /** 站房落在下层单轨的独立支座上。轨面和各排柱脚为地图标高，单位为米。 */
  crossingStation?:{
    index:number
    axis:[number,number,number,number] // x, z, 朝向, 轨面
    columns:[number,number,number][] // 沿站房里程，左右柱脚
    tracks:CrossingRail[]
    bearingRange:number // 单个支柱占地范围内地面的最大起伏
  }
  footings?:number[] // 每栋楼底下地面的最低、最高标高，单位为厘米
  terraces?:Record<string,number[][]> // 陡坡分栋。每段含两项标高和单独的轮廓
  r:number[][] // 站外道路宽度、两端三维坐标和有符号车道数，步道为 0
  stationAccess?:Record<number,number> // 与原街道衔接的乡道，按路段序号保留 OSM 编号
  stationBores?:Record<number,number> // 接通两个洞口的车行道，按路段序号保留 OSM 编号
  stationApproaches?:Record<number,number[]> // 洞口接坡调整前的通道 OSM 编号及原始路段，供同范围复测
  stationEnds?:LocalStreetEnd[]
  walkAccess?:WalkAccess[]
  // 独立于地面的桥面。保留原路段索引供树木、台地和单轨桥墩避让。
  stationDecks?:(Road & {rows:number[];sources:number[]})[]
  // 连续桥面由主地块持有。邻块只保留应从地表铺装跳过的路段编号。
  stationDeckLinks?:number[]
  stationPaving?:StationPaving[] // 一份站区仅由一个地块持有，邻块通过道路索引参与
  stationTies?:number[][] // 每层的长边索引和邻面已存在的分割点，消除单精度细缝
  stationPassages?:StationPassage[]
  stationTrams?:StationTram[] // 归属当前站区的路中电车，包括换乘站的两条轨道
  t:number[][] // 绿地树木
  forest?:string // 高密度林木数据按站间地块独立加载
  pineDetails?:{street?:number[];forest?:number[]} // 两组分别指向本块行道树、密林的记录编号
  ways?:[number,number,number][] // 道路索引、起点和终点
  junctions?:JunctionSheet
  roadbed?:Roadbed
  streetSites?:StreetSites
  railBridges?:CrossingRail[] // 归属交点所在的地块，跨地块时不重复建桥
  railBuildings?:number[] // 仅当前换乘线路的站房和轨道占用的旧楼轮廓
  railExclude?:{street:number[];grove:number[];forest:number[];planted:number[]} // 与上跨铁路实际相交的树冠
  frontages?:[number,number,number,number,number,string][] // 临街入口的 X、Y、Z、朝向、最大宽度、附近业态
  wallShade?:{full:Uint8Array;low:Uint8Array} // 电车街两档建筑阴影。树影绘制在独立副本上。
  verge?:TramVerge
  cnBeds?:TerraceBed[] // 坡地高差形成的挡墙花台
  cnPlants?:number[][] // 重庆补植。横坐标分米、地高厘米、纵坐标分米、树高厘米、树形
  cnExclude?:{street?:number[];grove?:number[];forest?:number[]} // 被道路、建筑或双轨占用的旧植株索引
  grove?:number[] // 10 米土地覆盖分类采样的近景林地，坐标以分米计
}

export interface TramVerge {
  plants:[number,number,number,number,number][] // 树根 X、Y、Z，株高和树种
  beds:[number,number,number,number][] // 花池土面中点和旋转角
}

const loader=new T.TextureLoader()
export function streetImage(id:string) {
  const folder=id==='0901190012240520122152615AR'?'refined-street':'street'
  return `/world/${folder}/${id}.webp`
}
export function streetMap(m:Materials,id:string,ready:()=>void,failed:()=>void) {
  const key='street'+id
  let material=m.textures.get(key) as T.MeshBasicMaterial|undefined
  if(material){
    if(material.map?.image)ready()
    return material
  }
  const map=loader.load(streetImage(id),ready,undefined,failed)
  map.wrapS=T.RepeatWrapping
  map.anisotropy=4
  map.colorSpace=T.SRGBColorSpace
  material=new T.MeshBasicMaterial({
    map,side:T.BackSide,toneMapped:false,
  })
  m.textures.set(key,material)
  return material
}

/** 在三角网的同一个三角形上取样，避免用双线性插值时车和楼脚悬空。 */
export function groundAt(tile:GeoTile,x:number,z:number,textureUV?:T.Vector2) {
  const {c}=tile
  const a=c[2]-c[0], b=c[4]-c[0], d=c[3]-c[1], f=c[5]-c[1]
  const det=a*f-b*d
  const baseU=((x-c[0])*f-(z-c[1])*b)/det
  const baseV=((z-c[1])*a-(x-c[0])*d)/det
  // 经纬网投影到本地米制坐标后，右下角会偏离平行四边形约 10 厘米。
  // 用构造地表网格时的四个角反求坐标，否则交界两侧都会把同一点判到块外。
  const dx=c[6]-c[4]-a,dz=c[7]-c[5]-d
  const skewU=(dx*f-dz*b)/det
  const skewV=(dz*a-dx*d)/det
  let u=baseU,v=baseV
  for(let pass=0;pass<3;pass++){
    const uv=u*v
    u=baseU-skewU*uv
    v=baseV-skewV*uv
  }
  // 洞顶护坡与地块共用航片，跨出一块时保留延伸到相邻图块的纹理坐标。
  textureUV?.set(u,1-v)
  if(u< -1e-10 || v< -1e-10 || u>1+1e-10 || v>1+1e-10)return undefined
  u=Math.max(0,Math.min(1,u))
  v=Math.max(0,Math.min(1,v))
  return gridElevation(tile,u,v)
}

export function terrainHeight(tiles:Record<string,GeoTile>,x:number,z:number) {
  for(const tile of Object.values(tiles)){
    const h=groundAt(tile,x,z)
    if(h!==undefined) return h
  }
  return 0
}

