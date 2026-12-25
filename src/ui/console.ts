import type { Fleet } from '../game/fleet'
import { cameraFan,fitCameraFan } from './view-keys'
import { MasterHandle } from './master-handle'
import { TripMap } from './trip-map'
import { formatDistance, shortName } from '../game/network'
import { operatorMark, operatorName } from '../game/operators'
import type { Train } from '../game/train'
import { DWELL_SECONDS } from '../game/train'
import { rideFor } from '../game/recordings'
import { weatherNames, seasonNames, type Weather } from '../game/weather'
import { drivingAdvice } from '../game/advice'
import { wiperRig } from '../world/wiper-motion'
import { icon, button, type Icon } from './icons'

const gaugePoint=(value:number,r:number)=>{
  const angle=(141+value/120*258)*Math.PI/180
  return [110+Math.cos(angle)*r,110+Math.sin(angle)*r]
}
function arc(from:number,to:number,r:number) {
  return `M ${gaugePoint(from,r).join(' ')} A ${r} ${r} 0 ${to-from>83?1:0} 1 ${gaugePoint(to,r).join(' ')}`
}

function speedometer(scale=120) {
  let marks=''
  const interval=scale<=60?1:2
  for(let i=0;i<=scale;i+=interval){
    const major=i%(interval*5)===0
    const normalized=i*120/scale
    const a=gaugePoint(normalized,90),b=gaugePoint(normalized,major?80:85.5)
    marks += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${major?'#e1f4ff':'#8cabc3'}" stroke-width="${major?2.45:1.26}" />`
    if(i%(interval*10)===0) {
      const [x,y]=gaugePoint(normalized,66.4)
      marks+=`<text x="${x}" y="${y+4.4}" text-anchor="middle" fill="#d8e8f7" font-size="12.5" font-weight="600">${i}</text>`
    }
  }
  return `<div class="dial">
    <svg viewBox="0 0 220 204" class="dial-scale" aria-hidden="true">
      <defs><linearGradient id="acceleration" x1="0%" y1="0%" x2="100%" y2="0%"><stop stop-color="#489efe"/><stop offset="1" stop-color="#42ffcb"/></linearGradient></defs>
      <path d="${arc(0,120,96)}" stroke="#30455b" stroke-width="6" stroke-linecap="round" fill="none"/>
      <path d="${arc(100,120,96)}" class="limit-arc" stroke="#ff825f" stroke-width="5.6" stroke-linecap="round" fill="none"/>
      <path d="${arc(0,120,96)}" id="speed-arc" stroke="url(#acceleration)" stroke-width="6.8" stroke-linecap="round" fill="none" pathLength="120" stroke-dasharray="0 120"/>
      ${marks}
      <g id="speed-pointer"><path d="M10 106L36 110L10 114Z" fill="#4ddcff"/></g>
    </svg>
    <div class="readout"><strong id="speed">0</strong><small>km/h</small></div>
    <div class="drive-state" id="drive-state">准备发车</div>
  </div>
  <div class="speed-limit" title="线路限速（km/h）"><div id="limit">100</div><span>限速</span></div>`
}

function actionKey(action:string,label:string,glyph:Icon,key:string) {
  return `<button type="button" class="action-key" data-action="${action}" title="${label}（${key}）">
    <span class="push-ring" aria-hidden="true"><span class="key-icon">${icon(glyph,23)}</span></span>
    <span class="engraving"><span class="key-label">${label}</span><kbd>${key}</kbd></span>
  </button>`
}

