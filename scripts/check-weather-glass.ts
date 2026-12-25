#!/usr/bin/env bun
/** 在同一台驾驶台验证双雨刮、雪花、水膜清理、积水回潮和隧道停雪。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'

declare global {
  interface Window {
    glassFrames:number
    glassProbe?: (change:number)=>void
  }
}

const browser=await chromium.launch({channel:'chrome',headless:true})
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
try {
  for(const [id,weather] of [['dl12','rain'],['dl12','snow'],['sy1','rain'],['qd3','snow'],['cq2','rain'],['dl201','snow'],['dl202','rain']] as const){
    const touch=id==='dl201' || id==='dl202'
    const viewport=id==='dl201'?{width:844,height:390}:id==='dl202'?{width:390,height:844}:{width:1376,height:840}
    const retina=process.argv.includes('--retina')
    const density=retina?(touch?3:2):1
    const page=await browser.newPage({viewport,hasTouch:touch,deviceScaleFactor:density,isMobile:touch && retina})
    const errors:string[]=[]
    page.on('pageerror',err=>{errors.push(err.message);console.error(err.stack)})
    page.on('console',msg=>{if(msg.type()==='error'){errors.push(msg.text());console.error(msg.text())}})
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.status()+' '+resp.url())})
    const fleet=new Fleet()
    // 4 号种子在夏季的第一段随机天气是雨。复现冬雪 → 夏季随机雨 → 手选晴天。
    fleet.weatherSeed=4
    fleet.assign(fullTrip(id))
    if(id==='dl12')Object.assign(fleet.active.state,{current:4,phase:'driving',position:21440,speed:14,auto:true})
    if(id==='cq2'){
      const station=fleet.active.stops.find(s=>s.name==='李子坝')!
      const center=station.distance-fleet.active.line.cars*fleet.active.line.carLength!*.5
      Object.assign(fleet.active.state,{current:5,phase:'driving',position:center,speed:0,held:true})
    }
    fleet.setWeather(weather==='rain'?'summer':'winter',weather)
    fleet.options.wipers='off'
    // 关掉车身晃动后，自动挡仍应在雨天清扫前窗。
    if(id==='dl12' && weather==='rain')fleet.options.motion=false
    if(id==='dl202')Object.assign(fleet.active.state,{current:7,phase:'driving',position:4200,speed:0,held:true})
    fleet.options.sound=id==='dl202'
    await page.addInitScript(([key,data])=>{
      localStorage.setItem(key,data)
      window.glassFrames=0
      const prototype=WebGL2RenderingContext.prototype
      const transfer=prototype.copyTexSubImage2D
      prototype.copyTexSubImage2D=function(...args:Parameters<typeof transfer>){
        if(args[6]===this.drawingBufferWidth && args[7]===this.drawingBufferHeight){
          window.glassFrames++
          // 只在要求取样的帧，比较着色前后的同一小片轨道。移动车辆时也不会把视差当成水膜。
          const probe=window.glassProbe
          if(probe){
            window.glassProbe=undefined
            const width=72,height=44
            const x=Math.floor((this.drawingBufferWidth-width)/2)
            const y=Math.floor(this.drawingBufferHeight*.49-height/2)
            const sample=()=>{
              const pixels=new Uint8Array(width*height*4)
              this.readPixels(x,y,width,height,this.RGBA,this.UNSIGNED_BYTE,pixels)
              return pixels
            }
            const input=sample()
            queueMicrotask(()=>{
              const output=sample()
              let total=0
              for(let i=0;i<output.length;i+=4){
                for(let c=0;c<3;c++)total+=Math.abs(output[i+c]-input[i+c])
              }
              probe(total/(width*height*3))
            })
          }
        }
        return transfer.apply(this,args)
      }
    },[SAVE_KEY,fleet.serialize()])
    await page.goto(site,{waitUntil:'networkidle',timeout:45000})
    await page.waitForSelector('#game[data-view="cab"][data-rendered]',{timeout:30000})
    assert.equal(await page.evaluate(()=>window.devicePixelRatio),density)
    console.log(id,weather,density+'×','驾驶室',await page.locator('#train-id').textContent(),await page.locator('#weather-name').textContent(),await page.locator('#wiper-mode').textContent())
    const alert=page.locator('#glass-notice')
    const influence=()=>page.evaluate(()=>new Promise<number>((resolve,reject)=>{
      window.glassProbe=resolve
      window.setTimeout(()=>reject(new Error('前挡水膜未进入渲染流程')),4500)
    }))
    const count=async()=>await page.evaluate(()=>{
      const c=document.querySelector<HTMLCanvasElement>('#rain-glass')!
      const ctx=c.getContext('2d')!
      const {width:w,height:h}=c
      const pixels=ctx.getImageData(0,0,w,h).data
      let left=0,right=0,center=0,outside=0,total=0
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        if(pixels[(y*w+x)*4+3]<25)continue
        total++
        const u=Math.min(x/w,1-x/w)
        if(y/h>.4 && y/h<.695){
          if(u>.44)center++
          else if(u>.228){
            if(x<w*.5)left++
            else right++
          }
        }
        if(y/h<.115)outside++
      }
      return {total,inside:left+right+center,left,right,center,outside}
    })
    if(id==='dl12' || touch) {
      await alert.waitFor({state:'visible',timeout:10000})
      const message=await alert.innerText()
      assert.match(message,weather==='rain'?/前挡积水/:/前挡积雪/)
      assert.match(message,touch?/点此开启雨刮/:/按 R 开启雨刮/)
      assert.equal(await page.locator('#wiper-mode').evaluate(el=>getComputedStyle(el).color),'rgb(255, 210, 123)')
      await page.waitForTimeout(1700)
      let before=await count()
      for(let i=0;i<6 && Math.min(before.left,before.center,before.right)<46;i++){
        await page.waitForTimeout(380)
        before=await count()
      }
      const wet=await influence()
      assert(before.inside>(touch?60:360))
      assert(await page.evaluate(()=>window.glassFrames>0),'前挡没有从实时画面取样')
      await page.keyboard.press('b')
      await page.locator('#radio').waitFor({state:'visible'})
      if(id==='dl202')assert((await page.locator('#radio').innerText()).includes(fleet.active.next.name))
      const radio=await page.locator('#radio').boundingBox()
      const key=await alert.locator('button').boundingBox()
      assert(radio && key && radio.width>40 && key.x>=radio.x+radio.width-1,'报站时雨刮提示不可用')
      assert(key.x+key.width<=viewport.width && key.y+key.height<=viewport.height)
      if(touch)await alert.locator('button').tap()
      else if(weather==='rain')await page.keyboard.press('r')
      else await alert.locator('button').click()
      await page.waitForSelector('html.wiping')
      await page.waitForFunction(()=>parseFloat(document.querySelector<HTMLElement>('.trim')!.style.getPropertyValue('--sweep'))>=61)
      await page.waitForFunction(()=>parseFloat(document.querySelector<HTMLElement>('.trim')!.style.getPropertyValue('--sweep'))<7)
      const after=await count()
      const cleared=await influence()
      assert(wet>1 && cleared<wet*.68,JSON.stringify({id,weather,wet,cleared}))
      assert(after.inside<before.inside*.58,JSON.stringify({before,after}))
      for(const section of ['left','right','center'] as const){
        assert(before[section]>0 && after[section]<before[section]*.67,section+' 扫掠不足 '+JSON.stringify({before,after}))
      }
      assert(after.outside>10,'不应同时清空刮不到的边角')
      assert(await alert.isHidden())
      for(let i=0;i<2 && await page.locator('#wiper-mode').innerText()!=='关闭';i++)await page.keyboard.press('r')
      await alert.waitFor({timeout:9500})
      const returned=await count()
      assert(returned.inside>after.inside)
      const again=await influence()
      assert(again>cleared,'重新附着后应能测到水膜或积雪')
      console.log(id,weather,'刮前、回位、重新积聚',JSON.stringify({before,after,returned,glass:[wet,cleared,again]}))
      await page.keyboard.press('Digit4')
      await page.waitForSelector('#game[data-view="carriage"]')
      await alert.waitFor({state:'hidden'})
      const frames=await page.evaluate(()=>window.glassFrames)
      await page.waitForFunction(n=>window.glassFrames>=n+3,frames,{timeout:8500})
      await page.keyboard.press('Digit3')
      await page.waitForSelector('#game[data-view="outside"]')
      const external=await page.evaluate(()=>window.glassFrames)
      await page.waitForTimeout(2600)
      assert.equal(await page.evaluate(()=>window.glassFrames),external,'车外视角仍在复制玻璃画面')
      await page.keyboard.press('Digit1')
      await alert.waitFor({timeout:7500})
      const resumed=await count()
      assert(resumed.total>before.total*.65,'切回驾驶室时雨雪附着被清空 '+JSON.stringify({before,resumed}))
      console.log(id,weather,'移开视角后重新查看前挡，附着保留',resumed.total)
      if(touch){
        const rotated={width:viewport.height,height:viewport.width}
        await page.setViewportSize(rotated)
        await page.waitForFunction(w=>document.querySelector<HTMLCanvasElement>('#rain-glass')?.width===w,rotated.width)
        await page.waitForTimeout(300)
        const turned=await count()
        assert(turned.inside>30 && turned.outside>10,'旋转屏幕后雨雪消失')
        await alert.locator('button').tap()
        await page.waitForSelector('html.wiping')
        await page.waitForFunction(()=>parseFloat(document.querySelector<HTMLElement>('.trim')!.style.getPropertyValue('--sweep'))>=61)
        await page.waitForFunction(()=>parseFloat(document.querySelector<HTMLElement>('.trim')!.style.getPropertyValue('--sweep'))<7)
        const wiped=await count()
        assert(wiped.inside<turned.inside*.58,JSON.stringify({turned,wiped}))
        console.log(id,rotated.width+'×'+rotated.height,'旋转后点击清扫通过')
      }
      if(weather==='snow') {
        await page.locator('.weather-switch').click()
        await page.click('[data-option="season"][data-value="summer"]')
        await page.waitForFunction(()=>document.querySelector('#weather-name')?.textContent==='下雨')
        await page.click('[data-option="weather"][data-value="clear"]')
        await page.click('#panel [data-close]')
        await alert.waitFor({state:'hidden',timeout:3000})
        await page.waitForFunction(()=>document.querySelector('#weather-name')?.textContent==='晴朗')
        await page.waitForTimeout(170)
        assert.equal((await count()).total,0,'换季后不应保留雪花')
        console.log(id,'手动切换夏季，原有雪花和提示均已清除')
      }
    }else{
      await page.waitForTimeout(900)
      assert.equal((await count()).total,0)
      assert.equal(await page.evaluate(()=>window.glassFrames),0,'没有降水时不应复制玻璃画面')
      assert(await alert.isHidden())
      console.log(id,weather,id==='cq2'?'穿楼区段未出现雨水附着':'地下站未出现雨雪附着')
    }
    assert.deepEqual(errors,[])
    await page.close()
  }
} finally {
  await browser.close()
}
