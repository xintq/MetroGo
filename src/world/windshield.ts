import type { WebGLRenderer } from 'three'
import type { Options } from '../game/fleet'
import { WetGlass } from './wet-glass'
import { bladeAngle, fullSweep, wiperAngles, wiperLayout } from './wiper-motion'

interface Drop { x:number; y:number; size:number; slide:number; life:number; snow:boolean; drift:number }
const stroke=1.48

/** 由相同的双刮片轨迹清除水膜、水珠和积雪。关闭开关后先走完回程。 */
export class Windshield {
  private glass=document.getElementById('rain-glass') as HTMLCanvasElement
  private context=this.glass.getContext('2d')!
  private trim=this.glass.parentElement!
  private film:WetGlass
  private phase=0
  private angle=wiperAngles(0)
  private last=0
  private width=0
  private height=0
  private drops:Drop[]=[]
  private buildup=0
  private redraw=0
  private lastWipe=this.angle
  private paneWidth=0
  private reversed=false
  private active=false
  private previousMode=''
  private observer:ResizeObserver
  private notice=document.getElementById('glass-notice')!
  private condition=document.getElementById('glass-condition')!
  private hint=document.getElementById('glass-instruction')!
  private touch=matchMedia('(pointer:coarse)')
  private lastWeather=''
  private season?:Options['season']
  private weatherChoice?:Options['weather']
  private awaySince=0
  private painted=false

  get bladeAngles(){return this.angle}
  get deposits(){return this.film}

  constructor(renderer:WebGLRenderer){
    this.film=new WetGlass(renderer)
    this.observer=new ResizeObserver(()=>{
      const width=this.trim.clientWidth
      const height=this.trim.clientHeight
      if(!width || !height || (this.width===width && this.height===height))return
      // 旋转屏幕时保留附着量，不让雨雪瞬间消失。
      for(const drop of this.drops){
        drop.x*=width/this.width
        drop.y*=height/this.height
      }
      this.width=width
      this.height=height
      this.paneWidth=wiperLayout(width,height)
      this.trim.style.setProperty('--wipe-width',this.paneWidth+'px')
      this.glass.width=width
      this.glass.height=height
    })
    this.observer.observe(this.trim)
  }

  private leaveCab(){
    if(!this.notice.hidden)this.notice.hidden=true
    if(!this.painted)return
    this.painted=false
    this.context.clearRect(0,0,this.width,this.height)
    this.film.release()
  }

  /** 照片和影片期间不更新三维场景。回到三维视角时，以新位置的天气为准。 */
  hide(){
    this.leaveCab()
    if(!this.awaySince)this.awaySince=performance.now()*.001
    if(this.active){
      this.active=false
      document.documentElement.classList.remove('wiping')
    }
  }

  reset(){
    this.film.reset()
    this.drops.length=0
    this.context.clearRect(0,0,this.width,this.height)
    this.buildup=this.redraw=this.phase=0
    this.reversed=false
    this.angle=this.lastWipe=wiperAngles(0)
    this.trim.style.setProperty('--sweep','0deg')
    this.trim.style.setProperty('--sweep-left',this.angle.left+'deg')
    this.lastWeather=''
    this.notice.hidden=true
  }

  update(options:Options,rain:number,snow:number,speed:number){
    const wet=Math.max(rain,snow)>.1
    const powered=options.wipers==='on'||(options.wipers==='auto' && wet)
    const now=performance.now()*.001
    const dt=Math.max(0,Math.min(.083,now-this.last))
    this.last=now
    if(this.previousMode!==options.wipers){
      if(this.phase>=stroke)this.phase=0
      this.previousMode=options.wipers
    }
    const moving=powered || (this.phase>0 && this.phase<stroke)
    if(this.active!==moving){
      this.active=moving
      document.documentElement.classList.toggle('wiping',moving)
    }
    const inCab=options.camera==='cab'
    if(!inCab)this.leaveCab()
    // 手动换季或选天气时先清掉旧附着。随机天气自然过渡时仍保留干燥过程。
    if(options.season!==this.season || options.weather!==this.weatherChoice ||
       (this.awaySince && now-this.awaySince>2)){
      this.reset()
      this.season=options.season
      this.weatherChoice=options.weather
    }
    this.awaySince=0
    const autoInterval=2.86-.43*rain+.58*snow-Math.min(.6,speed*.024)
    const interval=options.wipers==='on'?1.68:autoInterval
    if(moving){
      // 低帧率下相邻两帧可能一去一回，仍须清除最靠近窗心的那一小段。
      if(this.phase<stroke*.5 && this.phase+dt>=stroke*.5)this.reversed=true
      this.phase+=dt
      if(this.phase>=interval || (!powered && this.phase>=stroke))this.phase=0
    }else this.phase=0
    const angle=wiperAngles(this.phase/stroke)
    if(inCab && (angle.right!==this.angle.right || angle.left!==this.angle.left || !this.painted)){
      this.trim.style.setProperty('--sweep',angle.right.toFixed(2)+'deg')
      this.trim.style.setProperty('--sweep-left',angle.left.toFixed(2)+'deg')
    }
    this.angle=angle
    if(!rain && !snow && !this.drops.length && !this.film.load){
      this.painted=inCab
      this.notice.hidden=true
      this.lastWipe=this.angle
      this.reversed=false
      this.film.release()
      return
    }
    this.redraw+=dt
    // 切去车厢或站台时继续积水、回位和干燥，只维护分区与雨滴位置。
    const intervalForGlass=inCab?1/36:moving?1/18:1/8
    if(this.redraw<intervalForGlass && (!inCab || this.painted))return
    this.film.update(this.redraw,rain,snow,speed,this.lastWipe,this.angle,this.reversed)
    if(this.width && this.height)this.draw(this.redraw,rain,snow,speed,inCab)
    this.lastWipe=this.angle
    this.reversed=false
    this.redraw=0
    this.painted=inCab
    if(!inCab)return
    const warning=!moving && wet && this.film.centerLoad>.35
    if(warning){
      const cover=snow>rain?'前挡积雪，':'前挡积水，'
      const caption=this.touch.matches?'点此开启雨刮':'按 R 开启雨刮'
      if(this.condition.textContent!==cover)this.condition.textContent=cover
      if(this.hint.textContent!==caption)this.hint.textContent=caption
    }
    if(this.notice.hidden===warning)this.notice.hidden=!warning
  }

