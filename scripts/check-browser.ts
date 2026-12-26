#!/usr/bin/env bun
/** 用独立 Chrome 配置验收正式 B/S 入口，不读写用户日常浏览器的行车存档。 */
import { strict as assert } from 'node:assert'
import { chromium, type Page } from 'playwright-core'
import { Fleet, MAX_TRAINS, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip, lines, shortName } from '../src/game/network.ts'
import welcomes from '../src/audio/welcome-cues.json'
import originals from '../src/audio/traction-cues.json'
import effects from '../src/audio/train-cues.json'
import { weatherNames, type Weather } from '../src/game/weather.ts'
import { doorCue } from '../src/audio/doors.ts'
import { rides, seasonalRides } from '../src/game/recordings.ts'
import { catalog } from '../src/audio/catalog.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'

interface AudioEvent { length:number; offset:number; duration:number; rate:number; peak:number; rms:number; ended:boolean }
declare global { interface Window { audioEvents:AudioEvent[] } }
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
const failures:string[]=[]
let latest:UpdatePacket|undefined

async function load(initial?:Fleet,entry='') {
  const page=await client.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1})
  page.setDefaultTimeout(7500)
  page.on('pageerror',err=>failures.push(err.message))
  page.on('console',message=>{
    if(message.type()==='error' || message.text().includes('未能载入') || message.text().includes('加载失败'))failures.push(message.text())
  })
  page.on('response',response=>{
    if(response.status()>=400)failures.push(response.status()+' '+response.url())
  })
  page.on('request',req=>{
    if(/^https?:/.test(req.url()) && new URL(req.url()).origin!==new URL(site).origin)failures.push('外部请求 '+req.url())
  })
  latest=undefined
  page.on('websocket',ws=>{
    if(ws.url().endsWith('/simulation'))ws.on('framereceived',frame=>{
      latest=JSON.parse(String(frame.payload)) as UpdatePacket
    })
  })
  await page.addInitScript(([key,save])=>{
    if(save && !sessionStorage.getItem('prepared')){
      localStorage.setItem(key,save)
      sessionStorage.setItem('prepared','true')
    }
    window.audioEvents=[]
    const start=AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start=function(this:AudioBufferSourceNode,...args:Parameters<typeof start>) {
      const buffer=this.buffer
      if(buffer && args[2]){
        const data=buffer.getChannelData(0)
        const offset=args[1]??0
        const first=Math.floor(offset*buffer.sampleRate)
        const end=Math.min(data.length,Math.floor(first+args[2]*buffer.sampleRate))
        let peak=0,power=0
        for(let i=first;i<end;i++) {
          peak=Math.max(peak,Math.abs(data[i]))
          power+=data[i]*data[i]
        }
        const event={length:buffer.duration,rate:this.playbackRate.value,offset,duration:args[2],
                     peak,rms:Math.sqrt(power/Math.max(1,end-first)),ended:false}
        this.addEventListener('ended',()=>{event.ended=true},{once:true})
        window.audioEvents.push(event)
      }
      start.apply(this,args)
    }
  },[SAVE_KEY,initial?.serialize()??''])
  await page.goto(site+entry,{waitUntil:'networkidle',timeout:45000})
  if(!entry)await page.locator('#game[data-view][data-rendered]').waitFor({timeout:30000})
  return page
}

const read=(page:Page,id:string)=>page.locator('#'+id).innerText()
const act=(page:Page,id:string)=>page.locator(`[data-action="${id}"]`).first().click()
const camera=(page:Page,id:string)=>page.locator(`[data-camera="${id}"]`).click()
const option=(page:Page,field:string,value:string)=>page.locator(`[data-option="${field}"][data-value="${value}"]`).click()
const close=(page:Page)=>page.locator('#panel [data-close]').click()
const wait=(page:Page,t:number)=>page.waitForTimeout(t)
const current=()=>latest?.trains.find(item=>item.id===latest?.activeId)
const snapshot=async(page:Page)=>Fleet.restore(await page.evaluate(key=>localStorage.getItem(key),SAVE_KEY))
const noFailures=()=>assert.deepEqual(failures,[])
const dispose=async(page:Page)=>{await page.context().close();noFailures()}

