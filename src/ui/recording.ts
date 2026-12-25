import type { Fleet } from '../game/fleet'
import { rideFor,rideSample,type Ride } from '../game/recordings'
import { el } from './console'

/** 静音原始行车画面。音轨始终来自 TrainAudio，手动停车和暂停立即冻结画面。 */
export class RidePlayer {
  private video=el<HTMLVideoElement>('live-ride')
  private status=el('film-source')
  private lastSource?:Ride
  private lastControl=-Infinity
  private segment=-1
  private paused=false
  private requested=false

  constructor(private fallback:()=>void){
    this.video.muted=true
    this.video.disablePictureInPicture=true
    this.video.addEventListener('error',()=>{
      if(this.lastSource)this.fallback()
    })
    const showFrame=()=>{
      // 第一次定位完成后再显示画面，避免区间发车时闪过原片片头。
      if(this.lastSource && this.segment>=0 && !this.video.seeking && this.video.readyState>=2){
        this.video.classList.add('visible')
      }
    }
    this.video.addEventListener('loadeddata',showFrame)
    this.video.addEventListener('seeked',showFrame)
    this.video.addEventListener('canplay',showFrame)
  }

  get ready() {
    return this.video.classList.contains('visible')
  }

  private prepare(ride:Ride) {
    this.video.classList.remove('visible')
    this.lastSource=ride
    this.lastControl=-Infinity
    this.segment=-1
    const seasons:Record<string,string>={'dl12-hekou':'冬季原片','dl12-hekou-summer':'七月原片','dl12-hekou-spring':'四月原片','dl3-jinshitan':'十二月原片'}
    const source=seasons[ride.id]??(ride.approximate?'原片天气 · 站点估时':'原片天气')
    this.status.textContent=`实拍${ride.view} · ${source} · 作者 ${ride.author}`
    this.video.src=`/rides/${ride.id}.mp4`
    this.video.load()
  }

  sync(paused:boolean) {
    this.paused=paused
    if(paused)this.video.pause()
  }

  display(fleet:Fleet,now:number) {
    const {active,options}=fleet
    const ride=rideFor(active,options.season)
    if(!ride || options.camera!=='film') {
      if (this.lastSource) this.dispose()
      return false
    }
    const video=this.video
    const s=active.state
    if(ride!==this.lastSource)this.prepare(ride)
    if(video.readyState<1)return true
    // 暂停或打开菜单时保留用户最后看见的画面。此时服务端可能还有一帧状态在途。
    if(this.paused && this.segment>=0){
      if(!video.paused)video.pause()
      return true
    }
    const {seconds,slope,index}=rideSample(active,ride)
    const stopping=this.paused || s.held || s.speed<.05 || s.phase!=='driving'
    const rate=stopping?0:slope*s.speed*options.rate
    const drift=seconds-video.currentTime
    const seek=this.segment!==index || Math.abs(drift)>Math.max(.32,rate*.21)
    if (seek || (stopping && Math.abs(drift)>.048) || (rate<.07 && Math.abs(drift)>.08)) {
      if(!video.seeking || this.segment!==index)video.currentTime=Math.min(seconds,video.duration-.045)
      this.segment=index
    }
    if(stopping || rate<.07) {
      if(!video.paused) video.pause()
      return true
    }
    if(now-this.lastControl>126 || video.paused) {
      this.lastControl=now
      video.playbackRate=Math.max(.07,Math.min(12,rate+(seek?0:drift*.8)))
    }
    if(video.paused && !this.requested) {
      this.requested=true
      void video.play().catch(error=>{
        if(error.name!=='AbortError' && this.lastSource===ride)this.fallback()
      }).finally(()=>{this.requested=false})
    }
    return true
  }

  dispose() {
    this.lastSource=undefined
    this.video.pause()
    this.video.classList.remove('visible')
    this.video.removeAttribute('src')
    this.video.load()
  }
}