function controller() {
  const ticks=Array.from({length:9},(_,i)=>i===4?'N':(i<4?'B':'P')+Math.abs(i-4))
  return `<section class="power-housing housing" aria-label="牵引制动控制台">
    <div class="master-plate">
      <div class="detent-labels">
        <button type="button" class="brake" data-action="brake" title="前推制动（S）">制动<kbd>S</kbd></button>
        <button type="button" class="coast" data-action="coast" title="中位惰行（X）">惰行<kbd>X</kbd></button>
        <button type="button" class="accelerate" data-action="accelerate" title="后拉牵引（W）">加速<kbd>W</kbd></button>
      </div>
      <div class="lever" id="lever">
        <div class="ticks" aria-hidden="true">${ticks.map((name,i)=>`<span class="tick n${i}" data-level="${i-4}">${name}</span>`).join('')}</div>
        <div class="slot"></div>
        <div class="pointer"></div>
        <canvas id="handle" aria-hidden="true"></canvas>
        <input id="power" type="range" min="-4" max="4" value="0" step="1" aria-orientation="vertical"
          aria-label="主控手柄，前推制动、回中惰行、后拉牵引" title="拖动或点档位 · 前推制动，后拉加速"/>
      </div>
    </div>
    <div class="aux-plate">
      <span class="notch-window"><strong id="notch">惰行 N</strong></span>
      <button type="button" data-action="wipers" aria-keyshortcuts="R" class="wiper-key" title="自动、常开、关闭（R）">
        ${icon('Wipers',19)}<span>雨刮</span><strong id="wiper-mode">自动</strong>
      </button>
      <button type="button" data-action="emergency" title="紧急制动（空格）">
        <span class="emergency-cap"></span><b>紧急制动</b>
      </button>
    </div>
  </section>`
}

function cabTrim() {
  const {units,pivotX,pivotY,heel,tip,clip,rise}=wiperRig
  return `<div class="trim" aria-hidden="true">
    <span class="pillar left"></span><span class="pillar right"></span>
    <canvas id="rain-glass"></canvas>
    ${['left','right'].map(side=>`<div class="wiper-pivot ${side}">
      <svg class="wiper" viewBox="0 0 ${units} ${units}" preserveAspectRatio="none" aria-hidden="true">
        <g transform="translate(${pivotX} ${units-pivotY})" stroke-linecap="round" fill="none">
          <g class="wiper-arm">
            <path d="M0 0L${clip} ${-rise} M31 4L${clip-26} 0" stroke="#0a131c" stroke-width="8"/>
            <path d="M0 -2L${clip} ${-rise-2}" stroke="#495764" stroke-width="3"/>
            <path d="M6 -3L${clip-12} ${-rise-3}" stroke="#89969c" stroke-width="1.3"/>
            <g transform="translate(0 ${-rise})">
              <line class="wiper-rubber" x1="${heel}" x2="${tip}" stroke="#09121a" stroke-width="9"/>
              <path d="M${heel+2} -3H${tip-2}" stroke="#75838c" stroke-width="1.5"/>
              <path d="M${heel+87} -1L${clip-71} -4H${clip+71}L${tip-87} -1" stroke="#202d36" stroke-width="6"/>
              <path d="M${clip-34} 0H${clip+34}" stroke="#111b23" stroke-width="15"/>
              <circle cx="${clip}" r="5" fill="#121d28" stroke="#82929e" stroke-width="1.5"/>
            </g>
          </g>
          <circle r="13" fill="#10212a" stroke="#606e78" stroke-width="3"/>
          <circle r="6" fill="#303e4a" stroke="#09141e" stroke-width="2"/>
        </g>
      </svg>
    </div>`).join('')}
  </div>`
}

