#!/usr/bin/env bun
/** 用真实键盘事件切换视角，覆盖无实拍和有实拍的线路。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'

const browser=await chromium.launch({channel:'chrome',headless:true})
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const six=['cab','front','outside','carriage','platform','street']
try {
  for(const id of ['dl1','dl12']){
    const page=await browser.newPage({viewport:{width:1366,height:768}})
    const errors:string[]=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())})
    const fleet=new Fleet()
    fleet.assign(fullTrip(id))
    fleet.options.sound=false
    await page.addInitScript(([key,data])=>localStorage.setItem(key,data),[SAVE_KEY,fleet.serialize()])
    await page.goto(site,{waitUntil:'networkidle',timeout:45000})
    const view=page.locator('#game')
    for(const prefix of ['Digit','Numpad']){
      for(const [index,name] of six.entries()) {
        await page.keyboard.press(prefix+(index+1))
        await page.waitForFunction(mode=>document.getElementById('game')?.dataset.view===mode,name,{timeout:4200})
        const selected=page.locator('#camera-fan [aria-pressed=true]')
        assert.equal(await selected.getAttribute('data-camera'),name)
        assert.equal(await selected.getAttribute('aria-keyshortcuts'),String(index+1))
      }
    }
    await page.keyboard.press('Digit7')
    assert.equal(await view.getAttribute('data-view'),id==='dl12'?'film':'street')
    await page.keyboard.press('Digit1')
    await page.keyboard.press('KeyM')
    await page.keyboard.press('Digit3')
    assert.equal(await view.getAttribute('data-view'),'cab')
    await page.keyboard.press('KeyM')
    await page.keyboard.press('KeyC')
    assert.equal(await view.getAttribute('data-view'),'front')
    assert.deepEqual(errors,[])
    console.log(id,'主键盘、小键盘 1–6，实拍 7，线路图输入保护及 C 轮换均通过')
    await page.close()
  }
} finally {
  await browser.close()
}