async function recorder() {
  if (!await Bun.file(new URL('../recorder.html', import.meta.url)).exists()) {
    console.log('未安装本地车门录音室，跳过录音室检查')
    return
  }
  const sources=await Bun.file(new URL('../public/api/door-sources.json',import.meta.url)).json()
  const page=await load(undefined,'recorder.html?line=dl5')
  assert.match(await read(page,'current'),/内置实录/)
  for(const entry of lines){
    await page.selectOption('#line',entry.id)
    for(const mode of ['open','close'] as const){
      await page.click('#'+mode)
      const source=sources[entry.id][mode]
      const [video,part]=source.id.split('_p')
      const url=new URL(await page.locator('#source-link').getAttribute('href')??'')
      assert.equal(url.origin,'https://www.bilibili.com')
      assert.equal(url.pathname,`/video/${video}/`)
      assert.equal(url.searchParams.get('p'),part??null)
      assert.equal(url.searchParams.get('t'),String(Math.floor(source.start)))
      assert((await read(page,'source-time')).includes(source.start.toFixed(2)+'–'+source.end.toFixed(2)))
      await page.click('#hear')
      await page.waitForFunction(()=>window.audioEvents.length>0)
      const audio=await page.evaluate(()=>window.audioEvents.pop()!)
      const cue=doorCue(entry.id,mode)
      assert.ok(Math.abs(audio.offset-cue.offset)<.02 && audio.rate===1 && audio.rms>.012 && audio.peak>.04,entry.id+mode)
    }
  }
  await page.selectOption('#line','dl5')
  await page.setInputFiles('#file','public/audio/doors.mp3')
  await page.locator('#apply').waitFor({state:'visible'})
  await page.locator('#offset').fill(String(doorCue('dl5','close').offset))
  await page.click('#play')
  await page.click('#apply')
  await page.waitForFunction(()=>document.querySelector('#result')?.textContent?.includes('已保存'))
  await page.reload({waitUntil:'networkidle'})
  assert.match(await read(page,'current'),/本机自选/)
  await page.click('#reset')
  await page.waitForFunction(()=>document.querySelector('#current')?.textContent?.includes('已恢复'))
  console.log('车门录音室 · 78 组实录有声，选段、保存、重载及恢复通过')
  await dispose(page)
}

async function sounds() {
  const fleet=new Fleet()
  fleet.assign(fullTrip('dl5'))
  const page=await load(fleet)
  const cues=[doorCue('dl5','open'),doorCue('dl5','close')]
  const count=()=>page.evaluate(expected=>window.audioEvents.filter(event=>expected.some(cue=>
    Math.abs(event.offset+event.duration-cue.offset-cue.seconds)<.001 && event.duration>cue.seconds*.65)).length,cues)
  await act(page,'doors')
  await page.waitForFunction(cue=>window.audioEvents.some(event=>
    Math.abs(event.offset+event.duration-cue.offset-cue.seconds)<.001 && event.duration>cue.seconds*.65),cues[0])
  assert.equal(await count(),1)
  await act(page,'accelerate')
  await act(page,'doors')
  await wait(page,280)
  assert.equal(await count(),1)
  assert.equal(current()?.speed,0)
  await page.waitForFunction(()=>document.body.innerText.includes('已上车'),null,{timeout:13000})
  await act(page,'doors')
  await wait(page,320)
  assert.equal(await count(),2)
  assert.equal(current()?.door,1)
  await page.waitForFunction(()=>document.querySelector('#doors-state')?.textContent?.includes('已关'),null,{timeout:9000})
  await page.keyboard.press('w')
  await wait(page,1200)
  await page.keyboard.press('d')
  await wait(page,200)
  assert.ok(Number(await read(page,'speed'))>0)
  assert.equal(await count(),2)
  await page.keyboard.press('Space')
  await wait(page,220)
  assert.ok(current()?.emergency)
  console.log('开关门联锁 · 首次原声、提示等待、行驶禁开及紧急制动通过')
  await dispose(page)
  fleet.assign(fullTrip('dl1'))
  const classic=await load(fleet)
  await act(classic,'settings')
  await classic.click('[data-switch="classic"]')
  await close(classic)
  await act(classic,'announce')
  await classic.waitForFunction(()=>window.audioEvents.length>0)
  const cue=catalog.dl1classic.long?.[1]
  assert(cue)
  const voice=await classic.evaluate(()=>window.audioEvents.at(-1)!)
  assert.equal(voice.duration,cue[1])
  assert(voice.rms>.012)
  console.log('大连 1 号线经典多语广播 · 真实音轨及切片时长通过')
  await dispose(classic)
}