export function cockpit() {
  return `<section class="view" aria-label="三维地铁视窗">
    <canvas id="world" aria-label="驾驶场景，按住拖动环视，双击回正"></canvas>
    <div id="scene-setup" role="status">
      <span class="game-logo" role="img" aria-label="地铁出发！ MetroGo!"></span>
      <span>正在载入轨道和车站…</span>
    </div>
    <video id="live-ride" muted playsinline preload="none" aria-label="与列车里程同步的实拍画面"></video>
    <div id="film-source" class="smoke"></div>
    ${cabTrim()}
    <aside id="trip-map" aria-label="全程路线示意图">
      <div class="map-bar">
        <button data-action="map-route" id="map-title" title="查看线路图"></button>
        <button data-action="fold-map" aria-controls="map-drawing" aria-expanded="true" title="折叠路线图">${icon('ChevronUp',18)}</button>
      </div>
      <div id="map-drawing"></div>
    </aside>
    <aside id="departure" class="departure smoke" aria-label="始发列车介绍" hidden></aside>
    <section id="neighborhood" aria-label="站外实景">
      <div class="street-box smoke">
        <div class="street-nav">
          <button data-action="street-prev" aria-label="查看上一站" title="上一站">${icon('ChevronLeft',20)}</button>
          <strong id="street-station"></strong>
          <button data-action="street-next" aria-label="查看下一站" title="下一站">${icon('ChevronRight',20)}</button>
          <button data-action="street-mode" id="street-mode">三维鸟瞰</button>
          <button data-action="street-along" id="street-along" title="查看沿途实景" hidden>沿线</button>
          <button data-action="street-follow" id="street-follow" title="回到列车所在站" hidden>${icon('LocateFixed',17)}跟车</button>
        </div>
        <span id="street-info"></span>
      </div>
      <span id="street-status" hidden></span>
      <span class="photo-credit">© 百度地图 · GS(2024)5218</span>
      <span class="land-credit">© OpenStreetMap 贡献者 · GBA · EOxCloudless</span>
    </section>
  </section>
  <section class="desk" aria-label="列车驾驶台">
    <div class="lip" aria-hidden="true"></div>
    <header class="topbar">
      <button type="button" class="route-select" data-action="routes" title="切换城市和线路">
        <img id="operator-mark" alt="" width="47" height="47"/>
        <span class="route-text">
          <span class="route-identity"><strong id="city-name"></strong><b id="line-badge"></b></span>
          <span class="route-to"><span id="direction"></span><i></i><span id="train-id"></span></span>
        </span>${icon('ChevronDown',19)}
      </button>
      <div class="running-status">
        <div class="guide" id="guide" role="status"></div>
        <div class="time-controls">
          <button type="button" class="weather-switch" data-action="settings" title="天气设置" aria-label="天气设置">
            <span id="sun-icon">${icon('Sun',20)}</span><span id="season-name"></span><span id="weather-name"></span>
          </button>
          <time id="clock">08:15:00</time>
          <button type="button" data-action="rate" title="调整时间倍速（T）">${icon('FastForward',16)}<span id="rate">1×</span></button>
          <button type="button" data-action="fullscreen" title="全屏（F）" aria-label="全屏">${icon('Maximize',17)}</button>
        </div>
      </div>
      <nav class="head-tools" aria-label="运营工具">
        <div class="nav-tools">
          <button data-action="routes" title="线路图（M）" aria-label="线路图">${icon('Map',21)}<span>线路图</span></button>
          <button data-action="fleet" title="列车调度（G）" aria-label="列车调度">${icon('Fleet',22)}<span>列车调度</span></button>
        </div>
        <div class="system-tools">
          ${button('mute','静音','Volume2','V')}
          ${button('settings','设置','Settings')}
          ${button('help','驾驶指南','CircleQuestionMark','?')}
        </div>
        ${button('pause','暂停','Pause','P')}
      </nav>
    </header>
    <div class="instrument-row">
      <div class="speed-housing housing">
        ${cameraFan()}
        <div class="meter-face">${speedometer()}</div>
      </div>
      <div class="center-column">
        <section class="line-screen" aria-label="行车信息">
          <div class="service-panel">
            <button type="button" class="screen-top" data-action="routes" aria-label="查看或调整停靠站">
              <span class="next-label" id="next-label">下一站</span>
              <strong id="next-name"></strong><span id="dist"></span>
            </button>
            <div class="desk-display">
              <div id="radio" class="radio" role="status" hidden></div>
              <div id="toast" role="status" hidden></div>
              <div id="glass-notice" role="status" hidden>
                <button type="button" data-action="wipe-now">${icon('Wipers',16)}<span><span id="glass-condition"></span><span id="glass-instruction"></span></span></button>
              </div>
            </div>
            <span class="door-light"><i></i><span id="doors-state">车门已关</span></span>
            <button type="button" id="stop-chain" data-action="routes" aria-label="车站顺序和线路图"></button>
          </div>
        </section>
        <div class="service-keys">
          ${actionKey('doors','开门','DoorsOpen','D')}
          ${actionKey('announce','报站','AudioLines','B')}
          ${actionKey('horn','鸣笛','Megaphone','H')}
          <button type="button" class="action-key auto-switch" data-action="auto" title="切换自动驾驶（A）" aria-pressed="false">
            <span class="rotary-ring" aria-hidden="true"><i></i></span>
            <span class="engraving"><span class="key-label">自动驾驶</span><kbd>A</kbd></span>
          </button>
        </div>
      </div>
      ${controller()}
    </div>
  </section>
  <dialog id="panel" aria-labelledby="modal-title"></dialog>`
}

