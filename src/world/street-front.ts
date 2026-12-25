import type { Batch,Materials } from './primitives'
import { paint,randomSeed,text } from './primitives'
import type { GeoTile } from './street-projection'
import type { UnderWater } from './river-city'

const trimColors=[0xf1eddd,0xdbd6c7,0xb6b8ad,0xd3c5ad,0x939c9e,0xb3a99a]
const awnings=[0xa1392c,0x136b65,0x254058,0x246e90,0xa96a29,0x6a3641,0x304c35]
const glassColors=[0x304654,0x213847,0x40646d,0x2c494f,0x395163,0x36505b]
function lettering(m:Materials,kind:string,night:boolean){
  return m.surface('沿街类别-'+kind,()=>paint(512,96,c=>{
    c.fillStyle='#182a36'
    c.fillRect(0,0,512,96)
    text(c,kind.split('').join('  '),256,50,73,'#fdfbf1','center',461,650)
  }),night)
}

/** 同一段沿街立面使用固定的门位，离线布置花池时也要给入口留下通道。 */
export function storefront(x:number,z:number,width:number,kind:string){
  const seed=Math.abs(Math.round(x*157+z*13))
  const random=randomSeed(seed)
  const entrance=!kind && random()<.39
  const door=entrance?0:(width*.5-.997)*(seed%2===0?1:-1)
  return {entrance,door,random}
}

/** 只贴合离线核过朝向和标高的墙段。没有近邻记录的入口不写店名。 */
export function streetFronts(b:Batch,tile:GeoTile,night:boolean,low:boolean,underWater?:UnderWater) {
  for(const [x,y,z,yaw] of tile.verge?.beds??[]){
    b.at(x,y,z,yaw)
    b.box(0x9a988e,0,-.339,0,1.32,.657,3.54)
    b.box(0x59432e,0,-.016,0,1.2,.045,3.37)
    for(const side of [-1,1]){
      b.box(0xd0cec1,side*.638,-.021,0,.129,.15,3.657)
      b.box(0xccc6b5,0,-.021,side*1.758,1.172,.15,.136)
      if(!low)b.box(0x756657,side*.664,-.152,0,.023,.052,3.54)
    }
  }
  b.at()
  if(!tile.frontages)return
  const m=b.m
  for(const [x,y,z,angle,width,kind] of tile.frontages){
    if(underWater?.(x,y,z))continue
    const {entrance,door,random}=storefront(x,z,width,kind)
    const face=trimColors[Math.floor(random()*trimColors.length)]
    const tint=awnings[Math.floor(random()*awnings.length)]
    const pane=glassColors[Math.floor(random()*glassColors.length)]
    const lit=night && random()<.68
    const light=lit?0xf2bd80:0xcdd4cd
    const count=Math.max(2,Math.round(width/1.49))
    const span=width/count
    b.at(x,y+.166,z,angle)
    // 门楣在同一立面上，台阶在低侧多留一段高度，避免露出悬空门槛。
    b.box(face,0,1.148,.118,width,4.24,.263)
    b.box(0x98958b,0,-.411,.261,width,.974,.423)
    b.box(0xbdb6a8,door,-.43,.463,1.85,.916,.653)
    b.box(0x92908b,door,-.483,.726,2.095,.76,.448)
    b.box(lit?0xb88253:pane,0,1.332,.273,width-.216,2.281,.094,lit?m.flat:m.metal)
    for(let i=1;i<count;i++){
      const along=span*i-width*.5
      if(Math.abs(along-door)>.763)b.box(0x394042,along,1.334,.343,.076,2.288,.085)
    }
    b.box(0x293d41,door,1.247,.354,1.426,2.378,.12)
    b.box(lit?0x917158:0x375661,door,1.27,.421,1.281,2.254,.037,m.metal)
    b.box(0x323838,door,1.274,.467,.057,2.263,.08)
    if(!low){
      for(const s of [-1,1]){
        b.box(0xbab9ad,door+s*.095,1.062,.528,.032,.488,.053,m.metal)
        b.box(face,s*(width*.5-.111),1.25,.291,.222,2.566,.117)
      }
      b.box(0x37484e,0,2.019,.348,width-.21,.061,.092)
      b.box(0x778588,0,.255,.35,width-.22,.085,.098)
      for(let j=0;j<count;j++){
        const along=span*(j+.5)-width*.5
        if(Math.abs(along-door)<.83+span*.43)continue
        const top=1.89-random()*.26
        b.box(0x8eabb3,along,top,.329,span-.145,.177,.019,m.metal)
        b.box(0x7b929c,along,top-.153,.329,span-.145,.067,.018,m.metal)
        if(!entrance && random()<.72){
          const shade=[0xd4a868,0xc9794f,0x82a8b7,0xd7d1b3][Math.floor(random()*4)]
          b.box(shade,along,.957,.338,span*.547,.722,.021)
          b.box(0xf0f0dd,along,1.116,.353,span*.4,.057,.014)
          b.box(0xf0f0dd,along,.991,.353,span*.32,.036,.014)
        }
      }
      const blinds=!kind && !entrance && random()<.172
      if(blinds){
        for(let i=0;i<9;i++)b.box(0x939899,0,2.299-i*.135,.397,width-.19,.122,.058,m.metal)
      }
    }
    if(entrance) {
      b.box(face,0,2.63,.628,width+.044,.295,1.27)
      b.box(light,0,2.477,.853,.67,.063,.361,lit?m.flat:m.lit)
      b.box(tint,.998,1.942,.383,.339,.244,.065)
      continue
    }
    const cover=!!kind || random()<.46
    b.box(cover?tint:face,0,2.911,.295,width+.047,.796,.442)
    b.box(0x40464b,0,3.339,.386,width+.097,.085,.613,m.metal)
    if(cover){
      b.box(tint,0,2.477,.674,width+.082,.071,.781,m.lit,0,.181)
      b.box(tint,0,2.301,1.045,width+.075,.245,.064)
      b.box(0xeeeadb,0,2.229,1.081,width+.079,.041,.013)
    }
    if(kind)b.panel(lettering(m,kind,night),0,2.931,.52,Math.min(width-.37,3.21),.601)
  }
  b.at()
}
