import {MathUtils, Vector3} from 'three'

export interface ScreenBox {left:number;top:number;right:number;bottom:number}
interface Layout {width:number;height:number;panels:ScreenBox[]}
export interface Pin {x:number;y:number;width:number;height:number}

export function plazaLayout(canvas:HTMLElement,panels:HTMLElement[]):Layout{
  const area=canvas.getBoundingClientRect()
  const boxes=panels.map(panel=>panel.getBoundingClientRect()).filter(box=>box.width && box.height)
  return {
    width:Math.max(1,area.width),height:Math.max(1,area.height),
    panels:boxes.map(box=>({
      left:box.left-area.left,top:box.top-area.top,right:box.right-area.left,bottom:box.bottom-area.top,
    })),
  }
}

/** 按屏幕可用空间取景。把车站、出入口和低层交通建筑投影到同一个镜头平面，
 * 由视锥四边反求最近的拍摄距离，避免陡坡和近处的出入口越过下边缘。 */
export function framePlaza(points:Vector3[],layout:Layout,projectionY:number,detail:boolean) {
  const {width,height,panels}=layout
  const side=MathUtils.clamp(width*.08,24,76)
  const margin=MathUtils.clamp(height*.086,14,55)
  let left=side,top=margin,right=width-side,bottom=height-margin
  for(const panel of panels){
    if(panel.top>height*.55){
      bottom=Math.min(bottom,panel.top-10)
    }else if(height<300 && width>height*2.7 && panel.left<width*.1){
      left=Math.max(left,panel.right+30)
    }else if(panel.left<width*.1){
      top=Math.max(top,panel.bottom+13)
    }else if(panel.right>width*.9 && panel.bottom>margin){
      right=Math.min(right,panel.left-30)
    }
  }
  if(right-left<width*.4){left=side;right=width-side}
  if(bottom-top<Math.max(1,height*.25)){top=margin;bottom=height-margin}
  const focal=height*.5*projectionY
  const x0=(left-width*.5)/focal,x1=(right-width*.5)/focal
  const y0=(height*.5-bottom)/focal,y1=(height*.5-top)/focal
  const pitch=.906
  const origin=points[0]
  let best:{focus:Vector3;theta:number;radius:number;cost:number}|undefined
  // 取近似正面的角度。出入口跨度很大时稍微侧转，缩短视距以保留街道细节。
  for(const theta of (detail?[-.33,.19,-.72]:[.19,-.26,.62,-.72,1.08])){
    const forward=new Vector3(Math.sin(theta),0,Math.cos(theta))
    const across=new Vector3(forward.z,0,-forward.x)
    const eye=forward.clone().multiplyScalar(Math.cos(pitch)).setY(Math.sin(pitch))
    const up=eye.clone().cross(across)
    let minU=Infinity,maxU=-Infinity,minV=Infinity,maxV=-Infinity
    let nearest=0
    for(const point of points){
      const offset=point.clone().sub(origin)
      const u=offset.dot(across),v=offset.dot(up),w=offset.dot(eye)
      minU=Math.min(minU,u+x0*w)
      maxU=Math.max(maxU,u+x1*w)
      minV=Math.min(minV,v+y0*w)
      maxV=Math.max(maxV,v+y1*w)
      nearest=Math.max(nearest,w)
    }
    const distance=Math.max(detail?147:228,nearest+70,(maxU-minU)/(x1-x0),(maxV-minV)/(y1-y0))
    const dx=(maxU+minU-distance*(x1+x0))*.5
    const dy=(maxV+minV-distance*(y1+y0))*.5
    const focus=origin.clone().addScaledVector(across,dx).addScaledVector(up,dy)
    const back=(focus.y-origin.y)/eye.y
    focus.addScaledVector(eye,-back)
    const cost=distance*(1+.06*Math.abs(theta-(detail?-.33:.19)))
    if(!best || cost<best.cost)best={focus,radius:distance+back,theta,cost}
  }
  return best!
}

function overlaps(a:ScreenBox,b:ScreenBox,margin:number) {
  return a.left<b.right+margin && a.right>b.left-margin && a.top<b.bottom+margin && a.bottom>b.top-margin
}

/** 标签沿屏幕寻找就近空位。只移动文字，引线的另一端保留在原始站点或出入口。 */
export function placePins(pins:Pin[],layout:Layout,buildings:ScreenBox[]){
  const {width,height,panels}=layout
  const placed=[...panels,...buildings]
  const anchors=pins.map(({x,y})=>({left:x-3,top:y-3,right:x+3,bottom:y+3}))
  return pins.map((pin,index)=>{
    const {x,y}=pin
    if(x<0 || y<0 || x>width || y>height)return
    const w=pin.width*.5,h=pin.height*.5
    const gap=index===0?MathUtils.clamp(height*.053,10,40):8
    let best:ScreenBox|undefined,score=Infinity
    // 常规点直接向上引出。密集出入口以相邻标签和面板边缘为候选，找最近的空位。
    const xs=[x,x-w-gap,x+w+gap]
    const ys=[y-h-gap,y+h+gap,y]
    for(const box of placed){
      xs.push(box.left-w-5,box.right+w+5)
      ys.push(box.top-h-5,box.bottom+h+5)
    }
    for(const u of xs)for(const v of ys){
      const cx=MathUtils.clamp(u,w+5,width-w-5)
      const cy=MathUtils.clamp(v,h+5,height-h-5)
      const cost=Math.hypot(cx-x,cy-y)+(cy>y?3:0)+(cx===x?0:4)
      if(cost>=score)continue
      const box={left:cx-w,top:cy-h,right:cx+w,bottom:cy+h}
      if(anchors.some(anchor=>overlaps(box,anchor,2)) || placed.some(item=>overlaps(box,item,4)))continue
      best=box
      score=cost
    }
    if(!best)return
    placed.push(best)
    return {x:best.left+w,y:best.top+h}
  })
}