export function el<T extends HTMLElement=HTMLElement>(id:string) {
  return document.getElementById(id) as T
}
export function action(id:string) {
  return document.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!
}

function label(id:string,value:string|number) {
  const node=el(id)
  if (node.textContent!==String(value)) node.textContent=String(value)
}

function nextGuide(t:Train,fleet:Fleet):[Icon,string,string?] {
  const s=t.state
  if (s.held) return ['Pause','列车已暂停运营','恢复运营']
  if (s.phase==='complete') return ['Trophy',`终点站到达 · 本次已停靠 ${t.stops.filter(st=>!st.pass).length-1} 站`,'折返']
  if (t.canAlign) return ['Crosshair',s.phase==='missed'?'已越过停车标，请对位':'离停车标只有几米了','自动对位']
  if (s.opening) {
    if(s.doorDelay>0)return ['DoorsOpen',`${t.passengerSide}侧开门提示音 · 请先下后上`]
    if(s.door<1) return ['DoorsOpen',`${t.passengerSide}侧车门正在打开`]
    if(!s.boarded) return ['UsersRound',`乘客上下车中 · ${Math.ceil(DWELL_SECONDS-s.dwell)} 秒`]
    if(s.auto) return ['UsersRound',`乘客已上车 · ${s.passengers} 人在车上`]
    return ['CheckCircle2',t.last?'乘客已下车，请关门结束本次行程':'乘客已上车，请关门']
  }
  if(s.doorDelay>0)return ['DoorsClose',`关门提示 · ${Math.ceil(s.doorDelay)} 秒后关门`]
  if (s.door) return ['DoorsClose','车门正在关闭，请稍等']
  if (s.phase==='arrived') return ['MapPin',`已停稳，请开${t.passengerSide}侧车门`]
  if (s.phase==='ready') {
    if(s.auto) return ['Auto','自动驾驶即将发车']
    return ['Lightbulb',fleet.options.assist ? '按 W 或点「加速」发车' : '点「加速」发车，手动刹车']
  }
  if (s.emergency && s.speed>0) return ['CircleAlert','紧急制动中']
  if (s.braking) return ['Gauge',`正在自动停车 · 还剩 ${Math.ceil(t.remaining)} 米`]
  if(s.speed===0) return ['Lightbulb','点击「加速」继续行驶']
  if(!fleet.options.assist && !s.auto && t.remaining<t.stopDistance+28) {
    return ['CircleAlert',`准备停车 · 剩余 ${Math.ceil(t.remaining)} 米`]
  }
  if(s.auto) return ['Auto','自动驾驶中，操作手柄即可接管']
  if (s.near) return ['MapPin',`即将到达${t.next.name}，请准备停车`]
  if (s.power>0 && t.speedKmh<t.limit-.2) return ['Gauge',`正在加速 · 距${shortName(t.next.name)} ${formatDistance(t.remaining)}`]
  if (s.power<0) return ['Gauge','正在制动，点「惰行」松开刹车']
  return ['Lightbulb',fleet.options.assist ? '辅助停车已开启' : `按 S 制动 · 建议制动距离 ${Math.ceil(t.stopDistance)} 米`]
}

