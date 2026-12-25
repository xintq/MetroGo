import type {Batch} from './primitives'

/** 对应原图只有一个机动车道分支的节点。row 是站区路段或驾驶地图的道路序号。 */
export interface LocalStreetEnd {
  row:number
  end:0|1
  way:number
  kind:string
  works?:number // 与本路共用端点的在建路段
  parkingNode?:number
  sign?:[number,number,number,number] // 路肩柱脚 X、地面、Z、朝向
  bracket?:number // 临空路缘的钢支架长度
}

/** 仅补人行铺装。三角形已经按道路、已有步道和建筑的真实外缘切去重复部分。 */
export interface WalkAccess {
  target:'station'|'building'|'footway'
  center:number[] // 接地点和中间转角 X/Z
  faces:number[] // 每个三角形三对 X/Z，由页面与地表网格共同细分
}

/** 临时施工牌使用与蓝牌相同的路肩空间，橙底、施工图形和反光条都固定在同一根柱上。 */
function constructionSign(batch:Batch){
  const black=0x332917
  batch.box(0xff9f18,0,2.31,.099,.746,.746,.023)
  batch.box(black,0,2.125,.12,.65,.032,.018)
  for(const side of [-1,1]){
    batch.box(black,.154*side,2.392,.12,.61,.032,.018,batch.m.lit,0,0,-side*Math.PI/3)
  }
  batch.ball(black,-.029,2.456,.137,.075,.075,.025)
  batch.box(black,-.063,2.354,.137,.067,.145,.02,batch.m.lit,0,0,-.52)
  batch.box(black,-.137,2.228,.137,.035,.153,.02,batch.m.lit,0,0,-.53)
  batch.box(black,-.062,2.226,.137,.035,.155,.02,batch.m.lit,0,0,.49)
  batch.box(black,.056,2.318,.134,.021,.284,.02,batch.m.lit,0,0,.735)
  batch.box(black,.15,2.195,.132,.095,.074,.02,batch.m.lit,0,0,.31)
  batch.box(0xfff0d7,0,2.016,.12,.685,.084,.019)
  for(const x of [-.25,-.126,0,.126,.25]){
    batch.box(0xd73724,x,2.016,.144,.069,.073,.018,batch.m.lit,0,0,-.48)
  }
}

/** 仅在有可靠路端依据且离车道、轨道和建筑足够远的地方设标志。 */
export function streetSigns(batch:Batch,ends:LocalStreetEnd[]){
  let count=0
  for(const {sign,kind,bracket} of ends){
    if(!sign)continue
    const [x,y,z,heading]=sign
    batch.at(x,y,z,heading)
    if(bracket){
      // 立柱通过路缘外的钢托臂固定。标志与反光条都在护栏外侧。
      batch.box(0x68757d,0,-.11,bracket*.5-.09,.284,.152,bracket+.18,batch.m.metal)
      batch.box(0x708087,0,-.312,bracket-.052,.273,.51,.126,batch.m.metal)
      batch.beam(0x73848a,[0,-.152,.1],[0,-.54,bracket-.077],.088,batch.m.metal)
      batch.box(0xfde5b5,0,1.14,.072,.155,.38,.023,batch.m.flat)
      for(const height of [1.035,1.216]){
        batch.box(0xd54322,0,height,.089,.129,.072,.021,batch.m.flat,0,0,-.36)
      }
    }
    batch.pole(0x858f90,0,1.22,0,.078,2.84,batch.m.metal)
    batch.pole(0xa6adad,0,.126,0,.159,.36)
    batch.box(0xd8dcd9,0,2.31,.064,.80,.80,.053)
    if(kind==='construction'){
      constructionSign(batch)
    }else if(kind==='parking_aisle'){
      batch.box(0x155bb2,0,2.31,.099,.746,.746,.023)
      batch.box(0xfafdfa,-.109,2.31,.119,.079,.532,.021)
      batch.box(0xfafdfa,.023,2.542,.119,.225,.068,.021)
      batch.box(0xfafdfa,.023,2.315,.119,.225,.068,.021)
      batch.box(0xfafdfa,.144,2.428,.119,.072,.237,.021)
    }else{
      batch.box(0x155bb2,0,2.31,.099,.746,.746,.023)
      batch.box(0xfafdfa,0,2.236,.119,.108,.374,.021)
      batch.box(0xfafdfa,0,2.488,.119,.51,.168,.021)
      batch.box(0xe33327,0,2.488,.136,.466,.124,.019)
    }
    batch.at()
    count++
  }
  return count
}
