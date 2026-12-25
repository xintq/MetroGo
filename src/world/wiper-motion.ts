/** 单块工作窗的局部坐标。原点在下沿靠中间的一端，向外、向上为正。
 * 车内 SVG、车头材质、玻璃水膜和水滴都使用同一组尺寸，单位为千分之一窗格。 */
export const wiperRig={
  units:1000, pivotX:21, pivotY:1,
  heel:167, tip:902, clip:536, rise:10,
} as const
const {units,pivotX,pivotY,heel,tip,rise}=wiperRig
export const fullSweep=90
export interface WiperAngles {left:number;right:number}

/** 两侧从下沿向窗心扫动，略错开起步和落位，终点平滑反向。 */
export function wiperAngles(progress:number):WiperAngles {
  const turn=.5-Math.abs(.5-Math.max(0,Math.min(1,progress)))
  const delay=.036
  const lower=Math.max(0,turn-delay)/(1-2*delay)
  return {
    left:fullSweep*Math.sin(Math.PI*lower)**2,
    right:fullSweep*Math.sin(Math.PI*turn)**2,
  }
}

/** 窄屏只显示前窗中部，不能为适应竖屏把实体雨刷缩成两根短杆。 */
export function wiperLayout(width:number,height:number){
  return Math.max(.5*width,.92*height)
}

/** 输入为从前窗正中向外、从下沿向上的距离，已分别除以工作窗宽、高。
 * 到达中央时橡胶边缘带走两支刮片之间最后一线的水。 */
export function bladeAngle(outward:number,up:number){
  const x=outward*units-pivotX,y=up*units-pivotY
  const radius=Math.hypot(x,y)
  if(radius<heel || radius>tip || outward<0 || up<0)return Infinity
  const angle=Math.atan2(y,x)-Math.asin(rise/radius)
  return Math.min(fullSweep,Math.max(0,angle*180/Math.PI))
}

export function exteriorTravel(angles:WiperAngles){
  // 面向车头时画面左窗对应司机右手，右窗对应司机左手。
  return [angles.right/fullSweep,angles.left/fullSweep] as const
}

/** 和 bladeAngle 相同的反算，用于车内水膜和车外水珠。 */
export const wiperTrace=`
  const vec2 wiperPivot=vec2(${pivotX}.,${pivotY}.)/${units}.;
  const float rubberLift=${rise}./${units}.;
  const float wipeLimit=${fullSweep}.*.01745329252;
  vec2 wipeTrace(vec2 panePoint){
    vec2 p=panePoint-wiperPivot;
    float r=max(length(p),rubberLift);
    float phase=clamp((atan(p.y,p.x)-asin(rubberLift/r))/wipeLimit,0.,1.);
    float contact=smoothstep(${heel-6}./${units}.,${heel+6}./${units}.,r)
                  *(1.-smoothstep(${tip-6}./${units}.,${tip+6}./${units}.,r));
    return vec2(phase,contact*step(0.,min(panePoint.x,panePoint.y)));
  }
`
