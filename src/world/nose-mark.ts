import * as T from 'three'
import { operatorMark } from '../game/operators'
import type { Line } from '../game/network'
import { vehicles } from './livery-data'
import { frontLayouts } from './front-layout'
import { paint,text,type Materials } from './primitives'

interface Badge {
  bounds:[number,number,number,number]
  serial?:string
  route?:string
  color:string
}

/** 坐标从实车正面图量取。这里保留实拍车身编号，调度台上的模拟车次独立变化。 */
export const badges:Record<string,Badge>={
  dl5:{bounds:[461,649,564,752],color:'#0075b8'},
  sy2:{bounds:[431,738,539,846],color:'#d71628'},
  sy3:{bounds:[417,711,565,859],color:'#f23743'},
  sy9:{bounds:[455,668,569,782],color:'#e7192a'},
  sy10:{bounds:[418,648,555,785],color:'#de1e32'},
  cq1:{bounds:[353,782,624,861],route:'1',color:'#b12c41'},
  cq2:{bounds:[508,599,706,730],serial:'020621',route:'2',color:'#00833f'},
  cq3:{bounds:[506,727,703,894],serial:'030131',route:'3',color:'#155398'},
  cq5:{bounds:[375,765,590,833],route:'5',color:'#146598'},
  cqloop:{bounds:[377,757,593,824],route:'0',color:'#9b771e'},
  cq9:{bounds:[376,758,592,828],route:'9',color:'#922948'},
  cq10:{bounds:[378,754,593,821],route:'10',color:'#92366a'},
}

function chongqingPlate(c:CanvasRenderingContext2D,image:HTMLImageElement,plate:Badge){
  const high=c.canvas.height
  const height=plate.serial?Math.round(high*.49):high-14
  const cy=height*.5+(plate.serial?14:7)
  const scale=height/174
  c.save()
  c.translate(256,cy)
  c.scale(1,scale)
  // 运营方的透明图四周有留白，取横向标记的有效范围。
  c.drawImage(image,18,186,476,140,-187,-43,290,86)
  c.globalCompositeOperation='source-in'
  c.fillStyle=plate.color
  c.fillRect(-256,-90,512,180)
  c.restore()

  c.save()
  c.translate(256,cy)
  c.scale(1,scale)
  c.transform(1,0,-.17,1,0,0)
  if(plate.route==='3'){
    text(c,'3',151,5,111,plate.color,'center',84,900)
  }else{
    c.fillStyle=plate.color
    c.beginPath()
    c.roundRect(108,-43,88,84,11)
    c.fill()
    text(c,plate.route!,151,2,83,'#fcfff8','center',79,800)
  }
  c.restore()
  c.save()
  c.globalCompositeOperation='destination-over'
  c.beginPath()
  c.ellipse(256,cy,236,height*.5,0,0,Math.PI*2)
  const silver=c.createLinearGradient(0,cy-height*.5,0,cy+height*.5)
  silver.addColorStop(0,'#c6d1d6')
  silver.addColorStop(.38,'#fcfff8')
  silver.addColorStop(.87,'#e1e9e9')
  silver.addColorStop(1,'#879499')
  c.fillStyle=silver
  c.fill()
  c.restore()
  if(plate.serial)text(c,plate.serial,256,high*.795,Math.round(high*.373),'#f4f8fa','center',431,800)
}

export function noseMark(m:Materials,line:Line){
  const name=vehicles[line.id].front
  const badge=badges[name]
  if(!badge)return
  const [width,height]=frontLayouts[name].size
  const [l,t,r,b]=badge.bounds
  const bounds=new T.Vector4(l/width,t/height,r/width,b/height)
  const holder=m.surface('车头标志 '+name,()=>{
    const image=new Image()
    const texture=paint(512,Math.round(512*(b-t)/(r-l)),ctx=>{
      image.onload=()=>{
        if(badge.route)chongqingPlate(ctx,image,badge)
        else{
          ctx.drawImage(image,0,0,512,512)
          ctx.globalCompositeOperation='source-in'
          ctx.fillStyle=badge.color
          ctx.fillRect(0,0,512,512)
          if(name==='sy9'){
            // 沈阳 0914 的圆标贴在深色面板上，金属底座只在标志内可见。
            ctx.globalCompositeOperation='destination-over'
            ctx.fillStyle='#efeae1'
            ctx.beginPath()
            ctx.arc(256,256,217,0,Math.PI*2)
            ctx.fill()
          }else if(name==='dl5'){
            ctx.globalCompositeOperation='destination-over'
            // 原车灯晕已连续保留在底漆上。只绘制发光圆盘，避免方形画布裁断光晕。
            ctx.fillStyle='#edfbff'
            ctx.beginPath()
            ctx.arc(256,256,225,0,Math.PI*2)
            ctx.fill()
          }
        }
        texture.needsUpdate=true
      }
    })
    texture.anisotropy=12
    texture.addEventListener('dispose',()=>{image.onload=null})
    image.src=operatorMark(line.city)
    return texture
  },true) as T.MeshBasicMaterial
  return {bounds,map:holder.map!}
}
