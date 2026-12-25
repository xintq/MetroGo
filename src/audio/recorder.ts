import './recorder.css'
import { cities, lines } from '../game/network'
import { asBuffer, savedSound, changeSound, type CustomSound, type DoorAction } from './personal'
import { doorCue } from './doors'
import { dataset } from '../data/service'

interface Original {id:string;uploader:string;title:string;start:number;end:number}
const credits=await dataset<Record<string,Record<DoorAction,Original>>>('door-sources').catch(()=>undefined)

function control<T extends HTMLElement=HTMLButtonElement>(id:string) {
  return document.getElementById(id) as T
}
const line=control<HTMLSelectElement>('line')
const offset=control<HTMLInputElement>('offset')
const wave=control<HTMLCanvasElement>('wave')
const download=control<HTMLAnchorElement>('download')
const file=control<HTMLInputElement>('file')
const meter=control<HTMLMeterElement>('meter')
const start=control('start'), stop=control('stop')
let action:DoorAction='close'
let audio:AudioContext|undefined
let preview:AudioBufferSourceNode|undefined
let builtIn:AudioBuffer|undefined
let selected:CustomSound|undefined
let live:MediaStream|undefined
let pendingUrl=''
let request=0
let playback=0

function currentCue(){return doorCue(line.value,action)}
function info(id:string,message:string,warn=false) {
  const box=control<HTMLElement>(id)
  box.textContent=message
  box.classList.toggle('warn',warn)
}
function context() {
  audio??=new AudioContext({sampleRate:24000})
  if(audio.state==='suspended')void audio.resume()
  return audio
}
function halt() {
  ++playback
  preview?.stop()
  preview=undefined
  control('play').textContent='试听选段'
  control('hear').textContent='试听当前声音'
}
function play(buffer:AudioBuffer,button:string,begin=0,seconds=buffer.duration) {
  halt()
  const ctx=context()
  const src=ctx.createBufferSource()
  src.buffer=buffer
  src.connect(ctx.destination)
  preview=src
  src.onended=()=>{
    if(preview===src)halt()
  }
  src.start(0,begin,seconds)
  control(button).textContent='停止试听'
}
function showSource() {
  const original=credits?.[line.value]?.[action]
  control('source-credit').hidden=!original
  if(!original)return
  const [video,part]=original.id.split('_p')
  const url=new URL(`https://www.bilibili.com/video/${video}/`)
  if(part)url.searchParams.set('p',part)
  url.searchParams.set('t',String(Math.floor(original.start)))
  const link=control<HTMLAnchorElement>('source-link')
  link.href=url.href
  link.textContent='内置原片 · '+original.uploader+' ↗'
  link.title=original.title
  info('source-time',(part?'第 '+part+' 集 · ':'')+original.start.toFixed(2)+'–'+original.end.toFixed(2)+' 秒')
}

async function refresh() {
  const id=++request
  halt()
  showSource()
  const name=action==='open'?'开门':'关门'
  control('open').setAttribute('aria-pressed',String(action==='open'))
  control('close').setAttribute('aria-pressed',String(action==='close'))
  control('apply').textContent='应用到'+line.selectedOptions[0].text+' · '+name
  info('result','')
  if(selected)draw()
  try {
    const custom=await savedSound(line.value,action)
    if(id!==request)return
    info('current',(custom?'本机自选':'内置实录')+' · '+name+' '+currentCue().seconds.toFixed(2)+' 秒')
    control('reset').hidden=!custom
  } catch {
    info('current','存储不可用，游戏将播放内置实录。',true)
  }
}
function draw() {
  if(!selected)return
  const {samples,sampleRate}=selected
  const length=samples.length/sampleRate
  const duration=currentCue().seconds
  offset.max=String(Math.max(0,length-duration))
  const begin=Number(offset.value)
  info('cursor',begin.toFixed(2)+' – '+Math.min(begin+duration,length).toFixed(2)+' 秒')
  const w=wave.width, h=wave.height
  const g=wave.getContext('2d')!
  g.fillStyle='#e7f2fc'
  g.fillRect(0,0,w,h)
  const left=begin/length*w
  const right=Math.min(w,(begin+duration)/length*w)
  g.fillStyle='#0868bc'
  g.fillRect(left,0,right-left,h)
  for(let i=0;i<w;i++){
    let peak=0
    const end=Math.floor((i+1)*samples.length/w)
    for(let j=Math.floor(i*samples.length/w);j<end;j+=3)peak=Math.max(peak,Math.abs(samples[j]))
    const height=2+Math.min(1,Math.sqrt(peak)*1.3)*(h-6)
    g.fillStyle=i>=left&&i<right?'#ffffff':'#508fc5'
    g.fillRect(i,(h-height)*.5,1,height)
  }
  const short=length+.01<duration
  control('play').disabled=short
  control('apply').disabled=short
  info('result',short?'这段录音太短。请再录一次，至少录满 '+duration.toFixed(2)+' 秒。':'',short)
}

