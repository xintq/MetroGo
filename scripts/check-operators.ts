#!/usr/bin/env bun
/** 用切换线路按钮换城，确认实际驾驶的线路、图形标志和开关始终一致。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { cities, byId, featured } from '../src/game/network.ts'
import { operatorName, operatorMark } from '../src/game/operators.ts'

const viewport={width:1440,height:890}
const browser=await chromium.launch({channel:'chrome',headless:true})
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
try {
  const page=await browser.newPage({viewport})
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('response',resp=>{if(resp.status()>=400)errors.push([resp.status(),resp.url()].join(' '))})
  await page.goto(site,{waitUntil:'networkidle',timeout:45000})
  const mark=page.locator('.topbar .route-select #operator-mark')
  const operators=Object.keys(cities) as (keyof typeof cities)[]
  for(const [width,height] of [[1440,890],[390,844],[568,320],[320,568]]) {
    await page.setViewportSize({width,height})
    const reports:string[]=[]
    for(const city of [...operators.slice(1),operators[0]]) {
      const expected=operatorMark(city)
      await page.locator('.topbar .route-select').click()
      const tab=page.locator(`button[data-city="${city}"]`)
      assert.equal(await tab.locator('img').getAttribute('src'),expected)
      await tab.click()
      await page.locator('[data-plan=apply]').click()
      await page.waitForFunction(url=>{
        const el=document.querySelector<HTMLImageElement>('.route-select img')
        return el && el.complete && el.naturalWidth>0 && el.getAttribute('src')===url
      },expected,{timeout:8500})
      assert.equal(await page.locator('#city-name').textContent(),operatorName(city))
      assert.equal(await page.locator('#line-badge').textContent(),byId[featured[city]].name)
      const bounds=await mark.boundingBox()
      assert(bounds && bounds.width>17 && bounds.height>17)
      const target=await mark.evaluate(el=>{
        const r=el.getBoundingClientRect()
        return document.elementFromPoint(r.x+r.width*.5,r.y+r.height*.5)?.closest('button')?.className
      })
      assert.equal(target,'route-select')
      reports.push(city+' '+Math.round(bounds.width)+'×'+Math.round(bounds.height))
    }
    console.log(`${width}×${height} 城市标志切换、尺寸与点击命中均已核对`,reports.join('，'))
  }
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
}
