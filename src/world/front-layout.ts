import * as T from 'three'
import { paint, type Materials } from './primitives'
import { vehicles,type Vehicle } from './livery-data'
import profiles from './front-windows.json'

/** 对应使用中的车头实拍分件。每个多边形由照片左上角起算的 x、y 像素交替组成。 */
export interface FrontLayout {
  size:number[]
  panes:number[][]
  trim:number[][]
  preserve?:number[][]
}

export const frontLayouts:Record<string,FrontLayout>=profiles

/** 大连一号线的照片包含车顶圆弧，下端只取到实物车钩座上方。 */
function frontBounds(u:number) {
  return .014+.065*(2*u-1)**4
}
export function photoRow(profile:Vehicle,u:number,v:number) {
  if(profile.front!=='dl1-depot')return v
  const from=frontBounds(u)
  return from+(.858-from)*v
}
export function geometryRow(profile:Vehicle,u:number,v:number) {
  if(profile.front!=='dl1-depot')return v
  const from=frontBounds(u)
  return (v-from)/(.858-from)
}

export function windowBounds(pane:number[]){
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
  for(let i=0;i<pane.length;i+=2){
    left=Math.min(left,pane[i])
    top=Math.min(top,pane[i+1])
    right=Math.max(right,pane[i])
    bottom=Math.max(bottom,pane[i+1])
  }
  return {left,top,right,bottom}
}

/** 红通道是替换范围，绿通道给车皮作 alphaTest，蓝通道区分封边的材质。
 * 挡风玻璃和车皮用相同的双曲面与同一张遮罩。玻璃背后没有第二张照片。
 */
export function cabMask(m:Materials,lineId:string,front:boolean) {
  const vehicle=vehicles[lineId]
  const source=front?vehicle.front:vehicle.side+'-cab'
  const {size:[w,h],panes,trim,preserve}=frontLayouts[source]
  const key='车窗分件 '+source
  const holder=m.surface(key,()=>{
    const mask=paint(w,h,ctx=>{
      ctx.fillStyle='#00ff00'
      ctx.fillRect(0,0,w,h)
      ctx.lineJoin='round'
      const polygon=(points:number[])=>{
        const outline=new Path2D()
        outline.moveTo(points[0],points[1])
        for(let i=2;i<points.length;i+=2)outline.lineTo(points[i],points[i+1])
        outline.closePath()
        return outline
      }
      const border=(outline:Path2D,weight:number,shade:string)=>{
        ctx.lineWidth=weight
        ctx.strokeStyle=shade
        ctx.stroke(outline)
      }
      const vintage=source==='dl201'
      const narrow=vintage || !front
      for(const row of trim){
        const edge=polygon(row)
        ctx.fillStyle='#ffff46'
        ctx.fill(edge)
        border(edge,narrow?1.4:3.2,'#ffff94')
        border(edge,1,'#ffff1b')
      }
      // 铭牌另按运营方的透明图印刷，填平原照片的字样及其反光，保留中门边缝。
      ctx.fillStyle='#ffff46'
      if(source==='cq2')ctx.fillRect(508,591,204,142)
      if(source==='sy10'){
        ctx.beginPath()
        ctx.ellipse(487,715,65,64,0,0,Math.PI*2)
        ctx.fill()
        ctx.fillRect(481,769,12,16)
      }
      for(const row of panes){
        const window=polygon(row)
        // 由外向内依次是金属收边、橡胶密封条、内缘和镂空玻璃。
        border(window,narrow?8:19,'#ffff96')
        border(window,narrow?6:15,'#ffff13')
        border(window,narrow?3:6,'#ffff49')
        border(window,narrow?1:3,'#ffff07')
        ctx.fillStyle='#ff0000'
        ctx.fill(window)
      }
      if(front){
        const [l,t,r,b]=vehicle.display
        const signs=new Path2D()
        signs.roundRect(l*w-4,t*h-4,(r-l)*w+8,(b-t)*h+8,5)
        ctx.fillStyle='#ffff15'
        ctx.fill(signs)
        border(signs,2,'#ffff83')
      }
      for(const row of preserve??[]){
        ctx.fillStyle='#00ff00'
        ctx.fill(polygon(row))
      }
    })
    mask.anisotropy=8
    mask.colorSpace=T.NoColorSpace
    return mask
  }) as T.MeshBasicMaterial
  return holder.map!
}