// 保留实录采样，去掉截点的爆音，并让特别轻的录音听得清。
function segment():CustomSound|undefined {
  if(!selected)return
  const rate=selected.sampleRate
  const start=Math.round(Number(offset.value)*rate)
  const samples=selected.samples.slice(start,start+Math.round(currentCue().seconds*rate))
  let maximum=0,sum=0
  for(const sample of samples){
    maximum=Math.max(maximum,Math.abs(sample))
    sum+=sample*sample
  }
  const rms=Math.sqrt(sum/samples.length)
  if(!(rms>.00015 && maximum>.001)){
    info('result','选段没有可用声音。请换一段有波形的录音。',true)
    return
  }
  const gain=Math.min(12,.91/maximum,.1/rms)
  const fade=.024*rate
  for(let i=0;i<samples.length;i++){
    samples[i]*=gain*Math.min(1,i/fade,(samples.length-i-1)/fade)
  }
  return {sampleRate:rate,samples}
}
async function readRecording(blob:Blob,recorded:boolean) {
  halt()
  info('message','正在检查音量…')
  const ctx=context()
  try {
    if(blob.size>96*1024*1024)throw new Error('文件超过 96 MB，请先截取一小段。')
    const decoded=await ctx.decodeAudioData(await blob.arrayBuffer())
    if(decoded.duration>600)throw new Error('录音超过十分钟，请先截短。')
    let samples=decoded.getChannelData(0)
    // 某些视频只在一个声道有声音，选用能量较强的声道。
    let loudest=0
    for(let channel=0;channel<decoded.numberOfChannels;channel++){
      const data=decoded.getChannelData(channel)
      let energy=0
      for(let i=0;i<data.length;i++)energy+=data[i]*data[i]
      if(energy>loudest){loudest=energy;samples=data}
    }
    if(loudest/samples.length<1e-8)throw new Error('整段录音没有声音。检查视频是否静音，并开启「同时分享标签页音频」后重试。')
    selected={samples,sampleRate:decoded.sampleRate}
    if(pendingUrl)URL.revokeObjectURL(pendingUrl)
    pendingUrl=recorded?URL.createObjectURL(blob):''
    download.hidden=!recorded
    if(pendingUrl)download.href=pendingUrl
    control('editor').hidden=false
    offset.value='0'
    draw()
    info('message','检测到声音 · 共 '+decoded.duration.toFixed(2)+' 秒，请在下方试听剪选。')
    control('editor').scrollIntoView({block:'nearest'})
  }catch(e) {
    info('message',e instanceof Error && e.name==='Error'?e.message:'没有可解码的声音，请检查文件或重新录制。',true)
  }
}
function release() {
  live?.getTracks().forEach(track=>track.stop())
  live=undefined
  stop.disabled=true
  start.disabled=false
  control('choose').disabled=false
  control('monitor').hidden=true
}
async function capture() {
  halt()
  if(!navigator.mediaDevices?.getDisplayMedia || !window.MediaRecorder){
    info('message','请在电脑版 Chrome 中录制，也可导入本机已有的音频或视频。',true)
    return
  }
  start.disabled=true
  control('choose').disabled=true
  try {
    const ctx=context()
    const constraints={
      video:{displaySurface:'browser',frameRate:1},
      audio:{suppressLocalAudioPlayback:false},
      preferCurrentTab:false,monitorTypeSurfaces:'exclude',selfBrowserSurface:'exclude',
      surfaceSwitching:'exclude',systemAudio:'exclude',
    } as DisplayMediaStreamOptions
    live=await navigator.mediaDevices.getDisplayMedia(constraints)
    const tab=live.getVideoTracks()[0]
    const track=live.getAudioTracks()[0]
    if(tab?.getSettings().displaySurface!=='browser')throw new Error('请选择单独的 Chrome 视频标签页。')
    if(!track)throw new Error('没有收到声音轨。请在共享窗口勾选「同时分享标签页音频」。')
    const sound=new MediaStream([track])
    const level=ctx.createAnalyser()
    level.fftSize=2048
    const data=new Float32Array(level.fftSize)
    const input=ctx.createMediaStreamSource(sound)
    input.connect(level)
    const recorder=new MediaRecorder(sound,{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:160000})
    const parts:Blob[]=[]
    recorder.ondataavailable=ev=>{if(ev.data.size)parts.push(ev.data)}
    recorder.start(500)
    const time=performance.now()
    const finish=()=>{if(recorder.state!=='inactive')recorder.stop()}
    stop.disabled=false
    stop.onclick=finish
    tab.onended=finish
    track.onended=finish
    control('monitor').hidden=false
    info('message','录制中 · 只采集所选标签页的声音，最长 90 秒。')
    let lastLoud=-Infinity
    const timer=setInterval(()=>{
      const now=performance.now()
      const seconds=(now-time)/1000
      level.getFloatTimeDomainData(data)
      let peak=0
      for(const value of data)peak=Math.max(peak,Math.abs(value))
      meter.value=Math.max(0,Math.min(1,1+Math.log10(peak+1e-7)/3))
      if(peak>.0009)lastLoud=now
      const silent=seconds>1.3 && now-lastLoud>1300
      info('level',silent?'未检测到声音，请播放视频并取消静音。':now-lastLoud<1300?'有声音，正在录制':'正在检测声音…',silent)
      info('time',Math.floor(seconds)+' / 90 秒')
      if(seconds>=90 || tab.readyState==='ended' || track.readyState==='ended')finish()
    },110)
    recorder.onstop=async()=>{
      clearInterval(timer)
      input.disconnect()
      release()
      await readRecording(new Blob(parts,{type:recorder.mimeType}),true)
    }
  } catch(e) {
    release()
    const message=e instanceof Error?e.message:'无法录音'
    info('message',e instanceof DOMException && e.name==='NotAllowedError'?'已取消共享，没有录音。可重新选择标签页或导入本机文件。':message,true)
  }
}

