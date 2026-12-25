import {strict as assert} from 'node:assert'
import {edgeAt,type Road} from '../../../src/world/roads'
import {throughLanes} from '../../../src/world/road-flow'
import {groundAt,type GeoTile} from '../../../src/world/street-projection'
import {NEAR_RAIL,NO_OVERHEAD,NO_ROAD_PIER,NO_ROADSIDE_FENCE,RAISED_DECK} from '../../../src/world/viaduct'

// 同一处立交在三个独立场景内沿用各自的测绘原点、地表和道路编号。
// 两幅滨江路均从嘉陵江大桥下方穿过。高程是满足现有地形和车辆净空的拟合值。
export const riverside={
  cq2:{east:[1927,1951,1953,1929,1954],west:[1955,1930,1952,1928],bridge:889,
    ramps:[695,697,884],branch:694,exit:699,street:1970,turn:837},
  cq3:{east:[2864,2772,2774,2866,2775],west:[2776,2867,2773,2865],bridge:35,
    ramps:[291,297,19],branch:285,exit:299,street:2790,turn:1400},
  cq10:{east:[2000,1950,1952,2002,1953],west:[1954,2003,1951,2001],bridge:648,
    ramps:[33,38,644],branch:28,exit:40,street:1958,turn:547},
}

function interpolate(profile:number[][],meters:number){
  let i=1
  while(i+1<profile.length && meters>profile[i][0])i++
  const [a,y]=profile[i-1],[b,z]=profile[i]
  return y+(z-y)*Math.max(0,Math.min(1,(meters-a)/(b-a)))
}

/** 原始两条隧道 way 各有两个端点。沿原方向取样，洞内不重复放路灯、栏杆和桥柱。 */
function passage(roads:Road[],tile:GeoTile,way:number,from:number,to:number){
  const a=roads[from],b=roads[to]
  const p=a.points,q=b.points
  const end=p.length-5
  assert((p[end+4]&4) && (q[4]&4),'滨江路洞口已经接通')
  const dx=q[0]-p[end],dz=q[2]-p[end+2],dy=q[1]-p[end+1]
  const length=Math.hypot(dx,dz),steps=Math.ceil(length/425)
  assert(length>4850 && length<5150 && Math.abs(dy)<length*.068)
  const flags=NEAR_RAIL|NO_OVERHEAD|NO_ROAD_PIER|NO_ROADSIDE_FENCE|RAISED_DECK
  const points:number[]=[]
  for(let n=0;n<=steps;n++){
    const f=n/steps
    const x=p[end]+Math.round(dx*f),z=p[end+2]+Math.round(dz*f)
    assert(groundAt(tile,x*.01,z*.01)!==undefined)
    points.push(x,p[end+1]+Math.round(dy*f),z,Math.round(length*f),flags)
  }
  p[end+4]=(p[end+4]&~7)|NEAR_RAIL|NO_OVERHEAD|RAISED_DECK
  q[4]=(q[4]&~7)|NEAR_RAIL|NO_OVERHEAD|RAISED_DECK
  const {name,ref,rank,lanes,width,one,speed,dirt}=a
  const road:Road={name,ref,rank,lanes,width,one,speed,dirt,bridge:false,points,underpass:way}
  const index=roads.push(road)-1
  tile.ways!.push([index,0,steps])
  return index
}

/** 接缝两侧共用同一横断面，消除弯道外缘三角缺口。原有匝道口仍可汇入。 */
function follow(roads:Road[],indices:number[]){
  roads[indices[0]].through=indices.slice(1)
  for(let i=1;i<indices.length;i++){
    const a=roads[indices[i-1]],b=roads[indices[i]]
    const last=a.points.length/5-1
    const left=edgeAt(a,last),right=edgeAt(b,0)
    assert.equal(left.x,right.x)
    assert.equal(left.z,right.z)
    assert(Math.abs(left.y-right.y)<.021,'引桥接头高差 '+indices[i])
    const x=left.rightX+right.rightX,z=left.rightZ+right.rightZ
    const length=Math.hypot(x,z)
    assert(length>1.92)
    const joint={half:left.half,rightX:x/length,rightZ:z/length,y:left.y}
    a.transitions??={}
    b.transitions??={}
    a.transitions[last]=joint
    b.transitions[0]=joint
  }
}