export class Dashboard {
  private handle=new MasterHandle(el<HTMLCanvasElement>('handle'))
  private map=new TripMap()
  private lastTrain?:Train
  private lastTrip=''
  private lastStops=''
  private lastMessage=''
  private wasOpening=false
  private lastSun=''
  private lastView=''
  private lastSound?:boolean
  private lastWipers=''
  private lastPower=Infinity
  private lastLimit=0
  private dialMax=120
  private lastAuto?:boolean
  private arc=document.getElementById('speed-arc')!
  private pointer=document.getElementById('speed-pointer')!
  private lastSpeed=-1
  private toastTimer=0
  private radioTimer=0

  toast(message:string) {
    if (!message) return
    const node=el('toast')
    node.hidden=false
    node.textContent=message
    window.clearTimeout(this.toastTimer)
    this.toastTimer=window.setTimeout(()=>node.hidden=true,2200)
  }

  broadcast(message:string,real:boolean,duration=4.2) {
    const node=el('radio')
    node.hidden=false
    node.innerHTML=`${icon('AudioLines',22)}<b>${message}</b><span>${real?'实录':'提示'}</span>`
    window.clearTimeout(this.radioTimer)
    this.radioTimer=window.setTimeout(()=>node.hidden=true,duration*1000)
  }

  private route(t:Train,season:Fleet['options']['season']) {
    const {line,state:s}=t
    const max=line.kind==='tram'?60:line.speed>120?160:120
    if(max!==this.dialMax){
      this.dialMax=max
      document.querySelector('.meter-face')!.innerHTML=speedometer(max)
      this.arc=el('speed-arc')
      this.pointer=el('speed-pointer')
      this.lastSpeed=-1
      this.lastLimit=0
    }
    document.documentElement.style.setProperty('--line',line.color)
    document.documentElement.style.setProperty('--ink-on-line',line.color==='#FCD600' || line.color==='#EB81B9' ? '#1b2f3e':'#fff')
    label('city-name',operatorName(line))
    const mark=el<HTMLImageElement>('operator-mark')
    mark.src=operatorMark(line.city)
    mark.dataset.city=line.city
    label('line-badge',line.name)
    label('direction',t.directionLabel)
    label('train-id',s.id)
    const service=t.stops.filter(station=>!station.pass)
    const km=(t.end.distance/1000).toFixed(2)
    const models:Record<string,string>={dl12:'FG 系列',dl201:'复古有轨电车',dl202:'低地板有轨电车'}
    const model=line.kind==='monorail'?'跨座式单轨':models[line.id]
    const equipment=model?model+' · ':''
    el('departure').innerHTML=`
      <strong>${icon('TramFront',18)}${t.originLabel} ${icon('ArrowRight',14)} ${shortName(t.end.name)}</strong>
      <span>${equipment}${line.cars} 节编组 · 最高 ${line.speed} km/h</span>
      <span>${km} 公里 · 停靠 ${service.length} 站</span>`
    const ride=rideFor(t,season)
    const film=document.querySelector<HTMLButtonElement>('[data-camera="film"]')!
    film.hidden=!ride
    if(ride)film.title=`${ride.view}实拍（7）· ${ride.author}`
    fitCameraFan()
    const group=action('routes')
    group.setAttribute('aria-label',`切换线路，当前为${operatorName(line)}${line.name}，${t.directionLabel}`)
    this.lastStops=''
    el('radio').hidden=true
  }

