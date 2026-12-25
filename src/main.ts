import './ui/styles.css'
import './ui/desk.css'
import './ui/speed-panel.css'
import './ui/service-screen.css'
import './ui/pushbuttons.css'
import './ui/master-controller.css'
import './ui/trip-map.css'
import './ui/compact.css'
import './ui/neighborhood.css'
import './ui/recording.css'
import './ui/driving.css'
import './ui/dialogs.css'
import { fitCameraFan } from './ui/view-keys'
import { GameClient } from './game/client'
import { practiceFleet, practiceMode, practiceTitles, railOverlook } from './game/practice'
import { rideFor } from './game/recordings'
import { drivingAdvice } from './game/advice'
import { RidePlayer } from './ui/recording'
import { Fleet, SAVE_KEY, cameraOrder, rates, type CameraMode } from './game/fleet'
import { MetroWorld } from './world/world'
import { Dashboard, cockpit, el, action } from './ui/console'
import { Panels } from './ui/panels'
import { icon } from './ui/icons'
import { catalog } from './audio/catalog'
import { TrainAudio, preArrival, recordingId } from './audio/sound'

function readSave() {
  try { return localStorage.getItem(SAVE_KEY) } catch { return null }
}
const saved = readSave()
const original=Fleet.restore(saved)
const fleet=practiceMode?practiceFleet(practiceMode,original.options):original
if(!saved && matchMedia('(prefers-reduced-motion: reduce)').matches) {
  fleet.options.motion=false
  fleet.options.wipers='off'
}
const options=fleet.options
const root=el('game')
if(practiceMode){
  root.dataset.practice=practiceMode
  document.title=practiceTitles[practiceMode]+' · 地铁出发！ MetroGo!'
}
root.innerHTML=cockpit()
const dashboard=new Dashboard()
const sound=new TrainAudio(options,(message,real,seconds)=>dashboard.broadcast(message,real,seconds))
const canvas=el<HTMLCanvasElement>('world')
const world=new MetroWorld(canvas,railOverlook)
if(practiceMode && options.camera==='street'){
  world.previewArea(fleet.active,fleet.active.line,fleet.active.current.index,true)
}
const movie=new RidePlayer(()=>{
  useCamera('front')
  dashboard.toast('实拍画面暂未载入，已切回前方视角')
})
const panels=new Panels(fleet,text=>dashboard.toast(text),changed,(line,index)=>{
  world.previewArea(fleet.active,line,index)
  useCamera('street')
})
const modes=cameraOrder
let dirty=true
let preparingScene=true
let lastFrame=performance.now()
let lastSaved=lastFrame
let stopped=false
let saveWarning=false
let lastActive=fleet.active
let soundEnabled=options.sound

function save() {
  if(practiceMode)return
  try { localStorage.setItem(SAVE_KEY,fleet.serialize()) }
  catch {
    if(!saveWarning) dashboard.toast('浏览器暂时无法保存进度，本次仍可正常驾驶')
    saveWarning=true
  }
}

function syncPlayback() {
  const paused=panels.paused || document.hidden
  movie.sync(paused)
  client.preferences(preparingScene || paused)
  sound.sync(preparingScene || paused || fleet.active.state.held)
}

function changed() {
  dirty=true
  if (lastActive!==fleet.active) {
    lastActive=fleet.active
    sound.stopVoice()
    // 接管行驶中的电车时先停住模拟时钟，避免街区尚未出现就错过制动点。
    if(lastActive.line.kind==='tram'){
      preparingScene=true
      delete root.dataset.rendered
    }
  }
  if(soundEnabled!==options.sound) {
    soundEnabled=options.sound
    if(soundEnabled)sound.unlock()
  }
  syncPlayback()
  dashboard.update(fleet)
  save()
}

function useCamera(mode:CameraMode) {
  if(mode==='film' && !rideFor(fleet.active,options.season))return
  options.camera=mode
  world.recenter()
  changed()
}

