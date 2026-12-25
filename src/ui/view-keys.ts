import {cameraOrder,cameras} from '../game/fleet'
import {icon,type Icon} from './icons'

const symbols:Icon[]=['Cab','Eye','TramFront','Armchair','UsersRound','MapPinned','PlayCircle']
const labels=['驾驶室','前方','车外','车厢','站台','站外','实拍']

export function cameraFan() {
  return `<nav id="camera-fan" aria-label="切换视角">
    ${cameraOrder.map((id,i)=>
      `<button type="button" class="view-key" data-camera="${id}" aria-label="${cameras[id]}" aria-keyshortcuts="${i+1}" title="${cameras[id]}（${i+1}）" aria-pressed="false">
        <svg class="sector" aria-hidden="true"><path/></svg>
        <span>${icon(symbols[i],20)}<b>${labels[i]}</b></span>
      </button><kbd class="view-number" aria-hidden="true">${i+1}</kbd>`).join('')}
  </nav>`
}

type Point=[number,number]

function rounded(corners:Point[],radius:number){
  const inset=(a:Point,b:Point)=>{
    const ratio=radius/Math.hypot(a[0]-b[0],a[1]-b[1])
    return [a[0]+(b[0]-a[0])*ratio,a[1]+(b[1]-a[1])*ratio].join(' ')
  }
  return corners.map((p,i)=>{
    const start=inset(p,corners[(i+3)%4])
    const end=inset(p,corners[(i+1)%4])
    return `${i?'L':'M'}${start} Q${p.join(' ')} ${end}`
  }).join(' ')+'Z'
}

/** 以仪表盒的实际宽度作弧。图标和字保持竖直，边界和点击区域共用同一组顶点。 */
export function fitCameraFan(){
  const fan=document.getElementById('camera-fan')!
  const keys=Array.from(fan.querySelectorAll<HTMLButtonElement>('[data-camera]:not([hidden])'))
  const width=fan.clientWidth,height=fan.clientHeight
  if(!width || !height || !keys.length)return
  const sizing=getComputedStyle(fan)
  const rise=parseFloat(sizing.paddingBottom)
  const keyHeight=parseFloat(sizing.paddingTop)
  const depth=height-rise-keyHeight
  const pitch=width/keys.length
  const gutter=Math.min(3.2,Math.max(1.7,pitch*.061))
  const taper=Math.min(depth*.33,width*.058,rise*.55)
  const label=Math.max(9,Math.min(15,depth*.255,pitch*.266))
  const symbol=Math.max(13,Math.min(24,depth*.423,pitch*.48))
  fan.style.setProperty('--key-type',label+'px')
  fan.style.setProperty('--symbol',symbol+'px')
  fan.style.setProperty('--key-gap',Math.max(1,(depth-label-symbol)*.16)+'px')
  const point=(u:number,bottom:boolean):Point=>[
    width*.5+u*(width*.5-(bottom?taper:0)),rise*u*u+(bottom?depth-1:1),
  ]
  for(const [i,key] of keys.entries()){
    const start=2*i/keys.length-1+gutter/width
    const end=2*(i+1)/keys.length-1-gutter/width
    const shape=[point(start,false),point(end,false),point(end,true),point(start,true)]
    const left=Math.min(...shape.map(p=>p[0]))-1,top=Math.min(...shape.map(p=>p[1]))-1
    const right=Math.max(...shape.map(p=>p[0]))+1,bottom=Math.max(...shape.map(p=>p[1]))+1
    const corners=shape.map(([x,y]):Point=>[x-left,y-top])
    const outline=rounded(corners,Math.min(6,pitch*.142,depth*.14))
    Object.assign(key.style,{
      left:left+'px',top:top+'px',width:right-left+'px',height:bottom-top+'px',
      clipPath:`path('${outline}')`,
    })
    key.querySelector('path')!.setAttribute('d',outline)
    const content=key.querySelector('span')!
    const center=(start+end)*.5
    content.style.left=(width*.5+center*(width-taper)*.5-left)+'px'
    content.style.top=(depth*.5+rise*center*center-top)+'px'
    const number=key.nextElementSibling as HTMLElement
    number.style.left=((shape[2][0]+shape[3][0])*.5)+'px'
    number.style.top=((shape[2][1]+shape[3][1])*.5+1.6)+'px'
    if(i===0){
      key.querySelector('b')!.textContent=pitch<36?'驾驶':labels[0]
      content.style.marginLeft='1px'
    }
  }
}
