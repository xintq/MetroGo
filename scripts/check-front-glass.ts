#!/usr/bin/env bun
/** 用网站正式入口读取 GPU 上车头的实际反射采样值。只保留数值汇总和错误，不需要调试接口。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import type { Scene } from 'three'
import { Fleet,SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'
import { oppositeTrain } from '../src/world/rolling-stock'
import { Track } from '../src/world/track'

interface Snapshot {
  hash:number
  brightness:number
  wet:number
  snow:number
  direct:number
  daylight:number
  platform:number
  exposure:number
  travel:number
  width:number
}
interface Probe {
  frames:number
  requests:number
  wanted:boolean
  result?:Snapshot
  sourceIsolated:boolean
  mask:boolean
  firstReflectionPrograms?:number
}
declare global { interface Window { noseProbe:Probe } }

function setup({key,save,opposing}:{key:string;save:string;opposing:boolean}){
  localStorage.setItem(key,save)
  const probe:Probe=window.noseProbe={frames:0,requests:0,wanted:false,sourceIsolated:false,mask:false}
  if(opposing){
    // 创建离屏缓冲区不等于已绘制倒影。只在实际绘制第一帧倒影时统计新增程序。
    const events=new EventTarget()
    Object.assign(window,{__THREE_DEVTOOLS__:events})
    events.addEventListener('observe',event=>{
      const scene=(event as CustomEvent<Scene>).detail
      if(!scene.isScene)return
      const before=scene.onBeforeRender,after=scene.onAfterRender
      let previous=0
      scene.onBeforeRender=function(renderer,...args){
        before.call(this,renderer,...args)
        if(renderer.getRenderTarget()?.texture.name==='车头实时倒影')previous=renderer.info.programs?.length??0
      }
      scene.onAfterRender=function(renderer,...args){
        after.call(this,renderer,...args)
        if(renderer.getRenderTarget()?.texture.name!=='车头实时倒影')return
        probe.firstReflectionPrograms??=(renderer.info.programs?.length??0)-previous
      }
    })
  }
  const proto=WebGL2RenderingContext.prototype
  const source=proto.shaderSource
  proto.shaderSource=function(shader,body){
    if(body.includes('uniform sampler2D maskMap,reflectionMap,waterMap')){
      probe.sourceIsolated=!/texture2D\s*\(\s*(?:map|photo|destinationMap)\s*,/.test(body)
    }
    source.call(this,shader,body)
  }
  const watched=new Set(['directView','exposure','wet','snow','daylight','platform','bladeTravel','reflectionMap','maskMap'])
  const uniform=proto.getUniformLocation
  const locations=new WeakMap<WebGLProgram,Map<string,WebGLUniformLocation>>()
  proto.getUniformLocation=function(program,name){
    const value=uniform.call(this,program,name)
    if(value && watched.has(name)){
      if(!locations.has(program))locations.set(program,new Map())
      locations.get(program)!.set(name,value)
    }
    return value
  }
  let current:WebGLProgram|null=null
  const use=proto.useProgram
  proto.useProgram=function(program){current=program;use.call(this,program)}
  let activeWidth=0
  let sample:{hash:number;brightness:number;width:number}|undefined
  const setViewport=proto.viewport
  proto.viewport=function(x,y,w,h){
    activeWidth=(w===432 && h===288)||(w===240 && h===160)?w:0
    setViewport.call(this,x,y,w,h)
  }
  const bind=proto.bindFramebuffer
  proto.bindFramebuffer=function(target,object){
    if(!object && activeWidth && target===this.FRAMEBUFFER){
      probe.frames++
      if(probe.wanted && this.getParameter(this.FRAMEBUFFER_BINDING)){
        const n=48
        const data=new Uint8Array(n*n*4)
        this.readPixels(activeWidth/2-n/2,activeWidth/3-n/2,n,n,this.RGBA,this.UNSIGNED_BYTE,data)
        let hash=2166136261,brightness=0
        for(let i=0;i<data.length;i+=4){
          brightness+=data[i]+data[i+1]+data[i+2]
          hash=Math.imul(hash^(data[i]*65536+data[i+1]*256+data[i+2]),16777619)
        }
        sample={hash,brightness:brightness/(n*n*3),width:activeWidth}
      }
    }
    bind.call(this,target,object)
  }
  const draw=proto.drawElementsInstanced
  proto.drawElementsInstanced=function(...args:Parameters<typeof draw>){
    draw.apply(this,args)
    if(!probe.wanted || !sample || !current)return
    const values=locations.get(current)
    if(!values?.has('directView') || !values.has('reflectionMap'))return
    const read=(key:string)=>this.getUniform(current!,values.get(key)!)
    // 对向车使用自己的雨雪时钟，本车使用驾驶室玻璃的附着量。
    if((read('exposure')<0)!==opposing || read('directView')<=(opposing ? .45 : 0))return
    probe.mask=values.has('maskMap') && read('maskMap')!==read('reflectionMap')
    probe.result={...sample,direct:read('directView'),wet:read('wet'),snow:read('snow'),daylight:read('daylight'),
      platform:read('platform'),exposure:read('exposure'),travel:read('bladeTravel')[0]}
    probe.requests++
    probe.wanted=false
    sample=undefined
  }
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
try {
  for(const [id,d,weather,quality] of [
    ['dl12',3805,'rain','high'],['dl12',21440,'snow','low'],['sy2',0,'clear','high'],['cq2',5246,'rain','high'],
    ['sy9',0,'clear','high'],['sy9',540,'rain','high'],
    ['dl201',4046,'clear','high'],['dl202',1264,'clear','low'],
  ] as const){
    if(process.argv.length>2 && !process.argv.slice(2).includes(id))continue
    const page=await client.newPage({viewport:{width:1254,height:810}})
    const fleet=new Fleet()
    const route=fullTrip(id)
    if(id==='dl201')[route.from,route.to]=[route.to,route.from]
    fleet.assign(route)
    const train=fleet.active
    const opposing=train.line.kind==='tram'
    if(opposing){
      // 从车头相距约 135 米处开始，依次经过 115 米的编译区和 68 米的可见区。
      // 线路长度或起点方向改变后应重新选点，避免页面刚打开两车就已交错。
      const gap=oppositeTrain(new Track(train),d,0)-d
      assert(gap>115 && gap<160,id+' 会车测试起点与对向车相距 '+gap+' 米')
    }
    const camera=opposing?'front':'outside'
    const current=train.stops.reduce((v,s,i)=>s.distance<=d?i:v,0)
    const speed=opposing ? (id==='dl201'?32:36)/3.6 : 14
    if(d)Object.assign(train.state,{current,position:d,phase:'driving',speed,auto:true,held:!opposing})
    fleet.setWeather(weather==='snow'?'winter':'summer',weather)
    Object.assign(fleet.options,{camera,sound:false,motion:false,rate:opposing?1:4,quality,wipers:'auto'})
    let position:number=d
    const errors:string[]=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{
      if(message.type()==='error'|| /GL_INVALID|CONTEXT_LOST|反馈循环|WebGL: INVALID|Shader Error/.test(message.text()))errors.push(message.text())
    })
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
    page.on('websocket',socket=>{
      if(socket.url().endsWith('/simulation'))socket.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        position=packet.trains.find(t=>t.id===packet.activeId)!.position
      })
    })
    await page.addInitScript(setup,{key:SAVE_KEY,save:fleet.serialize(),opposing})
    await page.goto(endpoint,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-rendered][data-view="'+camera+'"]',{timeout:24000})
    const sample=async()=>{
      await page.evaluate(()=>{window.noseProbe.wanted=true})
      await page.waitForFunction(()=>!window.noseProbe.wanted,undefined,{timeout:opposing?14000:4900})
      return page.evaluate(()=>window.noseProbe.result!)
    }
    try{
      await page.waitForTimeout(1400)
      const before=await sample()
      assert.equal(before.width,quality==='low'?240:432)
      // 李子坝的江侧全景机位位于 32 米之外，实际倒影按拍摄距离与环境光混合。
      assert(before.direct>(id==='cq2' || opposing ? .4 : .95))
      const check=await page.evaluate(()=>window.noseProbe)
      assert(check.sourceIsolated && check.mask,'车头玻璃混入了实拍材质')
      assert(before.brightness>0,'实时反射采样为空')
      if(opposing){
        assert(before.exposure<0 && position>d)
        assert(check.firstReflectionPrograms!==undefined && check.firstReflectionPrograms<10,
          '会车时集中编译倒影程序 '+check.firstReflectionPrograms)
        await page.waitForTimeout(210)
        const closer=await sample()
        assert(closer.brightness>0 && closer.hash!==before.hash,'对向电车前窗倒影没有随接近改变')
        console.log(id,'会车',JSON.stringify({quality,programs:check.firstReflectionPrograms,
          first:before.hash,next:closer.hash,width:closer.width}))
      }else if(id==='dl12'){
        assert.equal(before.daylight,1)
        assert(before.exposure>0 && (weather==='rain'?before.wet:before.snow)>.7)
        let blade=before.travel
        for(let j=0;j<14 && Math.abs(blade-before.travel)<.12;j++)blade=(await sample()).travel
        assert(Math.abs(blade-before.travel)>.1,'车外雨刷没有移动')
      }else{
        assert.equal(before.platform,id==='sy9' && d===540?0:1)
        assert.equal(before.wet,0)
        assert.equal(before.daylight,0)
      }
      console.log(id,d,weather,'倒影采样',JSON.stringify(before))
      if(d===3805){
        for(const [digit,view] of [['4','carriage'],['1','cab']]){
          await page.keyboard.press('Digit'+digit)
          await page.waitForSelector(`#game[data-view="${view}"]`)
          await page.waitForTimeout(300)
          const frames=await page.evaluate(()=>window.noseProbe.frames)
          await page.waitForTimeout(530)
          assert.equal(await page.evaluate(()=>window.noseProbe.frames),frames,view+' 视角重复采集车外倒影')
        }
        await page.keyboard.press('Digit3')
        await page.waitForSelector('#game[data-view="outside"]')
        await sample()
        await page.click('[data-action="coach"]')
        const reach=async(target:number)=>{
          const until=Date.now()+32000
          while(position<target && Date.now()<until)await page.waitForTimeout(60)
          assert(position>=target,'车头没有到达 '+target+' 米')
          return sample()
        }
        const moved=await reach(3895)
        assert.notEqual(moved.hash,before.hash,'出发后仍在使用同一幅倒影')
        const inside=await reach(4420)
        assert.equal(inside.daylight,0)
        assert.equal(inside.wet,0)
        assert.notEqual(inside.hash,moved.hash)
        const outside=await reach(5760)
        assert(outside.daylight>.9 && outside.wet>.7)
        assert.notEqual(outside.hash,inside.hash)
        console.log('驶入隧道前、隧道内、驶出后',moved.hash,inside.hash,outside.hash)
      }
      assert.equal(await page.evaluate(()=>document.querySelector<HTMLCanvasElement>('#world')!.getContext('webgl2')!.getError()),0)
      assert.deepEqual(errors,[])
    }catch(error){
      console.error(id,d,position,await page.evaluate(()=>window.noseProbe),errors.slice(0,2))
      throw error
    }finally{
      await page.context().close()
    }
  }
}finally{await client.close()}
console.log('车头实时反射、遮蔽、雨雪和视角切换通过')
