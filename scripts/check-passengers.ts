#!/usr/bin/env bun
/** 通过隔离的浏览器存档检查车型、进站、换人、实拍切换及读档。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { fullTrip } from '../src/game/network.ts'
import { Fleet,SAVE_KEY } from '../src/game/fleet.ts'
import { models,planPassengers } from '../src/world/ridership.ts'
import { characterTexture } from '../src/world/cast.ts'

const browser=await chromium.launch({channel:'chrome',headless:true})
const url=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const actors=new Set<string>()
const errors:string[]=[]
try{
  const covered=new Set<number>()
  for(const [code,index] of [['dl12',4],['dl12',5],['sy3',2],['qd11',3],['dl3',4],
     ['dl201',7],['dl202',6],['cq2',6],['cq3',12],['cqloop',3]] as const){
    const fleet=new Fleet()
    fleet.assign(fullTrip(code))
    const train=fleet.active
    const station=train.stops[index]
    Object.assign(train.state,{current:index,position:station.distance,phase:'arrived'})
    let best=-1
    for(let n=0;n<128;n++){
      const group=planPassengers(train.stops,n)[index]
      const present=new Set([...group.before,...group.after].flatMap(p=>p?[p.model]:[]))
      const added=[...present].filter(m=>!covered.has(m)).length
      if(added>best){best=added;train.crowdSeed=n}
    }
    const group=planPassengers(train.stops,train.crowdSeed)[index]
    const before=group.before.flatMap(p=>p?[p.model]:[])
    const after=group.after.flatMap(p=>p?[p.model]:[])
    const changed=group.before.filter((p,i)=>p!==group.after[i]).length
    assert(changed>=2 && changed<=4)
    for(const i of [...before,...after])covered.add(i)
    fleet.options.camera='carriage'
    const page=await browser.newPage({viewport:{width:1280,height:800}})
    page.setDefaultTimeout(15500)
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{
      if(message.type()==='error'||/失败|未能载入/.test(message.text()))errors.push(message.text())
    })
    const requested=new Set<string>()
    page.on('response',resp=>{
      if(resp.status()>=400)errors.push(resp.url())
      const file=resp.url().match(/\/people\/([^/]+)$/)?.[1]
      if(!file)return
      requested.add(file)
      if(file.endsWith('.glb'))actors.add(file)
      if(/Female_Adult_10|Male_Adult_12|-head\.webp/.test(file))errors.push('请求了已停用的人物素材 '+file)
    })
    await page.addInitScript(([k,save])=>{
      if(!sessionStorage.getItem('prepared')){
        localStorage.setItem(k,save)
        sessionStorage.setItem('prepared','1')
      }
    },[SAVE_KEY,fleet.serialize()])
    await page.goto(url,{waitUntil:'networkidle',timeout:45000})
    await page.waitForSelector('#game[data-view="carriage"]')
    await page.keyboard.press('d')
    await page.waitForFunction(()=>document.querySelector('#guide')?.textContent?.includes('乘客上下车中'))
    for(const model of new Set([...before,...after])){
      const name=models[model]
      for(const file of [name+'.glb',characterTexture(model,'body'),characterTexture(model,'head')]){
        assert(requested.has(file),station.name+' 缺少资源 '+file)
      }
    }
    await page.waitForFunction(()=>document.querySelector('#guide')?.textContent?.includes('已上车'))
    await page.keyboard.press('d')
    await page.waitForFunction(()=>document.querySelector('#doors-state')?.textContent?.includes('已关'))
    await page.keyboard.press('w')
    await page.waitForFunction(()=>Number(document.querySelector('#speed')?.textContent)>0)
    await page.keyboard.press('3')
    await page.waitForSelector('#game[data-view="outside"]')
    await page.keyboard.press('4')
    await page.waitForSelector('#game[data-view="carriage"]')
    const restored=Fleet.restore(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY))
    assert.equal(restored.active.crowdSeed,train.crowdSeed)
    assert.deepEqual(planPassengers(restored.active.stops,restored.active.crowdSeed)[index],group)
    console.log(code,station.name,station.right?'右开':'左开','车内',before.length,'→',after.length,'换位',changed,'模型',covered.size)
    await page.context().close()
    assert.deepEqual(errors,[])
  }
  assert.equal(covered.size,models.length)
  assert.equal(actors.size,models.length)
  console.log('车厢乘降、换乘客、切换视角及存档检查通过，共',actors.size,'套模型')
}finally{
  await browser.close()
}
