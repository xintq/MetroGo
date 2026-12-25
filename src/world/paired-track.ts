/** 上下行共用正向测绘里程。金鳌山两股道分别由 1153733537、1153733535 进出山体。
 * 横向间距取自对向股道 1153733531 的投影。双岛站台范围拉直以对齐屏蔽门。
 */
const jinaoshan:[number,number][]=[
  [3139,4.5],[3215,6.35],[3280,10.6],[3333.03,16.48],[3377.47,22.76],
  [3417.65,28.52],[3462.98,33.86],[3543.19,40.61],[3580.4,41.34],
  [3631.65,40.36],[3685.85,38.81],[3740.36,37.2],[3826.15,36.44],
  [4119.62,36.44],[4169.77,35.23],[4238.08,30.21],[4381.97,12.63],
  [4465.38,7.53],[4512,5.48],[4555,4.5],
]
// 璧山站外两幅引桥分别绕过山坡。最宽处的轨距来自 1496754692。
// 璧城前在同一段地面线路内顺接游戏的侧站台，两条钢轨之间保留原来的净宽。
const bishan:[number,number][]=[
  [-240,4.5],[-112,15.66],[85,15.66],[556.77,15.94],[631.05,17.27],[674.65,18.99],
  [723.08,21.97],[771.11,25.6],[818.72,29.83],[865.89,34.63],[912.46,39.93],
  [958.79,45.68],[1004.02,51.84],[1048.98,58.36],[1094.32,64.8],[1117.3,67.72],
  [1141.38,70.27],[1166.49,71.87],[1191.21,72.51],[1216.17,72.15],[1241.3,70.71],
  [1266.26,68.24],[1287.27,65.35],[1307.86,61.72],[1340.11,55.2],[1375.58,45.56],
  [1421.96,33.1],[1572.24,11.26],[1641.37,11.47],[1758.45,10.26],[1910,4.5],
]

// 刘家坪站两座岛台夹着正线。东站支线在两座岛台外侧，至百乐园方向再逐渐收拢。
// 站台边缘取自 1533210887、1533210888，外侧两股道取自 1217809642、1217809641。
const liujiaBranch:[number,number][]=[
  [-328,4.5],[-238,15.2],[-156,30.1],[-86,39.12],[76,39.12],
  [109.17,39.45],[150.68,39.64],[196.04,40.1],[219.13,40.68],[266.12,40.8],
  [290.54,39.86],[310.36,38.63],[345.21,35.23],[399.27,27.57],[448.93,20.17],
  [489.01,14.19],[531.97,9.11],[567.27,6.28],[602.09,5.24],[652.29,4.91],[712,4.5],
]
// 6 号线正线与支线以各自的首站为里程原点，里程增长方向相反。
export const liujiaMainAt=4832
export const liujiaInnerGap=5.02
export const liujiaOuterGap=39.12
export const liujiaBetween=(liujiaOuterGap-liujiaInnerGap)*.5
export function liujiaStation(id:string,s:number){
  return id==='cq6' && s===liujiaMainAt || id==='cq6b' && s===0
}

function measuredProfile(samples:[number,number][]){
  const tangents=samples.map(([s,y],i)=>{
    if(i===0 || i===samples.length-1)return 0
    const [a,u]=samples[i-1],[b,v]=samples[i+1]
    const before=(y-u)/(s-a),after=(v-y)/(b-s)
    return before*after>0?2*before*after/(before+after):0
  })
  return {samples,tangents}
}
const jinAo=measuredProfile(jinaoshan)
const biTong=measuredProfile(bishan)
const eastBranch=measuredProfile(liujiaBranch)
const teaGarden=measuredProfile([[4480,4.5],[4640,4.92],[4750,liujiaInnerGap],[4920,liujiaInnerGap],[5060,4.5]])

// 车辆段接线只跨过一股正线。用返程原始节点与游戏正线法向的交点计算中心距，
// 在分岔区保留实测的外移，站台两端顺接现有的岛式、侧式断面。
const depotGaps:Record<string,ReturnType<typeof measuredProfile>[]>={
  dl12:[measuredProfile([
    [35830,4.5],[35880,6.19],[35940,10.03],[35980,12.58],[36020,13.97],[36092,13.6],
    [36160,12.71],[36290,12.71],[36380,13.82],[36419.3,12.80],[36460,11.98],
    [36520,6.94],[36560,5.08],[36578,4.5],
  ])],
  cq2:[measuredProfile([
    [12718,12.2],[12820,12.2],[12886,10.94],[12968,14.41],[13031.8,12.54],
    [13060,11.1],[13110,7.17],[13172,4.5],
  ])],
  cq4:[measuredProfile([
    [33860,4.5],[33900,5.0],[33957.3,7.76],[33990.5,10.2],[34040,16.79],
    [34100,23.01],[34176,26.61],[34220,25.61],[34340,19.8],[34403,16.8],
    [34500,16.51],[34560,15.7],[34626,12.2],[34721,12.2],
  ])],
  cq6:[measuredProfile([
    [5060,4.5],[5178,6.67],[5240,6.89],[5300,8.2],[5340,10.39],[5393.1,14.29],
    [5440,18.02],[5504,21.2],[5590,14.85],[5720,4.5],
  ]),measuredProfile([
    [52615,4.5],[52800,6.67],[52860,8.39],[52920,13.22],[53000,23.8],
    [53060,31.72],[53101.2,35.65],[53114,36.45],[53148,37.31],[53180,36.54],
    [53240,31.61],[53340,20.44],[53379,18.09],[53460,16.69],[53516,12.2],[53606,12.2],
  ])],
}

