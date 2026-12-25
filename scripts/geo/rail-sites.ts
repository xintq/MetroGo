import {strict as assert} from 'node:assert'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {crossings,directionalContacts} from './road-crossings'

interface SurveyContact {
  way:number
  rail:number
  at:number
  mid:number
  angle:number
  nodes:number[]
  separation:number|null
  returnRail?:boolean
}
interface Source {
  extensions:Record<string,({id:number;tunnel:boolean;points:[number,number][]}|null)[]>
  ways:Record<string,[number,number][]>
  crossings:SurveyContact[]
}
const bytes=readFileSync(join(import.meta.dir,'rail-crossings.json.gz'))
export const railSurvey=JSON.parse(gunzipSync(bytes).toString()) as Record<string,Source>

export function railContacts(line:string){
  return (railSurvey[line]?.crossings??[]).map(hit=>{
    const records=hit.returnRail?directionalContacts[line][1]:crossings[line]
    const ref=records.find(e=>e.way===hit.way && e.start===hit.at)
    assert(ref && ref.rail===hit.rail,line+' 铁路交叉记录需重新生成')
    const difference=Number(ref.tags.layer??1)-Number(ref.railLayer??0)
    const junction=hit.separation!==null && hit.separation<8 && hit.angle<18
    assert(junction || difference!==0,line+' 铁路同层交点需复核 '+hit.way)
    return {...hit,kind:ref.tags.railway,service:ref.tags.service,name:ref.tags.name,
      relation:junction?'junction':difference>0?'above':'below'} as const
  })
}

export interface RailSite {
  name:string
  ways:number[]
  rise?:number
  /** 下层线路按局部地面和公路标高定轨顶，不能跟随上层线路一起抬升。 */
  underProfile?:[number,number][]
  /** 相对本桥第一道交点的纵向里程，沿外线的 OSM 节点顺序递增。 */
  profile?:[number,number][]
  reach?:[number,number]
  gap?:number
  /** 另一股与正线在站内并行，站外不跨越正线，保留其独立地图编号。 */
  companion?:number
  form?:'highspeed'|'river'|'shared'
}

/** 同一联梁上的复线合并支撑，四公里的两次交叉沿同一条曲线建模。
 * 位置和方向取各股道的投影。标高、墩位、变坡和接线外观均为按当前地形调整的模拟值。 */