const client=new GameClient(fleet,(event,train)=>{
  if(train!==fleet.active) return
  const s=train.state
  switch(event) {
    case 'depart':if(options.announcements) void sound.depart(train);break
    case 'platform':
      if (options.announcements && preArrival(train,options)) void sound.announce(train,'arrival',true)
      break
    case 'arrive':
      if(options.announcements && (!s.platformCalled || !catalog[recordingId(train,options)]?.arrival[train.current.index]?.[2])) {
        void sound.announce(train,'arrival')
      }
      break
    case 'open':void sound.door(train,'open');break
    case 'close':void sound.door(train,'close');break
    case 'shut':sound.lock();break
    case 'board':{
      const {enter,leave}=train.lastExchange
      const points=s.corrected?60:Math.max(70,100-Math.round(Math.abs(s.error)*18))
      dashboard.toast(`停站 +${points} 分 · 下车 ${leave} 人${enter ? `，上车 ${enter} 人`:''}`)
      break
    }
    case 'finish':dashboard.toast(`完成行程！已送达 ${s.totalRiders} 人`);break
    case 'reverse':dashboard.toast(`折返出发 · ${train.directionLabel}`);break
  }
  dirty=true
},message=>dashboard.toast(message))

function power(notch:number) {
  const warning=fleet.command({type:'power',notch})
  if(warning) dashboard.toast(warning)
}

async function fullscreen() {
  try {
    if(document.fullscreenElement) await document.exitFullscreen()
    else if(root.requestFullscreen) await root.requestFullscreen()
    else dashboard.toast('此浏览器未提供全屏模式')
  } catch {dashboard.toast('此浏览器未开启全屏权限')}
}
document.addEventListener('fullscreenchange',()=>{
  const btn=action('fullscreen')
  btn.innerHTML=icon(document.fullscreenElement?'Minimize':'Maximize',17)
  btn.title=document.fullscreenElement?'退出全屏（F）':'全屏（F）'
  dirty=true
})
function handle(id:string) {
  const train=fleet.active
  const s=train.state
  switch(id) {
    case 'street-prev':
    case 'street-next':
    case 'street-mode':
    case 'street-along':
    case 'street-follow':
      world.neighborhood.change(id)
      break
    case 'pause':panels.show('pause');break
    case 'help':panels.show('help');break
    case 'settings':panels.show('settings');break
    case 'map-route':
    case 'routes':panels.show('routes');break
    case 'fleet':panels.show('fleet');break
    case 'cycle':{
      const views=rideFor(train,options.season)?modes:modes.slice(0,-1)
      useCamera(views[(views.indexOf(options.camera)+1)%views.length])
      break
    }
    case 'fullscreen':void fullscreen();break
    case 'fold-map':options.mapFolded=!options.mapFolded;break
    case 'wipe-now':options.wipers='on';break
    case 'wipers':
      options.wipers=options.wipers==='auto'?'on':options.wipers==='on'?'off':'auto'
      break
    case 'rate':
      options.rate=rates[(rates.indexOf(options.rate)+1)%rates.length]
      dashboard.toast(`行车速度 ${options.rate}×`)
      break
    case 'mute':
      options.sound=!options.sound
      if(options.sound && !options.volume) options.volume=.5
      if (!options.sound) sound.stopVoice()
      break
    case 'accelerate': power(s.power>0?Math.min(4,s.power+1):3);break
    case 'brake': power(s.power<0?Math.max(-4,s.power-1):-3);break
    case 'coast':power(0);break
    case 'emergency':fleet.command({type:'emergency'});break
    case 'doors':{
      const msg=fleet.command({type:'doors'})
      if(msg) dashboard.toast(msg)
      break
    }
    case 'auto':
      fleet.command({type:'auto',id:s.id,value:!s.auto})
      dashboard.toast(s.auto?'自动驾驶已接管列车':'已切换为手动驾驶')
      break
    case 'horn':sound.horn();break
    case 'announce':
      void sound.announce(train,s.phase==='arrived'||train.last||s.opening?'arrival':'next')
      break
    case 'coach':
      if (s.held) fleet.command({type:'hold',id:s.id,value:false})
      else if(train.canAlign) fleet.command({type:'align'})
      else if(s.phase==='complete') fleet.command({type:'reverse'})
      else {
        const advice=drivingAdvice(train,options)
        if(advice?.action==='emergency')fleet.command({type:'emergency'})
        else if(advice?.notch!==undefined)power(advice.notch)
      }
      break
  }
  changed()
}