  render(renderer:WebGLRenderer,options:Options) {
    if(options.camera==='cab')this.film.render(renderer,this.width,this.height,this.paneWidth,options.day!=='night')
    else this.notice.hidden=true
  }

  private draw(dt:number,rain:number,snow:number,speed:number,paint:boolean) {
    const {width:w,height:h,context:c}=this
    const intensity=rain+snow
    const max=Math.min(1450,Math.ceil(w*h*.00078))
    const weather=snow>rain?'snow':'rain'
    if(intensity>.12 && this.lastWeather!==weather){
      this.drops.length=0
      this.buildup=max*.26
      this.lastWeather=weather
    }
    if(!intensity && !this.drops.length)this.lastWeather=''
    this.buildup+=max*(.245+speed*.006)*(rain+snow*.74)*dt
    while(this.buildup>=1 && this.drops.length<max){
      const flake=Math.random()*intensity<snow
      this.drops.push({x:Math.random()*w,y:Math.random()*h,size:flake?.95+Math.random()**2*4.2:.68+Math.random()**2*2.7,
        slide:Math.random()**5,life:flake?4+Math.random()*8:2+Math.random()*5,snow:flake,drift:Math.random()*Math.PI*2})
      this.buildup--
    }
    this.buildup%=1
    const sweep=(side:'left'|'right')=>{
      const from=this.lastWipe[side]
      const to=this.angle[side]
      const low=Math.min(from,to)-1.15
      const high=this.reversed?fullSweep:Math.max(from,to)+1.15
      return (x:number,y:number)=>{
        if(from===to && !this.reversed)return false
        const outward=(side==='right'?x-w*.5:w*.5-x)/this.paneWidth
        if(outward<0)return false
        const angle=bladeAngle(outward,1-y/h)
        return angle>=low && angle<=high
      }
    }
    const left=sweep('left'),right=sweep('right')
    if(paint){
      c.clearRect(0,0,w,h)
      c.strokeStyle='rgba(200,225,247,.25)'
      c.lineWidth=1.36
      c.beginPath()
    }
    let visible=0
    for(const drop of this.drops){
      drop.life-=dt*(intensity>0?1:6)
      const flow=drop.slide*(drop.snow?1.9:19+speed*.58)
      drop.y+=dt*flow
      const drift=flow>3?Math.sin(drop.y*.061+drop.drift)*.15:0
      const slope=(drop.x/w-.5)*.51+drift
      drop.x+=dt*flow*slope
      if(drop.life<=0 || drop.y>=h || drop.x<0 || drop.x>w)continue
      if(left(drop.x,drop.y) || right(drop.x,drop.y))continue
      this.drops[visible++]=drop
      if(paint && !drop.snow && flow>3){
        c.moveTo(drop.x,drop.y)
        const trail=flow*.8
        c.quadraticCurveTo(drop.x-slope*trail*.55,drop.y-trail*.55,
          drop.x-(slope-drift)*trail,drop.y-trail)
      }
    }
    this.drops.length=visible
    if(!paint)return
    c.stroke()
    c.fillStyle='rgba(146,188,216,.24)'
    c.strokeStyle='rgba(11,38,53,.34)'
    c.lineWidth=.85
    c.beginPath()
    for(const {x,y,size,slide,snow:flake} of this.drops){
      if(flake)continue
      c.moveTo(x+size,y)
      c.ellipse(x,y,size,size*(1.15+slide*.8),0,0,Math.PI*2)
    }
    c.fill()
    c.stroke()
    c.fillStyle='rgba(248,255,255,.77)'
    c.beginPath()
    for(const {x,y,size,snow:flake,drift} of this.drops){
      if(flake){
        c.moveTo(x+size*.57*Math.cos(drift),y+size*.57*Math.sin(drift))
        c.ellipse(x,y,size*.57,size*(.4+.22*Math.sin(drift)**2),drift,0,Math.PI*2)
      }else{
        c.moveTo(x,y)
        c.arc(x-size*.32,y-size*.5,Math.min(.92,size*.46),0,Math.PI*2)
      }
    }
    c.fill()
    if(snow || this.lastWeather==='snow'){
      c.strokeStyle='rgba(246,252,255,.78)'
      c.lineWidth=1.11
      c.beginPath()
      for(const {x,y,size,snow:flake,drift} of this.drops){
        if(!flake || size<1.78)continue
        for(let i=0;i<3;i++){
          const a=i*Math.PI/3+drift
          const length=size*(.87+.13*Math.cos(drift+i*4))
          const dx=Math.cos(a)*length,dy=Math.sin(a)*length
          c.moveTo(x-dx,y-dy)
          c.lineTo(x+dx*.92,y+dy*.92)
        }
      }
      c.stroke()
    }
  }

  dispose(){
    this.observer.disconnect()
    this.film.dispose()
    document.documentElement.classList.remove('wiping')
  }
}