async function switchAudio() {
  const fleet=new Fleet()
  fleet.assign(fullTrip('qd2'))
  const page=await load(fleet)
  await act(page,'accelerate')
  await page.waitForFunction(()=>Number(document.querySelector('#speed')?.textContent)>0)
  await act(page,'routes')
  await page.click('button[data-city="cq"]')
  await page.click('button[data-line="cq1"]')
  await page.click('[data-plan="apply"]')
  await page.getByRole('button',{name:'确认换线出发'}).click()
  await page.waitForSelector('#game[data-rendered]',{timeout:30000})
  assert.equal((await snapshot(page)).active.line.id,'cq1')

  // 卡住的音频时钟也能接受 start()。必须确认鸣笛和报站能自然播放到结尾。
  await page.evaluate(()=>{window.audioEvents=[]})
  for(const [button,cue] of [['horn',effects.horn],['announce',catalog.cq1.next[1]]] as const) {
    await act(page,button)
    await page.waitForFunction(([offset,duration])=>window.audioEvents.some(event=>
      event.offset===offset && event.duration===duration && event.rms>.01 && event.ended
    ),[cue[0],cue[1]])
  }
  await act(page,'accelerate')
  await page.waitForFunction(([offset,duration])=>window.audioEvents.some(event=>
    event.offset===offset && event.duration===duration && event.rms>.01
  ),originals.cq1.Power)
  await dispose(page)
  console.log('青岛 2 号线切到重庆 1 号线后，鸣笛、报站与牵引实录播放通过')
}

async function departures(){
  for(const entry of lines)for(const backwards of [false,true]){
    const trip=fullTrip(entry.id)
    if(backwards)[trip.from,trip.to]=[trip.to,trip.from]
    const fleet=new Fleet()
    fleet.assign(trip)
    const page=await load(fleet)
    const t=fleet.active
    const key=(entry.id+(backwards?'-':'+')) as keyof typeof welcomes
    const card=await read(page,'departure')
    assert.ok(card.includes(shortName(t.current.name)) && card.includes(shortName(t.end.name)),key)
    assert.ok(card.includes(entry.cars+' 节编组') && card.includes(entry.stations.length+' 站'),key)
    const [offset,length]=welcomes[key]
    const [powerStart,powerLength]=originals[entry.id as keyof typeof originals].Power
    const [nextStart,nextLength]=catalog[entry.id].next[t.next.index]
    const waitForSound=async(first:number,duration:number,timeout=9000)=>{
      const handle=await page.waitForFunction(([from,seconds])=>window.audioEvents.find(
        sound=>Math.abs(sound.offset-from)<.001 && Math.abs(sound.duration-seconds)<.001
      ),[first,duration],{timeout})
      const sound=await handle.jsonValue()
      assert.ok(sound && sound.rms>.01 && sound.peak>.04,key+' 录音电平异常')
      return sound
    }
    await act(page,'accelerate')
    const welcome=await waitForSound(offset,length)
    assert.equal(welcome.rate,1)
    assert.ok((await read(page,'radio')).includes(shortName(t.end.name)),key+' 始发字幕错误')
    await waitForSound(powerStart,powerLength)
    const next=await waitForSound(nextStart,nextLength,14500)
    assert.equal(next.rate,1)
    assert.ok((await read(page,'radio')).includes(shortName(t.next.name)),key+' 下一站错误')
    const loaded=await page.evaluate(()=>performance.getEntriesByType('resource')
      .map(e=>new URL(e.name).pathname).filter(name=>name.startsWith('/audio/traction/')))
    assert.deepEqual(loaded,['/audio/traction/'+entry.id+'.mp3'])
    assert.ok((current()?.speed??0)>0)
    await dispose(page)
    console.log('始发介绍、实车牵引与下一站通过',key,t.current.name,'→',t.next.name)
  }
}