/** 有独立股道线形的线路按实际弧长排列全列车，不能在区间边界突然切回正线里程。 */
export const pairedLines=new Set(['cq18','cqbt','cq6b',...Object.keys(depotGaps)])

/** 相邻线段用单调三次插值相接。轨道拉开与并拢时切线连续，不能越过实测的间距极值。 */
export function pairedGap(id:string,s:number){
  let profile=id==='cq18'?jinAo:id==='cqbt'?biTong:id==='cq6b'?eastBranch:id==='cq6'?teaGarden:undefined
  const depots=depotGaps[id]
  if(depots)for(const candidate of depots){
    if(s>=candidate.samples[0][0] && s<=candidate.samples.at(-1)![0])profile=candidate
  }
  if(!profile)return
  const {samples,tangents}=profile
  if(s<samples[0][0] || s>samples.at(-1)![0])return
  let i=0
  while(samples[i+1][0]<s)i++
  const [a,x]=samples[i],[b,y]=samples[i+1]
  const t=(s-a)/(b-a)
  const slope=(1-t)*tangents[i]-t*tangents[i+1]
  return x+(y-x)*t*t*(3-2*t)+(b-a)*t*(1-t)*slope
}

export const splitStart=3250
export const splitEnd=4484
export const jinaoshanStation=3949
export const islandWidth=12.48
export const firstTunnelEnd=3640.6
export const returnTunnelEnd=3580.4
export const bishanCut:[number,number]=[1266.26,1375.58]

/** 仅供试驾页选取的观察点，里程固定在两股道均有桥面的位置。 */
export const pairedViews=[
  {id:'cq6',at:4700,name:'刘家坪正线双岛站台',kind:'分幅高架'},
  {id:'cq6b',at:115,name:'刘家坪东站支线双岛站台',kind:'分幅高架'},
  {id:'cq18',at:3721,name:'金鳌山双洞口',kind:'分幅高架'},
  {id:'cq18',at:3855,name:'金鳌山双岛站台',kind:'分幅高架'},
  {id:'cqbt',at:1240,name:'璧山高架与路堑',kind:'分幅高架'},
]

/** 宽间距的环山引桥各自落墩。璧山站台和站外引桥之间留出汇接段。 */
export function separateBeams(id:string,s:number){
  if(id==='cq18')return s>=splitStart && s<splitEnd
  if(id==='cq6b')return s>=-278 && s<565
  if(id==='dl12')return s>=35910 && s<36512
  if(id==='cq2')return s>=12806 && s<13085
  if(id==='cq4')return s>=33950 && s<34626
  if(id==='cq6')return s>=5300 && s<5640 || s>=52860 && s<53516
  return id==='cqbt' && s>=74 && s<1572.24
}

/** 对向股道桥头投到首站起算的里程。原始标注以方向清单独立核验。
 * 斜交时只移动路堤的一边，两股轨道共用的桥墩不跟着驾驶方向变化。 */
export interface SkewEnd {
  forward:number
  back:number
  start:boolean
  way:number
}
export const skewEnds:Record<string,SkewEnd[]>={
  dl13:[
    {forward:26306.2,back:26300.19,start:true,way:933668255},
    {forward:26350.8,back:26344.44,start:false,way:933668255},
  ],
  qd11:[{forward:43716.2,back:43709.4,start:true,way:1024864024}],
  cqbt:[
    {forward:1567,back:1572.24,start:false,way:1151519551},
    {forward:14029,back:14016.45,start:true,way:1321823466},
  ],
}

/** 正向轴与反向轴各有一个隧道口。其余双孔隧道仍使用共用门架。 */
export const staggeredTunnels:Record<string,{first:number;back:number;exit:boolean;way:number}[]>={
  cq18:[{first:firstTunnelEnd,back:returnTunnelEnd,exit:true,way:1153733531}],
  cq6:[
    {first:5409.15,back:5406.37,exit:false,way:327734433},
    {first:11734.3,back:11759.9,exit:true,way:327734435},
    {first:38791.9,back:38786.02,exit:false,way:1214452163},
  ],
  cqloop:[{first:19691.6,back:19713.94,exit:true,way:1026722359}],
}

export function returnStructure(id:string,s:number){
  const tunnels=staggeredTunnels[id]
  if(tunnels)for(const {first,back,exit} of tunnels){
    if(s>=Math.min(first,back) && s<Math.max(first,back)){
      return (s>=back)===exit?'elevated':'tunnel'
    }
  }
  if(id==='cqbt' && s>=bishanCut[0] && s<bishanCut[1])return 'ground'
  const ends=skewEnds[id]
  if(ends)for(const {forward,back,start} of ends){
    if(s>=Math.min(forward,back) && s<Math.max(forward,back)){
      return (s>=back)===start?'elevated':'ground'
    }
  }
}