export const flyovers:Record<string,RailSite[]>={
  dl3:[
    {name:'开发区分岔高架',ways:[232559461],rise:10.4,
      profile:[[-255,0],[-100,7.8],[0,10.4],[236,10.96],[411,2.95]],reach:[348,405]},
  ],
  dl12:[
    {name:'铁山站外出入段线',ways:[404548103],rise:10.81,reach:[410,244],
      profile:[[-410,-3.60],[-130,6.34],[-35,10.33],[20,10.81],[244,-.06]]},
  ],
  dl13:[
    {name:'沈大高速线',ways:[153184014,1528125464],rise:11.8,form:'highspeed'},
    {name:'沈大高速线',ways:[1528125452,232353069],rise:12.45,form:'highspeed'},
  ],
  qd11:[
    {name:'海洋大学出入段线',ways:[757423447],rise:10.4,
      profile:[[-435,-6],[-160,6.1],[-45,10],[25,10.4],[135,7.5]],reach:[446,135]},
  ],
  qd13:[
    {name:'张家楼铁路专用线',ways:[1358268624],rise:11.3},
    {name:'董家口线',ways:[1225540220,624301940],rise:11.7,gap:10.16,reach:[274,371]},
  ],
  cq2:[
    {name:'曾家岩大桥轨道 10 号线',ways:[1134456894,907042297],rise:11.48,form:'shared',reach:[91,361]},
    {name:'渝澳大桥轨道 3 号线',ways:[174721848,1055889732],rise:37.14,form:'river',reach:[248,469]},
  ],
  cq3:[
    {name:'鱼胡路出入段线',ways:[551320853],rise:10.68,
      profile:[[-225,3.8],[-156,5.15],[-49,10.06],[0,10.68],[95,6.76],[248,-1.62]],reach:[225,248]},
  ],
  cq3b:[
    {name:'观月路出入段线',ways:[1112341013,773885623],rise:10.28,gap:4.7,
      profile:[[-350,1.42],[-92,8.17],[0,10.28],[124,13.91],[277,18.19]],reach:[390,278]},
  ],
  cq4:[
    {name:'太平冲铁路侧线',ways:[155824720],rise:10.2,reach:[75,143]},
    {name:'唐家沱出入段线',ways:[1085235065,782651542],rise:11.05,gap:4.84,reach:[514,600],
      profile:[[-514,13.43],[-429,10.64],[-290,4.78],[-115,11.12],[0,11.05],[169,17.29],[600,14.55]]},
  ],
  cq5:[
    {name:'华岩中心出入段线',ways:[734140924],rise:10.98,reach:[390,451]},
    {name:'江跳线联络线',ways:[1084266250],rise:11.4,
      profile:[[-330,17.4],[-140,11.38],[35,11.4],[310,4.3]],reach:[304,361]},
  ],
  cq6:[
    {name:'刘家坪分岔高架',ways:[1217809642],companion:1217809641,rise:13.21,
      profile:[[-350,9.31],[-265,6.52],[-110,11.92],[0,13.21],[145,9.38],[350,2.1]],reach:[620,352]},
    {name:'刘家坪洞口出入段线',ways:[555489352],rise:12.35,reach:[157,316],
      profile:[[-157,18.01],[-45,14.12],[0,12.35],[90,7.91],[316,-6.24]]},
    {name:'兴胡线',ways:[775956474,343423451],rise:11.84,reach:[370,398]},
    {name:'沪蓉线',ways:[343423435,1455938251],rise:12.43,reach:[370,398]},
    {name:'龙凤溪出入段线',ways:[533137476,1214452156],rise:11.03,reach:[310,316],
      profile:[[-310,14.61],[-100,10.55],[0,11.03],[118,12.32],[316,12.21]]},
  ],
  cq10:[
    {name:'渝熊线',ways:[1492886020,844060861],rise:11.7,reach:[108,386]},
  ],
  cqloop:[
    {name:'四公里出入段线',ways:[658867537,825292321],rise:12.1,
      profile:[[-460,20.8],[-282,15.9],[-125,14.2],[0,12.1],[67,10.64],[350,16.75]],reach:[437,321]},
  ],
  cqjt:[
    {name:'渝昆高速线',ways:[1558133286,1216737080],rise:12.65,form:'highspeed'},
  ],
}

/** 同一交叉从上层看仍应有下层线路。相邻正线、出入段线和工业铁路分别投影。
 * 纵向以本桥第一条股道的交点为零，标高为当前场景所用的模拟米制高程。 */
