#!/usr/bin/env bun
/** 通过游戏的线路图和键盘切换全车队，检查实拍车头、本线车身材质和客室是否正常加载。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { lines,fullTrip } from '../src/game/network.ts'
import { vehicles,frontImage } from '../src/world/livery-data.ts'
import { finishes } from '../src/world/body-paint.ts'
import { doorCenters } from '../src/world/vehicle-layout.ts'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const only=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const check=only.length?lines.filter(line=>only.includes(line.id)):lines
assert.ok(check.length>0)
const client=await chromium.launch({channel:'chrome',headless:true})
const page=await client.newPage({viewport:{width:1366,height:850}})
const reports=[]
const errors:string[]=[]
const downloaded=new Set<string>()
page.on('pageerror',error=>errors.push(error.stack??error.message))
page.on('console',message=>{
  if(message.type()==='error'|| /着色器.*错误|加载失败|未能载入|GL_INVALID|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
})
page.on('response',response=>{
  if(response.status()>=400)errors.push(response.status()+' '+response.url())
  if(response.ok() || response.status()===304)downloaded.add(new URL(response.url()).pathname)
})
page.on('request',req=>{
  if(/^https?:/.test(req.url())&&new URL(req.url()).origin!==new URL(endpoint).origin)errors.push(req.url())
})
const nextFrames=()=>page.evaluate(()=>new Promise<void>(resolve=>{
  requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
}))
const fleet=new Fleet()
fleet.options.sound=false
fleet.options.camera='outside'
fleet.setWeather('summer','rain')
await page.addInitScript(([key,data])=>localStorage.setItem(key,data),[SAVE_KEY,fleet.serialize()])
try {
  await page.goto(endpoint,{waitUntil:'networkidle',timeout:45000})
  await page.waitForSelector('#game[data-rendered]',{timeout:30000})
  for(const [index,line] of check.entries()){
    if(index && index%10===0){
      await page.reload({waitUntil:'networkidle',timeout:45000})
      await page.waitForSelector('#game[data-rendered]')
    }
    await page.keyboard.press('m')
    await page.click(`button[data-city="${line.city}"]`)
    await page.click(`button[data-line="${line.id}"]`)
    await page.click('[data-plan="apply"]')
    await page.waitForSelector('#panel',{state:'hidden'})
    fleet.assign(fullTrip(line.id))
    await page.waitForFunction(id=>document.querySelector('#train-id')?.textContent===id,fleet.activeId)
    const shape=vehicles[line.id]
    const parts=[shape.front+'-front']
    if(line.id!=='dl202')parts.push(shape.side+'-door',shape.side+'-window')
    await page.keyboard.press('Digit3')
    await page.waitForSelector('#game[data-view="outside"]')
    const until=Date.now()+14000
    const requested=[frontImage(line.id),...parts.slice(1).map(name=>'/world/fleet-hd/'+name+'.webp')]
    const missing=()=>requested.filter(name=>!downloaded.has(name))
    while(missing().length && Date.now()<until && !errors.length)await page.waitForTimeout(100)
    assert.deepEqual(errors,[],line.name+' 车身加载错误 '+errors.slice(0,3).join('\n'))
    assert.deepEqual(missing(),[],line.id+' 实拍纹理缺失 '+missing().join(','))
    for(const [digit,view] of [['3','outside'],['4','carriage'],['5','platform'],['1','cab']]){
      await page.keyboard.press('Digit'+digit)
      await page.waitForSelector(`#game[data-view="${view}"]`)
      await nextFrames()
      const ok=await page.evaluate(()=>{
        const gl=document.querySelector<HTMLCanvasElement>('#world')?.getContext('webgl2')
        return !!gl && !gl.isContextLost() && gl.getError()===gl.NO_ERROR && gl.drawingBufferHeight>0
      })
      assert.ok(ok,line.id+' '+view+' WebGL 异常')
      assert.deepEqual(errors,[],line.id+' '+view+' '+errors.slice(0,3).join('\n'))
    }
    const finish=finishes[line.id]
    const color=(rgb:number|undefined)=>rgb===undefined?null:'#'+rgb.toString(16).padStart(6,'0')
    const perSide=Array.from({length:line.cars},(_,i)=>doorCenters(line,i).length)
    const report={line:line.id,train:fleet.activeId,images:parts,waist:color(finish.waist?.color),
                  header:color(finish.header?.color),edge:color(finish.edge?.color),pattern:finish.pattern??null,perSide}
    console.log(report.train,shape.front,report.waist??'无中腰线','通过')
    reports.push(report)
    await page.keyboard.press('Digit3')
  }
  assert.equal(reports.length,check.length)
  if(process.argv.includes('--report') && check.length===lines.length){
    await Bun.write('docs/fleet-audit.json',JSON.stringify({views:['车外','车厢','站台','驾驶室'],reports},null,2)+'\n')
  }
  console.log(reports.length,'条线路车头、车侧、车厢和站台检查通过')
} finally {
  if(errors.length)console.error(errors.slice(0,3))
  await client.close()
}
