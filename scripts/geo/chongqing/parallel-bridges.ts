/** 从车上可以看见的相邻公路桥。里程按各幅公路的 OSM 节点顺序计算。
 * 与轨道同桥的正线由 river-city.ts 建造。公路标高和岸边支承是模拟值。
 */
import {strict as assert} from 'node:assert'
import type {Road} from '../../../src/world/roads'
import {NO_OVERHEAD,NO_ROAD_PIER,RoadSpace} from '../../../src/world/viaduct'
import {roadPose} from '../../../src/world/road-flow'
import {riverBanks} from '../../../src/world/river-city'
import {Track} from '../../../src/world/track'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import type {GeoTile} from '../../../src/world/street-projection'

type Range=[number,number]
export interface BridgeRoad{
  name:string
  number:number
  limits:Range
  sites:number[]
  style?:'suspension'|'cable'|'truss'|'strut'
  /** 主跨两端、索塔高出路面的高度、另一索面相对当前车道中心的横向位置。 */
  tower?:[number,number,number,number]
  /** 成对桥面只在其中一片上生成塔和缆索。 */
  companion?:number
  elevation?:number
  /** 变宽的匝道口保留原路面的底板，避免沿分流方向多压一片深箱梁。 */
  beam?:Range
}

export const parallelBridges:Record<string,BridgeRoad[]>={
  cq1:[
    {name:'双碑大桥',number:775,limits:[1002,1528],sites:[1059,1183,1383,1502],elevation:217.5},
    {name:'双碑大桥',number:776,limits:[0,520],sites:[26,145,345,469],elevation:217.5},
  ],
  cq2:[
    {name:'黄花园大桥',number:369,limits:[203,840],sites:[235,370,620,755,816],elevation:229},
    {name:'黄花园大桥',number:370,limits:[377,1009],sites:[401,462,597,847,950],elevation:229,beam:[377,966]},
    {name:'渝澳大桥',number:867,limits:[163,487],sites:[215,293,453]},
    {name:'嘉陵江大桥',number:889,limits:[60,367],sites:[86,173,301,346],style:'truss'},
    {name:'四纵线',number:1643,limits:[88,562],sites:[128,216,468,543],elevation:233.8},
    {name:'四纵线',number:1644,limits:[143,617],sites:[162,237,489,592],elevation:233.8},
    {name:'千厮门大桥',number:2077,limits:[24,534],sites:[75,175,487],elevation:206,beam:[68,534]},
    {name:'千厮门大桥',number:2078,limits:[72,581],sites:[114,426,532],elevation:206,beam:[72,538]},
  ],
  cq3:[
    {name:'渝澳大桥',number:11,limits:[170,487],sites:[198,225,385,470]},
    {name:'嘉陵江大桥',number:35,limits:[52,376],sites:[82,171,299,353],style:'truss'},
    {name:'菜园坝北岸匝道',number:1419,limits:[108,460.6],sites:[128,192,257,322,386,437]},
    {name:'菜园坝北岸匝道',number:1420,limits:[0,374],sites:[21,74,139,204,269,333]},
  ],
  cq4:[
    {name:'渝航大道',number:1088,limits:[209,1179],sites:[217,249,1129,1169],style:'suspension',
      tower:[249,1129,116,-26.85],companion:1089,elevation:240.3},
    {name:'渝航大道',number:1089,limits:[0,963],sites:[5,45,928,955],elevation:240.3},
  ],
  cq6:[
    {name:'江滩便桥',number:2866,limits:[0,42],sites:[4,37],elevation:174.41},
    {name:'黄花园大桥',number:779,limits:[0,322],sites:[118,247,299],elevation:229},
    {name:'黄花园大桥',number:780,limits:[392,712],sites:[421,465,594],elevation:229},
    {name:'蔡家嘉陵江大桥',number:3102,limits:[0,406],sites:[72,290,367],elevation:253},
    {name:'蔡家嘉陵江大桥',number:3103,limits:[583,1002],sites:[629,706,924],elevation:253},
  ],
  cq9:[
    {name:'四纵线',number:1146,limits:[88,562],sites:[128,216,468,543],elevation:233.8},
    {name:'四纵线',number:1147,limits:[143,617],sites:[162,237,489,592],elevation:233.8},
    {name:'包茂高速',number:988,limits:[129,446],sites:[171,315],elevation:221},
    {name:'包茂高速',number:989,limits:[0,317],sites:[131,275],elevation:221},
    {name:'朝天门大桥',number:1150,limits:[279,650],sites:[],elevation:235.4},
    {name:'朝天门大桥',number:1151,limits:[0,364],sites:[],elevation:235.4},
    {name:'朝天门大桥下层',number:2675,limits:[279,650],sites:[314,375],elevation:225.4},
    {name:'朝天门大桥下层',number:2676,limits:[0,364],sites:[267,328],elevation:225.4},
  ],
  cq10:[
    {name:'黄花园大桥',number:4,limits:[181,384],sites:[226,347],elevation:227},
    {name:'黄花园大桥',number:5,limits:[0,233],sites:[67,141],elevation:227,beam:[0,151]},
    {name:'嘉陵江大桥',number:648,limits:[53,285],sites:[83,171],elevation:215.3,style:'truss'},
    {name:'重庆长江大桥',number:651,limits:[66,1021],sites:[100,232,392,551,711,871,975]},
    {name:'重庆长江大桥',number:652,limits:[70,1029],sites:[114,219,549,698,857,990]},
  ],
  cq15:[
    {name:'科创大桥',number:1679,limits:[16,214],sites:[40,113,187]},
    {name:'科创大桥',number:1680,limits:[80,277],sites:[108,182,255]},
    {name:'礼嘉嘉陵江大桥',number:1752,limits:[145,569],sites:[178,234,479,541],style:'strut'},
    {name:'礼嘉嘉陵江大桥',number:1753,limits:[600,1026],sites:[628,690,935,991],style:'strut'},
  ],
  cq18:[
    {name:'李家沱长江大桥',number:204,limits:[277,1188],sites:[284,337,506,950,1119,1172],
      style:'cable',tower:[506,950,92,-8.86],elevation:210.5},
  ],
  cqloop:[
    {name:'江滩便桥',number:796,limits:[0,42],sites:[4,37],elevation:174.41},
    {name:'兰海高速',number:1934,limits:[407,860],sites:[457,534,774,844],elevation:235.48},
    {name:'高家花园大桥',number:2423,limits:[407,860],sites:[456,533,773,843],elevation:235.48},
    {name:'兰海高速',number:3102,limits:[108,568],sites:[138,206,446,488],elevation:235.48,beam:[108,498]},
    {name:'鹅公岩大桥',number:1966,limits:[434,1435],sites:[523,633,1235,1395],elevation:248.4},
    {name:'鹅公岩大桥',number:1967,limits:[17,1018],sites:[57,217,817,929],style:'suspension',
      tower:[217,817,95,-21.95],companion:1966,elevation:248.4},
  ],
}