for(const route of lines)line.add(new Option(cities[route.city]+' '+route.name,route.id))
const target=new URLSearchParams(location.search).get('line')??'dl5'
if(lines.some(route=>route.id===target))line.value=target
line.onchange=refresh
for(const mode of ['open','close'] as const)control(mode).onclick=()=>{action=mode;void refresh()}
start.onclick=capture
control('choose').onclick=()=>{context();file.click()}
file.onchange=()=>{
  const item=file.files?.[0]
  if(item)void readRecording(item,false)
  file.value=''
}
offset.oninput=()=>{halt();draw()}
wave.onpointerdown=e=>{
  if(!selected)return
  const box=wave.getBoundingClientRect()
  offset.value=String((e.clientX-box.left)/box.width*selected.samples.length/selected.sampleRate)
  halt()
  draw()
  offset.focus({preventScroll:true})
}
control('play').onclick=()=>{
  if(preview && control('play').textContent==='停止试听'){halt();return}
  const clip=segment()
  if(clip)play(asBuffer(context(),clip),'play')
}
control('hear').onclick=async()=>{
  if(preview && control('hear').textContent==='停止试听'){halt();return}
  halt()
  const token=playback
  const ctx=context()
  try {
    const custom=await savedSound(line.value,action).catch(()=>undefined)
    if(token!==playback)return
    if(custom){play(asBuffer(ctx,custom),'hear');return}
    const {offset,seconds}=currentCue()
    builtIn??=await ctx.decodeAudioData(await (await fetch('/audio/doors.mp3')).arrayBuffer())
    if(token===playback)play(builtIn,'hear',offset,seconds)
  } catch {info('current','原声载入失败，请检查本机服务。',true)}
}
control('apply').onclick=async()=>{
  const clip=segment()
  if(!clip)return
  try {
    await changeSound(line.value,action,clip)
    await refresh()
    info('result','已保存。下次操作这条线的车门时播放。')
  }catch{info('result','无法保存，请检查浏览器存储空间。',true)}
}
control('reset').onclick=async()=>{
  try {
    await changeSound(line.value,action)
    await refresh()
    info('current','已恢复内置实录')
  }catch {info('current','恢复失败，请检查本机浏览器存储。',true)}
}
window.addEventListener('pagehide',()=>{release();halt()})
void refresh()