async function weatherAndViews(){
  const fleet=new Fleet()
  fleet.assign(fullTrip('dl12'))
  Object.assign(fleet.active.state,{current:1,position:3200,phase:'driving',held:true})
  const page=await load(fleet)
  for(const climate of ['clear','clouds','overcast','rain','mist','snow'] as Weather[]){
    await page.locator('.weather-switch').click()
    if(climate==='snow')await option(page,'season','winter')
    else assert.equal(await page.locator('[data-value="snow"]').count(),0)
    await option(page,'weather',climate)
    await close(page)
    await wait(page,320)
    assert.equal(await read(page,'weather-name'),weatherNames[climate])
    assert.equal(latest?.forecast.from,climate)
  }
  await act(page,'settings')
  await option(page,'season','summer')
  assert.equal(await page.locator('[data-value="snow"]').count(),0)
  await close(page)
  assert.equal((await snapshot(page)).options.weather,'random')
  for(const time of ['night','dusk','sun']) {
    await act(page,'settings')
    await option(page,'day',time)
    await close(page)
    await wait(page,370)
  }
  for(const view of ['front','outside','carriage','platform','street','cab']) {
    await camera(page,view)
    await wait(page,370)
    assert.equal(await page.locator('#game').getAttribute('data-view'),view)
  }
  await page.reload({waitUntil:'networkidle'})
  assert.equal((await snapshot(page)).options.season,'summer')
  assert.equal((await snapshot(page)).active.state.position,3200)
  assert.notEqual(latest?.forecast.from,'snow')
  assert.notEqual(latest?.forecast.to,'snow')
  noFailures()
  console.log('季节、六种天气、昼夜、六个三维视角和重载存档通过')
  await dispose(page)
}

async function network(){
  const page=await load()
  for(const [city,line,name,mode] of [
    ['dl','dl12','塔河湾','street'],['dl','dl13','长店堡','photo'],['sy','sy3','李达','aerial'],['qd','qd11','钱谷山','photo'],
  ]) {
    await act(page,'routes')
    await page.click(`button[data-city="${city}"]`)
    await page.click(`[data-line="${line}"]`)
    const stop=page.locator('[data-find]').filter({hasText:name}).first()
    await stop.click()
    await page.click('[data-explore]')
    await page.waitForFunction(value=>document.getElementById('street-station')!.innerText.includes(value),name)
    await page.waitForSelector(`#neighborhood[data-mode="${mode}"]`)
    await page.waitForSelector('#street-status',{state:'hidden'})
    assert.match(await read(page,'street-station'),new RegExp(name))
    await act(page,'street-mode')
    await page.waitForSelector(`#neighborhood[data-mode="${name==='李达'?'photo':'aerial'}"]`)
    await page.waitForSelector('#street-status',{state:'hidden'})
    if(name==='李达')assert.match(await read(page,'street-info'),/站内实拍/)
    await act(page,'street-follow')
    await wait(page,270)
    await camera(page,'cab')
    assert.equal(await read(page,'train-id'),'DL0301')
  }
  await page.keyboard.press('m')
  await page.click('[data-line="dl12"]')
  await page.click('[data-plan="reverse"]')
  await page.selectOption('#from','6')
  await page.uncheck('[data-stop="4"]')
  await page.check('#create-train')
  await page.click('[data-plan="apply"]')
  await wait(page,450)
  const save=await snapshot(page)
  assert.deepEqual(save.active.state.trip,{lineId:'dl12',from:6,to:0,skip:[4]})
  assert.equal(save.trains.length,4)
  await page.keyboard.press('g')
  await page.click('[data-train="SY0201"] [data-fleet="hold"]')
  await page.click('[data-train="SY0201"] [data-fleet="drive"]')
  await wait(page,150)
  assert.equal(await read(page,'train-id'),'SY0201')
  await page.keyboard.press('g')
  await page.click('[data-train="DL1201"] [data-fleet="remove"]')
  await page.click('[data-train="DL1201"] [data-fleet="remove-yes"]')
  await close(page)
  assert.equal((await snapshot(page)).trains.length,3)
  console.log('逐站街景、照片、鸟瞰、换线预览、越站、调度及撤车通过')
  await dispose(page)

  const fleet=new Fleet()
  for(let i=fleet.trains.length;i<MAX_TRAINS;i++)fleet.assign(fullTrip(lines[i].id),true)
  for(const t of fleet.trains)t.setAuto(true)
  const dispatch=await load(fleet)
  await wait(dispatch,2100)
  assert.equal(latest?.trains.length,MAX_TRAINS)
  assert.ok(latest?.trains.every(t=>t.position>0))
  await act(dispatch,'fleet')
  assert.equal(await dispatch.locator('.fleet-row').count(),MAX_TRAINS)
  assert.ok(await dispatch.locator('[data-fleet="new"]').isDisabled())
  console.log('12 列车同场调度通过')
  await dispose(dispatch)
}