  private stops(t:Train) {
    const s=t.state
    const current=s.current
    const key=`${current}-${t.atPlatform}-${s.phase}`
    if (key!==this.lastStops) {
      this.lastStops=key
      const status = (s.phase==='arrived' || t.last)
      label('next-label',status?'本站':'下一站')
      const selected=status?t.current:t.next
      const station=shortName(selected.name)
      label('next-name',station)
      const display=el('next-name')
      display.title=selected.name
      display.parentElement!.classList.toggle('here',status)
      display.parentElement!.classList.toggle('long-name',station.length>5)
      const list=t.stops.filter(a=>!a.pass)
      const now=list.indexOf(t.current)
      const start=Math.max(0,Math.min(now-1,list.length-5))
      const visible=list.slice(start,start+5)
      const chain=el('stop-chain')
      chain.style.setProperty('--count',String(visible.length))
      chain.innerHTML=visible.map((stop,j)=>{
        const i=j+start
        const status=i<now?'past':i===now?'current':i===now+1?'upcoming':''
        return `<span class="station ${status}"><i></i><span>${shortName(stop.name)}</span></span>`
      }).join('')
    }
    const distance=t.last?'终点站' : s.phase==='arrived' ? `${t.passengerSide}侧开门` : formatDistance(t.remaining)
    label('dist',distance)
    const ratio = 1-t.remaining/Math.max(1,t.next.distance-t.current.distance)
    el('stop-chain').style.setProperty('--progress',`${Math.max(0,Math.min(1,ratio))*100}%`)
  }