export const lowerRails:Record<string,RailSite[]>={
  sy3:[{name:'开发二十二号路铁路桥',ways:[807843617],reach:[160,232],
    underProfile:[[-160,31.2],[-25,35.42],[25,35.42],[212,30.14]]}],
  qd13:[{name:'古镇口出入段线',ways:[660307153,1552067719],reach:[337,409],
    underProfile:[[-331,5.6],[-211,10.68],[-35,10.67],[112,10.62],[242,10.91],[359,7.61],[410,7.33]]}],
  cq1:[{name:'赖家桥出入段线',ways:[1046092146,1046092142],reach:[357,291],
    underProfile:[[-360,290.5],[-210,296.38],[-120,296.2],[15,295.8],[275,290.5]]}],
  cq2:[{name:'白居寺出入段线',ways:[551304482],reach:[105,327],
    underProfile:[[-105,282.7],[-34,286.16],[22,286.16],[117,285.63],[228,286.99],[327,287.33]]},
    {name:'大堰出入段线',ways:[815644102],reach:[151,316],
      underProfile:[[-151,264.67],[-88,261.76],[-24,261.91],[20,263.71],[76,265.62],[316,253.89]]}],
  cq3:[{name:'牛角沱下层 2 号线',ways:[825814199,825814197],reach:[210,72],
    underProfile:[[-210,212.37],[-102,215.18],[-79,215.12],[-54,214.54],[12,210.61],[72,208.3]]}],
  cq4:[
    {name:'鱼嘴渝怀线桥',ways:[1465791895],reach:[170,99],underProfile:[[-170,211.5],[99,212.6]]},
    {name:'鱼嘴渝怀线复线桥',ways:[103279712],reach:[223,100],underProfile:[[-225,215.69],[98,217.57]]},
    {name:'果园港专用右线',ways:[537153677],reach:[364,346],underProfile:[[-370,216.12],[50,217.13],[341,213.44]]},
  ],
  cq6b:[{name:'刘家坪下层 6 号线',ways:[327734433,1214305382],reach:[611,315],gap:5.02,
    underProfile:[[-345,240.67],[-220,237.07],[-95,233.76],[-20,233.28],[27,233.26],[267,224.63],[316,224.02]]}],
  cq10:[{name:'曾家岩下层 2 号线',ways:[815816609,815816610],reach:[211,176],
    underProfile:[[-215,209.16],[-117,208.67],[-28,204.54],[0,203.65],[100,202.47],[175,202.94]]}],
  cq18:[{name:'金鳌山出入段线',ways:[1153733526,1153733523],reach:[396,114],
    underProfile:[[-396,238.7],[-52,251.37],[32,254.47],[110,257.24]]}],
  cqjt:[
    {name:'跳磴渝贵线桥',ways:[650261793,1340039727],reach:[154,294],
      underProfile:[[-160,242.68],[-50,243.15],[20,243.65],[115,243.72],[297,241.53]]},
    {name:'石林寺兴珞线桥',ways:[672001304,1451055365],reach:[382,315],
      underProfile:[[-380,259.8],[-95,261.93],[30,262.55],[309,264.67]]},
  ],
}

export class Way {
  readonly meters=[0]
  readonly length:number
  constructor(readonly coordinates:number[][]){
    for(let i=1;i<coordinates.length;i++){
      const [x,z]=coordinates[i],a=coordinates[i-1]
      this.meters.push(this.meters[i-1]+Math.hypot(x-a[0],z-a[1]))
    }
    this.length=this.meters.at(-1)!
  }

  sample(meters:number){
    let lo=0,hi=this.coordinates.length-1
    while(lo+1<hi){
      const mid=(lo+hi)>>1
      if(meters<this.meters[mid])hi=mid
      else lo=mid
    }
    const a=this.coordinates[lo],b=this.coordinates[hi]
    const t=(meters-this.meters[lo])/Math.max(.0001,this.meters[hi]-this.meters[lo])
    return {x:a[0]+(b[0]-a[0])*t,z:a[1]+(b[1]-a[1])*t}
  }

  nearest(p:{x:number;z:number}){
    let best=Infinity,meter=0
    for(let i=1;i<this.coordinates.length;i++){
      const a=this.coordinates[i-1],b=this.coordinates[i]
      const dx=b[0]-a[0],dz=b[1]-a[1]
      const t=Math.max(0,Math.min(1,((p.x-a[0])*dx+(p.z-a[1])*dz)/Math.max(.00001,dx*dx+dz*dz)))
      const distance=(p.x-a[0]-t*dx)**2+(p.z-a[1]-t*dz)**2
      if(distance>=best)continue
      best=distance
      meter=this.meters[i-1]+t*(this.meters[i]-this.meters[i-1])
    }
    return {distance:Math.sqrt(best),meter,point:this.sample(meter)}
  }
}
