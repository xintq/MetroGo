#!/usr/bin/env bun
/** 用桌面和手机上实际可见的按钮，检查线路选择、环线换向、实拍和调度。 */
import { strict as assert } from 'node:assert'
import { chromium,type Locator,type Page } from 'playwright-core'
import { Fleet,SAVE_KEY } from '../src/game/fleet.ts'
import { byId } from '../src/game/network.ts'
import { rideFor } from '../src/game/recordings.ts'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
const failures:string[]=[]
async function hit(node:Locator) {
  return node.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.width>=12 && r.height>=12 &&
      document.elementFromPoint(r.left+r.width*.5,r.top+r.height*.5)?.closest('button')===el
  })
}
async function selectLine(page:Page,key:string) {
  await page.keyboard.press('m')
  const city=page.locator('button[data-city="'+byId[key].city+'"]')
  assert(await hit(city),key+' 城市按钮不可点击')
  await city.click()
  const target=page.locator('button[data-line="'+key+'"]')
  await target.waitFor({state:'attached'})
  for(let n=0;n<12 && !await hit(target);n++){
    const right=await target.evaluate(btn=>btn.getBoundingClientRect().left>btn.parentElement!.getBoundingClientRect().left)
    const scroll=page.locator('[data-plan="'+(right?'next':'previous')+'-lines"]')
    assert(await hit(scroll) && await scroll.isEnabled(),key+' 缺少可用翻页按钮')
    await scroll.click()
    await page.waitForTimeout(500)
  }
  assert(await hit(target),key+' 无法用选线按钮到达')
  await target.click()
  assert.equal(await target.getAttribute('aria-pressed'),'true')
  assert.equal(await page.locator('#stop-list [data-find]').count(),byId[key].stations.length)
  const apply=page.locator('[data-plan="apply"]')
  assert(await hit(apply),key+' 发车按钮被遮住')
  return apply
}

try{
  for(const [width,height] of [[1440,900],[390,844],[844,390],[320,568]]){
    const page=await client.newPage({viewport:{width,height}})
    page.setDefaultTimeout(15500)
    page.on('pageerror',err=>failures.push(err.message))
    page.on('console',message=>{if(message.type()==='error')failures.push(message.text())})
    page.on('response',resp=>{if(resp.status()>=400)failures.push(resp.status()+' '+resp.url())})
    const initial=new Fleet()
    initial.options.sound=false
    await page.addInitScript(([k,save])=>{
      if(!sessionStorage.getItem('prepared')){
        localStorage.setItem(k,save)
        sessionStorage.setItem('prepared','1')
      }
    },[SAVE_KEY,initial.serialize()])
    await page.goto(endpoint,{waitUntil:'networkidle',timeout:45000})
    const read=async()=>Fleet.restore(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY))
    for(const key of ['dl201','dl202','cq3b','cq6b','cqloop','cqbt']) {
      const apply=await selectLine(page,key)
      if(key==='cqloop'){
        assert.match(await page.locator('.list-head').innerText(),/内环.*天星桥/)
        await page.click('[data-plan="reverse"]')
        assert.match(await page.locator('.list-head').innerText(),/外环.*凤鸣山/)
      }
      if(key==='dl202')await page.check('#create-train')
      await apply.click()
      await page.waitForSelector('#panel',{state:'hidden'})
      await page.waitForFunction(name=>document.getElementById('line-badge')?.textContent===name,byId[key].name)
      const fleet=await read()
      assert.equal(fleet.active.line.id,key)
      if(key==='cqloop'){
        assert.match(await page.locator('#direction').innerText(),/外环/)
        assert.match(await page.locator('#map-title').textContent()??'',/外环一周/)
        assert.equal(fleet.active.next.name,'凤鸣山')
      }
      if(key==='dl202'){
        assert.equal(fleet.trains.length,4)
        assert(fleet.trains.some(t=>t.state.id==='DL20101'))
      }
      if(rideFor(fleet.active)){
        const film=page.locator('button[data-camera="film"]')
        assert(await hit(film),'实拍按钮被遮住')
      }
    }
    await page.keyboard.press('g')
    await page.click('[data-train="DL20101"] [data-fleet="drive"]')
    await page.waitForFunction(()=>document.querySelector('#train-id')?.textContent==='DL20101')
    await page.reload({waitUntil:'networkidle',timeout:45000})
    assert.equal((await read()).active.line.id,'dl201')
    assert.deepEqual(failures,[])
    console.log(width+'×'+height,'电车、空港线、东站段、内外环、璧铜线、接管和重载通过')
    await page.context().close()
  }
}finally {
  if(failures.length)console.error(failures.slice(0,4))
  await client.close()
}