export function connectRiverside(id:keyof typeof riverside,roads:Road[],tiles:Record<string,GeoTile>){
  const {east,west,bridge,ramps,branch,exit,street,turn}=riverside[id]
  const [bank,a,b,viaduct,end]=east
  const [other,c,d,returning]=west
  assert.equal(roads[bridge].name,'嘉陵江大桥')
  for(const k of [...east,...west])assert.equal(roads[k].name,'嘉陵江滨江路')
  const tile=tiles['26081-13564']
  const total=(k:number)=>roads[k].points.at(-2)!*.01
  const change=(k:number,profile:number[][],lowerBound=false)=>{
    const p=roads[k].points
    for(let i=0;i<p.length;i+=5){
      const m=p[i+3]*.01
      if(m<profile[0][0]-.001 || m>profile.at(-1)![0]+.001)continue
      const y=Math.round(interpolate(profile,m)*100)
      if(lowerBound && p[i+1]>y)continue
      p[i+1]=y
      p[i+4]|=NEAR_RAIL
    }
  }
  const meet=(k:number,height:number,grade:number)=>{
    const stop=total(k)
    change(k,[[0,height-stop*grade],[stop,height]],true)
  }
  const main=id==='cq2'
  if(main){
    // 2 号线上方两幅引桥的起坡位置不同。保留与单轨斜交的整段原有净高。
    change(bank,[[1822.89,185.44],[1854,187.43],[1934,190.24],[total(bank),193.75]])
    change(a,[[0,193.75],[57,190.31],[80,189.62],[total(a),189.91]])
    change(b,[[0,191.47],[58,194.87],[total(b),195.87]])
    change(d,[[0,189.42],[44,187.47],[total(d),187.05]])
    change(returning,[[0,187.05],[25,187.12],[74,188.46]])
    change(branch,[[0,188.81],[11,188.54],[total(branch),190.27]])
    change(834,[[0,190.27],[total(834),196.62]])
    change(832,[[0,196.62],[65,202.58],[total(832),196.28]])
    // 176512389 及其汇流匝道位于渝澳大桥下层。两端均用相同标高，避免车道在路口跃层。
    change(833,[[0,196.62],[total(833),206.81]])
    change(690,[[0,206.81],[total(690),208.42]])
    change(838,[[0,214.37],[80,213.94],[total(838),209.49]])
    change(692,[[0,209.49],[total(692),208.42]])
    change(693,[[0,208.42],[62,212.15],[84,214.65],[125,219.23]])
    change(1969,[[0,215.97],[65,219.83],[85,219.15],[145,213.77]])
    // 次级引桥位于四新路上方，原桥柱不能继续落在下层铺装内。
    const side=roads[835].points
    for(let i=4;i<side.length && side[i-1]<5200;i+=5)side[i]|=NEAR_RAIL
    // 平顺接回北岸，消除跨江主跨中间由水面高程采样造成的凹陷。
    change(bridge,[[0,200.3],[72,200.86],[303,205.32],[393.38,207.70]])
  }else{
    change(a,[[0,217.2],[total(a),211.52]])
    change(b,[[0,208.43],[total(b),204.38]])
    change(viaduct,[[0,204.38],[total(viaduct),195.99]])
    change(end,[[0,195.99],[total(end),195.99-total(end)*.062]],true)
    const merge=id==='cq3'?1406:549
    change(merge,[[0,199.9],[total(merge),195.99]])
    change(turn,[[0,204.38],[10,204.14],[total(turn),205.62]])
    meet(other,191.18,.063)
    change(c,[[0,191.18],[total(c),204.98]])
    change(d,[[0,208.05],[total(d),209.73]])
    change(branch,[[0,208.36],[total(branch),211.26]])
    const split=id==='cq3'?1397:544
    const upper=id==='cq3'?1395:542
    change(split,[[0,211.26],[total(split),217.71]])
    change(upper,[[0,217.71],[70,224.36],[total(upper),223.86]])
    change(returning,[[0,209.73],[46,211.08],[113,211.05],[142,210.9]])
    change(bridge,[[0,219.69],[40,219.4],[155,id==='cq3'?217.8:215.3]])
    if(id==='cq3'){
      // 1564776555、1564776560 在 2 号线下方，渝澳大桥及上清寺匝道在最上层。
      // 下穿段的车道压低至实测地面以上，再沿江岸爬回原线。
      change(bank,[[693,212.37],[847,209.83],[952,206.61],[976,207.43],
        [1049,212.19],[1088,212.39],[1138,214.21],[total(bank),217.2]])
      change(returning,[[142,210.9],[205,206.8],[230,206.32],[307,208.83]])
      change(11,[[517.01,217.56],[553.2,220.53],[total(11),225.38]])
      // 匝道末端紧贴 3 号线梁底，维持原地形切口和 1398、1399 的下穿标高。
      change(2789,[[0,225.38],[44,220.66],[60,218.37],[71,217.98],[82,219.39]])
      change(1394,[[0,221.08],[19,222.62],[38,221.63],[72,218.82]])
      change(1396,[[0,217.71],[80,221.53],[total(1396),223.71]])
      change(278,[[0,223.71],[total(278),225.38]])
      change(1401,[[0,228.31],[80,233.1],[159,230.52],[total(1401),227.36]])
      change(282,[[0,227.36],[total(282),225.38]])
      change(283,[[0,225.38],[44,220.66],[60,218.37],[66,217.71]])
    }else{
      change(bank,[[0,212.24],[73,214.21],[total(bank),217.2]])
      change(543,[[0,217.71],[total(543),227.28]])
      change(642,[[0,219.11],[total(642),220.85]])
      change(541,[[0,220],[total(541),219.28]])
    }
  }
  const crown=roads[bridge].points[1]*.01
  for(const r of ramps){
    if(r===ramps[1] && !main)continue
    meet(r,crown,roads[r].rank>=3?.06:.083)
  }
  change(exit,[[0,main?195.01:213.78],[total(exit),crown-.62]])
  const streetEnd=total(street)
  // 四新路先下穿 176512356，再以小夹角汇入滨江路，入口处两条路面的纵坡一致。
  const approach=main?
    [[0,190.29],[62,194.32],[108,195.45],[198,206.69]]:
    [[0,213.85],[29,215.64],[62,219.12],[106,216.45],[116,216.98],[165,225.04],[196,id==='cq3'?225.55:227.46]]
  change(street,approach.map(([at,y])=>[streetEnd-at,y]).reverse())
  for(const k of [branch,...(id==='cq3'?[11]:main?[867]:[])]){
    const p=roads[k].points
    p[p.length-1]|=NO_ROAD_PIER
  }
  if(id==='cq3')for(const k of [283,2789]){
    const p=roads[k].points
    for(let i=4;i<p.length && p[i-1]<7100;i+=5)p[i]|=NO_ROAD_PIER|NO_OVERHEAD
  }
  if(!main){
    const entry=ramps[1]
    change(entry,[[0,205.62],[total(entry),crown]])
    const merge=roads[id==='cq3'?1406:549]
    for(let i=4;i<merge.points.length;i+=5)if(merge.points[i-1]>4400)merge.points[i]|=NO_ROAD_PIER
  }
  const one=passage(roads,tile,176512371,a,b)
  const two=passage(roads,tile,176512373,c,d)
  follow(roads,[bank,a,one,b,viaduct,end])
  follow(roads,[other,c,two,d,returning])
  assert.equal(throughLanes(roads).size,11)
  console.log(id,'滨江路桥下两幅',total(one),total(two),'米，与原车道连续接通')
}
