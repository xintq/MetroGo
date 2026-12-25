#!/usr/bin/env bun
/** 仅观察浏览器实际提交的车站屏蔽门，不在游戏中设置测试后门。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import type {InstancedMesh,Scene} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {byId} from '../src/game/network'

interface Inspect {
  __THREE_DEVTOOLS__:EventTarget
  doors?:{opening:number;active:number;moving:number;other:number;oppositeMoved:boolean;side:number}
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const browser=await chromium.launch({channel:'chrome',headless:true})
const report=[]
const plans=[
  {lineId:'cq6',from:3,to:4,right:true,faces:4},
  {lineId:'cq6',from:3,to:2,right:true,faces:4},
  {lineId:'cq6b',from:0,to:1,right:false,faces:4},
  {lineId:'cq6b',from:1,to:0,right:false,faces:4,arrive:true},
  {lineId:'cq18',from:2,to:1,right:false,faces:2},
  {lineId:'cq18',from:2,to:3,right:false,faces:2},
]

try{
  for(const {lineId,from,to,right,faces,arrive} of plans){
    const train=new Fleet()
    train.assign({lineId,from,to,skip:[]})
    train.options.camera='carriage'
    train.options.sound=false
    train.active.setAuto(false)
    if(arrive){
      Object.assign(train.active.state,{phase:'arrived',current:1,position:train.active.end.distance})
    }
    const name=byId[lineId].stations[arrive?to:from].name
    const page=await browser.newPage({viewport:{width:1280,height:800}})
    page.setDefaultTimeout(18000)
    const errors:string[]=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
    try{
      await page.addInitScript(([key,save])=>{
        localStorage.setItem(key,save)
        const host=window as unknown as Inspect
        const registry=host.__THREE_DEVTOOLS__=new EventTarget()
        const fixed=new WeakMap<InstancedMesh,number[]>()
        let oppositeMoved=false
        registry.addEventListener('observe',event=>{
          const scene=(event as CustomEvent<Scene>).detail
          if(!scene.isScene)return
          const render=scene.onAfterRender
          scene.onAfterRender=function(driver,stage,camera,...args){
            render.call(this,driver,stage,camera,...args)
            if(driver.getRenderTarget() || driver.domElement.id!=='world')return
            const row={opening:0,active:0,moving:0,other:0,oppositeMoved,side:0}
            scene.traverseVisible(obj=>{
              const mesh=obj as InstancedMesh
              if(!mesh.isInstancedMesh || mesh.geometry.type!=='BoxGeometry')return
              const values=mesh.instanceMatrix.array
              for(let i=0;i<mesh.count*16;i+=16){
                if(Math.abs(values[i]-.052)>.001 || Math.abs(values[i+5]-1.37)>.001 ||
                   Math.abs(values[i+10]-.92)>.001)continue
                const x=values[i+12]
                const z=Math.abs(mesh.parent!.position.z)
                if(Math.abs(x)<2){
                  row.side=Math.sign(x)
                  row.active++
                  if(z>.01)row.moving++
                  row.opening=Math.max(z,row.opening)
                }else {
                  row.other++
                  // 固定门和站台合批，核对整批世界变换和静态门扇的局部坐标。
                  const original=fixed.get(mesh)
                  if(!original)fixed.set(mesh,[...mesh.matrixWorld.elements,...values])
                  else if(Math.abs(original[12+i+16]-values[i+12])>.001 ||
                    Math.abs(original[13+i+16]-values[i+13])>.001 ||
                    Math.abs(original[14+i+16]-values[i+14])>.001 ||
                    mesh.matrixWorld.elements.some((value,j)=>Math.abs(original[j]-value)>.001)){
                    oppositeMoved=row.oppositeMoved=true
                  }
                }
              }
            })
            if(row.active)host.doors=row
          }
        })
      },[SAVE_KEY,train.serialize()])
      await page.goto(endpoint,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered][data-view="carriage"]')
      await page.waitForFunction(()=>!!(window as unknown as Inspect).doors)
      const before=await page.evaluate(()=>(window as unknown as Inspect).doors!)
      assert.equal(before.active,48)
      assert.equal(before.other,48*(faces-1))
      assert.equal(before.side,right?1:-1)
      assert.equal(before.moving,0)
      await page.keyboard.press('d')
      await page.waitForFunction(()=>((window as unknown as Inspect).doors?.opening??0)>.86)
      const sign=await page.locator('#doors-state').innerText()
      assert(sign.includes(right?'右侧开门':'左侧开门'),name+' 门侧提示不符 '+sign)
      const opened=await page.evaluate(()=>(window as unknown as Inspect).doors!)
      assert.equal(opened.moving,48)
      assert(!opened.oppositeMoved)
      assert.equal(opened.other,before.other)
      await page.waitForFunction(()=>document.querySelector('#guide')?.textContent?.includes('已上车') ||
        document.querySelector('#guide')?.textContent?.includes('已下车'))
      await page.keyboard.press('d')
      await page.waitForFunction(()=>document.querySelector('#doors-state')?.textContent?.includes('已关'))
      await page.waitForFunction(()=>(window as unknown as Inspect).doors?.moving===0)
      const closed=await page.evaluate(()=>(window as unknown as Inspect).doors!)
      assert(!closed.oppositeMoved,name+' 非停靠侧屏蔽门出现移动')
      assert.equal(closed.other,before.other)
      assert.deepEqual(errors,[])
      report.push({name,lineId,from,to,faces,sign,leaves:opened.moving,fixed:opened.other,travel:opened.opening})
      console.log(lineId,name,from,to,sign,opened.moving,'片门扇联动，保持关闭',opened.other,'片')
    }finally{
      await page.context().close()
    }
  }
}finally{await browser.close()}
assert.equal(report.length,plans.length)
if(process.argv.includes('--report'))await Bun.write('docs/map-update/transfer-doors.json',JSON.stringify(report,null,2)+'\n')
