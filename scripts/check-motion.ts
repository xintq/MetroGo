#!/usr/bin/env bun
/** 行驶中多次切回车厢。在几处小范围内直接测量已绘制的亮度，只保留汇总数字。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip, type Trip } from '../src/game/network.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
const cases=[
  ['dl1',0,'clear'],['sy2',2,'clear'],['sy9',0,'clear'],['qd3',3,'clear'],['dl12',4,'rain'],
  ['dl12',4,'snow'],['dl201',4,'rain'],['dl202',6,'snow'],['cq2',8,'clear'],
] as const
const selected=process.argv.slice(2)
try{
  for(const [id,index,weather] of cases){
    if(selected.length && !selected.includes(id))continue
    const fleet=new Fleet()
    const route:Trip=fullTrip(id)
    fleet.assign(route)
    const train=fleet.active
    const station=train.stops[index]
    const start=station.distance+(train.stops[index+1].distance-station.distance)*.32
    Object.assign(train.state,{current:index,phase:'driving',position:start,speed:9,auto:true})
    fleet.setWeather(weather==='snow'?'winter':'summer',weather)
    fleet.options.camera='outside'
    fleet.options.sound=false
    const page=await client.newPage({viewport:{width:1280,height:800}})
    let position=start
    const errors:string[]=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        position=packet.trains.find(t=>t.id===packet.activeId)!.position
      })
    })
    await page.addInitScript(([key,data])=>localStorage.setItem(key,data),[SAVE_KEY,fleet.serialize()])
    await page.goto(endpoint,{waitUntil:'networkidle',timeout:45000})
    await page.waitForSelector('#game[data-rendered]')
    const inspect=async(label:string)=>{
      const result=await page.evaluate(async()=>{
        const canvas=document.querySelector<HTMLCanvasElement>('#world')!
        const gl=canvas.getContext('webgl2')!
        const points=[[.26,.51],[.5,.51],[.74,.51],[.5,.68],[.5,.36]]
        const readings=points.map(()=>[] as number[])
        const pixels=new Uint8Array(44*32*4)
        let empty=0,allBlack=0
        // 相同机位内逐帧对照。转头或切镜头时有正常的画面突变，另起一组读数。
        for(let i=0;i<32;i++){
          await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
          if(gl.isContextLost())throw Error('WebGL 上下文中断')
          let blackCount=0
          for(const [j,[u,v]] of points.entries()){
            const x=Math.floor(gl.drawingBufferWidth*u)-22
            const y=Math.floor(gl.drawingBufferHeight*v)-16
            gl.readPixels(x,y,44,32,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
            let sum=0,black=0
            for(let k=0;k<pixels.length;k+=4){
              const value=(pixels[k]*.2126+pixels[k+1]*.7152+pixels[k+2]*.0722)
              sum+=value
              if(value<6)black++
            }
            readings[j].push(sum/(44*32))
            if(black>44*32*.95)blackCount++
          }
          if(blackCount>=3)empty++
          if(blackCount===points.length)allBlack++
          if(gl.getError()!==gl.NO_ERROR)throw Error('读取画面时 WebGL 出错')
        }
        let darkPulses=0,peakDrop=0
        for(const row of readings)for(let i=1;i<row.length-1;i++){
          const drop=Math.min(row[i-1],row[i+1])-row[i]
          if(row[i]<8 && drop>65)darkPulses++
          peakDrop=Math.max(peakDrop,drop)
        }
        const samples=readings.flat()
        const low=Math.round(Math.min(...samples))
        const high=Math.round(Math.max(...samples))
        return {frames:readings[0].length,empty,allBlack,darkPulses,peakDrop:Math.round(peakDrop),low,high}
      })
      console.log(train.state.id,weather,label,JSON.stringify(result))
      assert(result.high>6 && result.high>result.low,id+' 取样点未检测到有效画面')
      assert.equal(result.empty,0,id+' 多处同时出现近黑画面')
      assert.equal(result.darkPulses,0,id+' 检测到瞬时黑块')
      assert.deepEqual(errors,[])
    }
    await inspect('车外')
    await page.keyboard.press('Digit4')
    await page.waitForSelector('#game[data-view="carriage"]')
    await inspect('车内')
    await page.mouse.move(640,245)
    await page.mouse.down()
    await page.mouse.move(991,260,{steps:10})
    await page.mouse.up()
    await inspect('侧窗')
    await page.keyboard.press('Digit1')
    await page.waitForSelector('#game[data-view="cab"]')
    await page.keyboard.press('Digit4')
    await page.waitForSelector('#game[data-view="carriage"]')
    await inspect('再次进入车厢')
    assert(position>start+10,id+' 未在行驶中取样')
    await page.context().close()
  }
}finally{
  await client.close()
}