async function ride(){
  const cases=[...Object.entries(rides).map(([key,record])=>({key,record,season:key==='dl12-'?'winter' as const:'summer' as const})),
    ...(['spring','summer'] as const).map(season=>({key:'dl12-',record:seasonalRides[season]!,season}))]
  for(const {key,record,season} of cases){
    const fleet=new Fleet()
    const trip=fullTrip(key.slice(0,-1))
    if(key.endsWith('-'))[trip.from,trip.to]=[trip.to,trip.from]
    fleet.assign(trip)
    fleet.setWeather(season,'random')
    const page=await load(fleet)
    await camera(page,'film')
    const video=page.locator('video')
    await page.waitForFunction(name=>document.querySelector('video')!.src.endsWith(name+'.mp4'),record.id)
    await page.waitForFunction(()=>document.querySelector('video')!.readyState>=2)
    const start=await video.evaluate(el=>(el as HTMLVideoElement).currentTime)
    await act(page,'accelerate')
    await wait(page,2300)
    await act(page,'rate')
    await wait(page,1500)
    await act(page,'pause')
    const [moment,width]=await video.evaluate(el=>{
      const source=el as HTMLVideoElement
      return [source.currentTime,source.videoWidth]
    })
    await wait(page,350)
    assert.ok(moment>start && width>0,record.id)
    const frozen=await video.evaluate(el=>{
      const source=el as HTMLVideoElement
      return {seconds:source.currentTime,paused:source.paused,seeking:source.seeking}
    })
    assert.ok(frozen.paused && Math.abs(frozen.seconds-moment)<.1,JSON.stringify({id:record.id,moment,frozen}))
    await page.keyboard.press('Escape')
    await camera(page,'cab')
    await wait(page,120)
    assert.equal(await video.getAttribute('src'),null)
    console.log('实拍跟车、倍速与暂停通过',record.id,width+'px')
    await dispose(page)
  }
}

async function manual() {
  const fleet=new Fleet()
  fleet.assign(fullTrip('dl12'))
  fleet.options.assist=false
  Object.assign(fleet.active.state,{current:1,phase:'driving',position:5880,power:4,speed:21.2})
  const page=await load(fleet)
  const shown=new Set<string>()
  const started=Date.now()
  while(Date.now()-started<56000 && current()?.phase==='driving'){
    const hint=page.locator('#guide')
    shown.add((await hint.getAttribute('data-cue'))!)
    const button=page.locator('[data-action="coach"]')
    if(await button.isVisible())await button.click({timeout:1500})
    await wait(page,310)
  }
  assert.ok(shown.has('coast') && shown.has('brake'),JSON.stringify({shown:[...shown],state:current()}))
  assert.equal(current()?.phase,'arrived')
  assert.ok(Math.abs(current()!.error)<=1.5)
  console.log('手动进站 · 黄泥川停稳，停车误差',current()!.error.toFixed(2),'米')
  await dispose(page)
}
const tests={recorder,sounds,switchAudio,weatherAndViews,network,ride,manual,departures}
try {
  for(const [id,test] of Object.entries(tests)) {
    if(process.argv.length<=2 || process.argv.slice(2).includes(id))await test()
  }
  noFailures()
  console.log('浏览器验收通过，未发现额外外网请求')
} finally {
  if(failures.length)console.error(failures)
  await client.close()
}