  update(fleet:Fleet) {
    const t=fleet.active
    const {state:s}=t
    const opts=fleet.options
    const key=`${s.trip.from}-${s.trip.to}-${opts.season}`
    if (this.lastTrain!==t || this.lastTrip!==key) {
      this.route(t,opts.season)
      this.lastTrain=t
      this.lastTrip=key
    }
    this.stops(t)
    this.map.update(t,opts.mapFolded)
    const departure=s.current===0 && !s.held && !s.opening && !s.door && (s.phase==='ready' || (s.phase==='driving' && t.phaseTime<9 && s.position<165))
    el('departure').hidden=!departure || !['cab','front','outside'].includes(opts.camera)
    const kmh=Math.round(t.speedKmh*10)/10
    if (this.lastSpeed!==kmh) {
      this.lastSpeed=kmh
      label('speed',Math.round(kmh))
      const needle=Math.min(120,kmh*120/this.dialMax)
      this.arc.setAttribute('stroke-dasharray',`${needle} 120`)
      this.pointer.setAttribute('transform',`rotate(${needle*2.15-39} 110 110)`)
    }
    const limit=t.limit
    if (this.lastLimit!==limit) {
      label('limit',limit)
      document.querySelector('.limit-arc')!.setAttribute('d',limit>=this.dialMax?'':arc(limit*120/this.dialMax,120,96))
      this.lastLimit=limit
    }
    label('drive-state',t.controlStatus)
    label('doors-state',s.opening ? `${t.passengerSide}侧开门` : s.door>0?'关门中':'车门已关')
    if(this.wasOpening!==s.opening) {
      this.wasOpening=s.opening
      const door=action('doors')
      const title=s.opening?'关门':'开门'
      door.querySelector('.key-label')!.textContent=title
      door.querySelector('.key-icon')!.innerHTML=icon(s.opening?'DoorsClose':'DoorsOpen',23)
      door.title=title+'（D）'
    }
    const root=el('game')
    root.dataset.view=opts.camera
    root.classList.toggle('open',t.doorLocked)
    root.classList.toggle('at-station',s.phase==='arrived')
    root.classList.toggle('service-ready',s.opening && s.boarded)
    root.classList.toggle('moving',s.speed>.01)
    root.classList.toggle('ready',s.phase==='ready' && !t.doorLocked && !s.auto && !s.held)
    const doorKey=action('doors')
    const doorTitle=!t.atPlatform ? '在站台停稳后才能开门' : s.opening?'关门（D）':'开门（D）'
    if(doorKey.title!==doorTitle) doorKey.title=doorTitle
    const locked=!t.atPlatform || s.doorDelay>0 || (s.door>0 && s.door<1)
    if(doorKey.getAttribute('data-interlocked')!==String(locked))doorKey.setAttribute('data-interlocked',String(locked))
    root.classList.toggle('urgent',s.emergency && s.speed>0)
    if(this.lastAuto!==s.auto) {
      action('auto').setAttribute('aria-pressed',String(s.auto))
      this.lastAuto=s.auto
    }
    const advice=drivingAdvice(t,opts)
    const tone=advice?.cue??'normal'
    const [sym,msg,cta]:[Icon,string,string?]=advice ?
      [tone==='danger'?'CircleAlert':tone==='brake'?'CircleStop':tone==='coast'?'ChevronsDown':'Gauge',advice.text,advice.button] :
      nextGuide(t,fleet)
    const guide=el('guide')
    const messageKey=tone+sym+msg+cta
    if(this.lastMessage!==messageKey) {
      this.lastMessage=messageKey
      guide.dataset.cue=tone
      root.dataset.suggest=advice?.action??''
      if(guide.dataset.symbol!==sym || guide.dataset.button!==(cta??'')) {
        guide.innerHTML=`${icon(sym,19)}<span></span>${cta?`<button data-action="coach">${cta}${icon('ArrowRight',17)}</button>`:''}`
        guide.dataset.symbol=sym
        guide.dataset.button=cta??''
      }
      guide.querySelector('span')!.innerHTML=msg.replace('「加速」','<strong>「加速」</strong>')
    }
    if(this.lastView!==opts.camera) {
      this.lastView=opts.camera
      for(const key of document.querySelectorAll<HTMLButtonElement>('[data-camera]')) {
        key.setAttribute('aria-pressed',String(key.dataset.camera===opts.camera))
      }
    }
    label('clock',fleet.time)
    label('rate',opts.rate+'×')
    const state=fleet.forecast.blend<.5?fleet.forecast.from:fleet.forecast.to
    const light=opts.season+opts.day+state+opts.weather
    if(light!==this.lastSun) {
      this.lastSun=light
      const symbols:Record<Weather,Icon>={clear:opts.day==='sun'?'Sun':opts.day==='dusk'?'Sunset':'Moon',
        clouds:opts.day==='night'?'Cloud':'CloudSun',overcast:'Cloud',mist:'CloudFog',snow:'Snowflake',rain:'CloudRain'}
      el('sun-icon').innerHTML=icon(symbols[state],19)
      label('season-name',seasonNames[opts.season])
      label('weather-name',weatherNames[state])
      el('sun-icon').parentElement!.setAttribute('aria-label',`${seasonNames[opts.season]}${weatherNames[state]}，打开天气设置`)
      el('sun-icon').parentElement!.title=seasonNames[opts.season]+' · '+(opts.weather==='random'?'天气随机变化 · 点击设置':'点击更改天气')
    }
    if(opts.sound!==this.lastSound) {
      this.lastSound=opts.sound
      const mute=action('mute')
      mute.innerHTML=icon(opts.sound?'Volume2':'VolumeX',22)
      mute.title=opts.sound?'静音（V）':'开启声音（V）'
      mute.setAttribute('aria-label',opts.sound?'静音':'开启声音')
    }
    if(this.lastWipers!==opts.wipers) {
      this.lastWipers=opts.wipers
      const mode={auto:'自动',on:'常开',off:'关闭'}[opts.wipers]
      root.dataset.wipers=opts.wipers
      label('wiper-mode',mode)
      const key=action('wipers')
      key.setAttribute('aria-label','雨刮器'+mode+'，点击切换')
      key.title=`雨刮器 · ${mode}（R）`
    }
    const notch=s.braking ? -Math.max(1,Math.min(4,Math.round(-t.acceleration*3))) : s.power
    const name=notch>0 ? `牵引 P${notch}` : notch<0 ? `制动 B${-notch}` : '惰行 N'
    label('notch',s.emergency && s.speed>0?'紧急制动':s.braking?'自动制动':name)
    const input=el<HTMLInputElement>('power')
    input.value=String(notch)
    if(this.lastPower!==notch){
      this.lastPower=notch
      this.handle.move(notch,opts.motion)
      input.setAttribute('aria-valuetext',name)
      el('lever').style.setProperty('--pos',`${(notch+4)*12.5}%`)
      for(const tick of document.querySelectorAll<HTMLElement>('.tick'))tick.classList.toggle('selected',Number(tick.dataset.level)===notch)
      root.dataset.notch=notch===0?'neutral':notch>0?'power':'brake'
    }
  }
}
