#!/usr/bin/env bun
/** 以触屏手机查看侧窗照片，验证按站选择、双指缩放与实拍读档。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import { rideFor,rideSample } from '../src/game/recordings.ts'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
const failures:string[]=[]
async function open(fleet:Fleet){
  fleet.options.sound=false
  const page=await client.newPage({viewport:{width:390,height:844},hasTouch:true,deviceScaleFactor:3,isMobile:true})
  page.on('pageerror',error=>failures.push(error.message))
  page.on('console',message=>{if(message.type()==='error')failures.push(message.text())})
  page.on('response',resp=>{if(resp.status()>=400)failures.push(resp.status()+' '+resp.url())})
  await page.addInitScript(([key,data])=>localStorage.setItem(key,data),[SAVE_KEY,fleet.serialize()])
  // 长视频会按字节范围继续加载。用游戏的首帧确认和实际播放状态判定就绪。
  await page.goto(endpoint,{waitUntil:'domcontentloaded',timeout:45000})
  await page.waitForSelector('#game[data-rendered]',{timeout:30000})
  return page
}

try{
  const fleet=new Fleet()
  fleet.assign(fullTrip('sy3'))
  fleet.options.camera='street'
  const page=await open(fleet)
  await page.locator('#street-along').tap()
  await page.waitForSelector('#neighborhood[data-mode="along-photo"]')
  await page.waitForSelector('#street-status',{state:'hidden'})
  assert((await page.locator('#street-station').innerText()).includes('李达'))
  assert((await page.locator('#street-info').innerText()).includes('田野与厂房'))
  const bounds=(await page.locator('#world').boundingBox())!
  const x=bounds.width/2,y=bounds.height*.58
  const session=await page.context().newCDPSession(page)
  const touch=async(type:'touchStart'|'touchEnd'|'touchMove',half:number,count:number)=>{
    const points=[{id:1,x:x-half,y},{id:2,x:x+half,y}]
    // touchEnd 的非空列表代表刚离开的触点，保留编号 1 继续移动。
    const touchPoints=type==='touchEnd' && count===1?[points[1]]:points.slice(0,count)
    await session.send('Input.dispatchTouchEvent',{type,touchPoints})
  }
  // 原图是横幅。手机竖屏时上下留边，放大后实际图像应覆盖原留边位置。
  const sample=async()=>{
    await page.waitForTimeout(300)
    return await page.evaluate(async()=>{
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
      const gl=document.querySelector<HTMLCanvasElement>('#world')!.getContext('webgl2')!
      const pixels=new Uint8Array(24*20*4)
      const u=Math.floor(gl.drawingBufferWidth*.5),v=Math.floor(gl.drawingBufferHeight*.23)
      gl.readPixels(u-12,v-10,24,20,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      const color=[0,0,0]
      for(let i=0;i<pixels.length;i+=4)for(let k=0;k<3;k++)color[k]+=pixels[i+k]
      return color.map(n=>Math.round(n/480))
    })
  }
  const difference=(one:number[],two:number[])=>one.reduce((sum,n,i)=>sum+Math.abs(n-two[i]),0)
  const before=await sample()
  await touch('touchStart',32,1)
  await touch('touchStart',32,2)
  for(const distance of [45,60,74,95,119])await touch('touchMove',distance,2)
  const expanded=await sample()
  assert(difference(before,expanded)>35,JSON.stringify({before,expanded}))
  await touch('touchEnd',119,1)
  await touch('touchMove',56,1)
  await touch('touchEnd',0,0)
  const moved=await sample()
  assert(difference(moved,expanded)>3,JSON.stringify({expanded,moved}))
  await page.mouse.dblclick(x,y)
  const restored=await sample()
  assert(difference(before,restored)<6,JSON.stringify({before,restored}))
  console.log('手机竖屏双指缩放、抬起一指继续拖动和双击回正通过')
  await page.locator('[data-action="street-next"]').tap()
  await page.waitForFunction(()=>document.querySelector('#street-info')?.textContent?.includes('树带和厂区'))
  await page.waitForSelector('#street-status',{state:'hidden'})
  assert((await page.locator('#street-info').innerText()).includes('树带和厂区'))
  await page.locator('#street-along').tap()
  await page.waitForSelector('#neighborhood[data-mode="aerial"]')
  await page.locator('#street-mode').tap()
  await page.waitForSelector('#neighborhood[data-mode="photo"]')
  await page.waitForSelector('#street-status',{state:'hidden'})
  assert((await page.locator('#street-info').innerText()).includes('站内实拍'))
  await page.context().close()
  for(const [from,to] of [[2,8],[8,0]]){
    const movie=new Fleet()
    movie.assign({lineId:'sy3',from,to,skip:[]})
    movie.options.camera='film'
    const ride=rideFor(movie.active)
    if(!ride)continue
    const expected=rideSample(movie.active,ride).seconds
    const player=await open(movie)
    await player.waitForSelector('#game[data-view="film"] video.visible')
    const snapshot=await player.locator('video').evaluate(node=>{
      const video=node as HTMLVideoElement
      return {time:video.currentTime,ready:video.readyState,seeking:video.seeking,
        width:video.videoWidth,source:video.currentSrc,firstFrame:Math.round(performance.now())}
    })
    const {time}=snapshot
    assert(snapshot.source.endsWith('/'+ride.id+'.mp4'))
    assert(snapshot.ready>=2 && !snapshot.seeking && snapshot.width>0,JSON.stringify(snapshot))
    assert(Math.abs(time-expected)<.1,'中途站实拍未正确定位 '+JSON.stringify({time,expected}))
    assert((await player.locator('#film-source').innerText()).includes(ride.author))
    console.log(ride.id,movie.active.current.name,'读档首帧已定位到',time.toFixed(2),'秒，用时',snapshot.firstFrame,'毫秒')
    await player.context().close()
  }
  assert.deepEqual(failures,[])
} finally {
  await client.close()
}