const shortcuts:Record<string,string>={
  KeyW:'accelerate',ArrowUp:'accelerate',KeyS:'brake',ArrowDown:'brake',KeyX:'coast',
  Space:'emergency',KeyD:'doors',KeyB:'announce',KeyH:'horn',KeyA:'auto',
  KeyC:'cycle',KeyT:'rate',KeyM:'routes',KeyG:'fleet',KeyV:'mute',KeyF:'fullscreen',
  KeyP:'pause',KeyR:'wipers',KeyL:'fold-map',Slash:'help',
}
document.addEventListener('pointerdown',()=>{
  if(!panels.paused) sound.unlock()
},{capture:true})

root.addEventListener('click',e=>{
  const button=(e.target as HTMLElement).closest<HTMLButtonElement>('button')
  if(!button || button.closest('dialog') || panels.page) return
  if(button.dataset.action) handle(button.dataset.action)
  if(button.dataset.camera) useCamera(button.dataset.camera as CameraMode)
})
el('power').addEventListener('input',e=>{
  power(Number((e.currentTarget as HTMLInputElement).value))
  changed()
})
document.addEventListener('keydown',e=>{
  if(e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
  if (panels.page) {
    if(e.code==='KeyP' || (panels.page==='routes' && e.code==='KeyM') ||
       (panels.page==='fleet' && e.code==='KeyG')){
      if(!e.repeat) panels.close()
      e.preventDefault()
    }
    return
  }
  if(e.code==='Escape'){
    if(e.repeat) return
    panels.show('pause')
    e.preventDefault()
    return
  }
  if (e.target instanceof HTMLInputElement && ['ArrowRight','ArrowLeft'].includes(e.code)) return
  if(e.code==='Space' && e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible') && fleet.active.state.speed===0) return
  sound.unlock()
  const id=shortcuts[e.code]
  const cameraKey=/^(?:Digit|Numpad)([1-7])$/.exec(e.code)?.[1] ??
    (/^[1-7]$/.test(e.key)?e.key:undefined)
  if(cameraKey) {
    e.preventDefault()
    if(!e.repeat)useCamera(cameraOrder[Number(cameraKey)-1])
    return
  }
  if (!id) return
  e.preventDefault()
  if(e.repeat) return
  const button=action(id)
  if(button){
    button.classList.add('pressed')
    window.setTimeout(()=>button.classList.remove('pressed'),156)
  }
  handle(id)
})

document.addEventListener('visibilitychange',()=>{
  lastFrame=performance.now()
  syncPlayback()
  if(document.hidden) save()
})
window.addEventListener('pagehide',save)
new ResizeObserver(fitCameraFan).observe(el('camera-fan'))
window.addEventListener('resize',()=>{ dirty=true })

function frame(now:number) {
  if (stopped) return
  const interval=(now-lastFrame)/1000
  lastFrame=now
  const dt=client.interpolate(performance.now())
  const live=!document.hidden && !panels.paused
  if(live){
    world.sampleFrame(interval)
    if(now-lastSaved>3000) {
      save()
      lastSaved=now
    }
    panels.update(now)
  }
  if(live || dirty) {
    if(options.camera==='film' && !rideFor(fleet.active,options.season)) options.camera='front'
    dashboard.update(fleet)
    const film=movie.display(fleet,now)
    if(film)world.hideWindshield()
    const rendered=film ? movie.ready : world.render(fleet.active,options,fleet.elapsed,fleet.active.state.held?0:dt,fleet.forecast)
    sound.update(fleet.active,world.passingDistance)
    dirty=!rendered
    if(!film && !rendered && !preparingScene){
      preparingScene=true
      delete root.dataset.rendered
      syncPlayback()
    }else if(preparingScene && rendered) {
      preparingScene=false
      root.dataset.rendered='true'
      syncPlayback()
    }
  }
  requestAnimationFrame(frame)
}

dashboard.update(fleet)
requestAnimationFrame(frame)
if(!document.hidden)sound.prepare()

if(import.meta.env.DEV && new URLSearchParams(location.search).has('inspect')){
  Object.assign(window,{fleet,world,dashboard})
}
if(import.meta.hot) {
  import.meta.hot.dispose(()=>{
    save()
    stopped=true
    client.dispose()
    movie.dispose()
    world.dispose()
    sound.dispose()
  })
}