/** 只调用离线接坡器，主跨度依据公开桥梁资料，远景支路的分跨按现有水域拟合。
 * 名称为空的 732 是李家沱老桥的反向旧线，现有公路在新老桥上各单向通行。
 */
export function riverRoadLevels(id:string,roads:Road[],lift:Int32Array[]){
  // 底图给寸滩港服务路保留最低标高。行车铺装由 road_surface/quays.py 接到高桩承台。
  if(id==='cq4'){
    const embankment=roads[837]
    assert(!embankment.bridge && embankment.rank===0 && embankment.points.at(-2)===73780)
    for(let i=0;i<lift[837].length;i++){
      lift[837][i]=Math.max(0,17051-embankment.points[i*5+1])
    }
  }
  if(id==='cq18'){
    const alternate=roads[732]
    assert(alternate.bridge && !alternate.name && alternate.width===7.06)
    alternate.retired=true
  }
  for(const plan of parallelBridges[id]??[]){
    const {number,limits:[first,last],elevation}=plan
    const road=roads[number]
    assert(road.bridge && (!road.name || road.name===plan.name),id+' 跨河公路需要重新定位 '+number)
    for(let i=0;i<lift[number].length;i++){
      const p=road.points
      const meters=p[5*i+3]*.01
      if(meters<first || meters>last)continue
      p[5*i+4]|=NO_ROAD_PIER
      if(plan.tower || plan.style==='truss')p[5*i+4]|=NO_OVERHEAD
      if(elevation)lift[number][i]=Math.max(0,Math.round(elevation*100)-p[5*i+1])
    }
  }
}

/** 把河床测高结果直接写入地块，加载分块时不用再遍历其它地形。 */
export function waterSupports(id:string,roads:Road[],tiles:Record<string,GeoTile>){
  const track=new Track(new Train('T01',fullTrip(id)))
  const space=new RoadSpace(roads,tiles)
  const water=track.rivers.map(row=>({level:row[0],contains:riverBanks([row])}))
  for(const plan of parallelBridges[id]??[]){
    const road=roads[plan.number]
    const supports=plan.sites.map(s=>{
      const p=roadPose(road,s,0)
      let base=Infinity
      for(const x of [-2.4,0,2.4])for(const z of [-2.6,0,2.6]){
        const px=p.x-p.dz*x+p.dx*z,pz=p.z+p.dx*x+p.dz*z
        base=Math.min(base,space.elevation(px,pz))
        for(const row of water)if(row.contains(px,-Infinity,pz))base=Math.min(base,row.level)
      }
      assert(Number.isFinite(base) && p.y>base+3,plan.name+' 无法落墩 '+s)
      return [s,Math.floor((base-1.42)*100)*.01] as [number,number]
    })
    const [from,to]=plan.beam??plan.limits
    road.waterBridge={from,to,supports,style:plan.style,tower:plan.tower}
  }
}
