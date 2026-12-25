#!/usr/bin/env bun
/** 地形页的触摸、键盘、换向、试驾跳转和 238 个站次，均从实际网页测试。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import {lines} from '../src/game/network'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
const failures:string[]=[]
let visits=0
const links=new Set<string>()
try{
  const page=await client.newPage({viewport:{width:1366,height:856}})
  page.on('pageerror',e=>failures.push(e.message))
  page.on('response',resp=>{if(resp.status()>=400)failures.push(resp.url())})
  await page.goto(new URL('/world/bridges.html',endpoint).href)
  await page.click('[href="/world/station-relief.html"]')
  const ready=async()=>{
    await page.waitForSelector('#status[hidden]',{state:'attached',timeout:8500})
    assert.deepEqual(failures,[])
  }
  await ready()
  const checkLink=async(id:string,from:number)=>{
    const href=await page.locator('#drive').getAttribute('href')
    assert(href)
    const p=new URL(href,endpoint).searchParams
    assert.equal(p.get('practice'),'section')
    assert.equal(p.get('line'),id)
    assert.equal(p.get('from'),String(from))
    assert.equal(Math.abs(Number(p.get('to'))-from),1)
    links.add(href)
  }
  await checkLink('dl202',11)
  const pending=page.waitForEvent('download')
  await page.getByText('下载逐站核查表').click()
  const table=await pending
  assert.equal(table.suggestedFilename(),'四城露天站地形核查.csv')
  const csv=Buffer.from(await Bun.file(await table.path()).bytes())
  assert(csv.equals(await Bun.file('docs/station-relief/stations.csv').bytes()),'下载的逐站表与地图复核结果不一致')
  const rows=csv.toString().trim().split(/\r?\n/).slice(1)
  assert.equal(rows.length,476)
  for(const side of ['左侧','右侧'])assert.equal(rows.filter(row=>row.split(',')[7]===side).length,238)
  const sections=new Map<string,number>()
  for(const row of rows){
    const fields=row.split(',')
    const key=fields[2]+'/'+(Number(fields[3])-1)+'/'+fields[7]
    assert(!sections.has(key) && Number(fields[8])>0)
    sections.set(key,Number(fields[8]))
  }
  await table.delete()
  assert.equal(await page.innerText('#lateral'),'左侧 40 米')
  assert.equal(await page.innerText('#where'),'出站后 90 米')
  const foundation=await page.innerText('#foundation')
  assert.match(foundation,/首层 \+7\.1 米.*高出地面 0\.3 米/)
  const first=await page.innerText('#now')
  assert(parseFloat(first)>6 && parseFloat(first)<8)
  assert(Math.abs(parseFloat(await page.innerText('#was')))<1)
  await page.click('#reverse')
  assert.equal(await page.innerText('#lateral'),'右侧 40 米')
  assert.equal(await page.innerText('#where'),'进站前 90 米')
  assert.equal(await page.innerText('#foundation'),foundation)
  assert.equal(await page.innerText('#now'),first)
  await page.focus('#profile')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await page.innerText('#lateral'),'右侧 38 米')
  await page.click('[data-span="200"]')
  await page.uncheck('#original')
  await page.uncheck('#blocks')
  assert.equal(await page.innerText('#foundation'),'建筑已隐藏')
  await page.click('#center')
  assert.equal(await page.innerText('#where'),'站中心')
  await page.focus('#offset')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.innerText('#where'),'出站后 15 米')
  await page.reload()
  await ready()
  assert.equal(await page.innerText('#where'),'出站后 15 米')
  assert.equal(await page.innerText('#lateral'),'右侧 38 米')
  for(const city of ['dl','sy','qd','cq']){
    await page.click('[data-city="'+city+'"]')
    await ready()
    const active=lines.filter(l=>l.city===city && l.stations.some(stop=>stop.type!=='tunnel'))
    assert.equal(await page.locator('#line option').count(),active.length)
    for(const line of active){
      await page.selectOption('#line',line.id)
      await ready()
      assert.equal(await page.locator('#station option').count(),line.stations.filter(s=>s.type!=='tunnel').length)
      for(const [index,stop] of line.stations.entries()){
        if(stop.type==='tunnel')continue
        await page.selectOption('#station',String(index))
        await ready()
        await checkLink(line.id,index)
        const sectionCount=Number(await page.getAttribute('#offset','max'))+1
        for(const side of ['左侧','右侧']){
          const key=line.id+'/'+index+'/'+side
          assert.equal(sections.get(key),sectionCount,key+' 核查表和滑块的断面数不一致')
        }
        const original=await page.innerText('#now')
        assert(Number.isFinite(parseFloat(original)))
        if(index>0 && index<line.stations.length-1){
          await page.click('#reverse')
          await checkLink(line.id,index)
          assert.equal(await page.innerText('#now'),original)
        }else assert(await page.isDisabled('#reverse'))
        visits++
      }
    }
  }
  assert.equal(visits,238)
  assert.equal(links.size,446)
  // 站外 60.3 到 64.5 米的楼角曾整个落在原先 5 米间距的两点之间。
  await page.goto(new URL('/world/station-relief.html?line=dl202&station=4&offset=45&side=60',endpoint).href)
  await ready()
  await page.focus('#profile')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.innerText('#lateral'),'右侧 60.3 米')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.innerText('#lateral'),'右侧 62.4 米')
  assert.match(await page.innerText('#foundation'),/首层 \+5\.7 米.*高出地面 3\.2 米/)
  await page.click('#reverse')
  await page.reload()
  await ready()
  assert.equal(await page.innerText('#lateral'),'左侧 62.4 米')
  assert.equal(await page.innerText('#now'),'+2.5 米')
  await page.goto(new URL('/world/station-relief.html?line=dl201&station=2&offset=-45&span=200&side=-165',endpoint).href)
  await ready()
  assert.match(await page.innerText('#foundation'),/台上住宅首层 \+6\.2 米.*距地面/)
  await page.goto(new URL('/world/station-relief.html?line=dl202&station=12&offset=255&span=200&side=145',endpoint).href)
  await ready()
  assert.match(await page.innerText('#foundation'),/裙楼屋面 \+18\.5 米.*距地面/)
  await page.goto(new URL('/world/station-relief.html?line=cq3&station=18&offset=90&side=80',endpoint).href)
  await ready()
  const undercroft=await page.innerText('#foundation')
  assert.match(undercroft,/架空站房底部.*距地面.*柱位/)
  await page.click('#reverse')
  assert.equal(await page.innerText('#foundation'),undercroft)
  await page.setViewportSize({width:320,height:720})
  await page.evaluate(()=>document.fonts.ready)
  const reading=await page.locator('#foundation').boundingBox()
  assert(reading && reading.height<25 && reading.y+reading.height<=720,'窄屏柱位读数未完整显示')
  for(const width of [320,360,375,390,425,720,810,1024,1366]){
    await page.setViewportSize({width,height:820})
    await page.goto(new URL('/world/station-relief.html?line=sy3&station=1',endpoint).href)
    await ready()
    await page.evaluate(()=>document.fonts.ready)
    const issues=await page.evaluate(()=>{
      const sample=(selector:string)=>document.querySelector<HTMLElement>(selector)!
      const errors:string[]=[]
      if(document.documentElement.scrollWidth>innerWidth)errors.push('横向滚动')
      for(const selector of ['.legend','#cities','.toolbar','.travel-title','.readings']){
        const block=sample(selector)
        if(block.scrollWidth>block.clientWidth+1)errors.push(selector+' 溢出')
        const boxes=Array.from(block.children,e=>e.getBoundingClientRect())
        for(let i=0;i<boxes.length;i++)for(let j=0;j<i;j++){
          const a=boxes[i],b=boxes[j]
          if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 &&
             Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)errors.push(selector+' 控件重叠')
        }
      }
      return errors
    })
    assert.deepEqual(issues,[],width+' 像素 '+issues)
  }
  const mobile=await client.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true})
  await mobile.goto(new URL('/world/station-relief.html',endpoint).href)
  await mobile.waitForSelector('#status[hidden]',{state:'attached'})
  const canvas=await mobile.locator('#profile').boundingBox()
  assert(canvas)
  await mobile.touchscreen.tap(canvas.x+canvas.width*.8,canvas.y+canvas.height*.6)
  assert.match(await mobile.innerText('#lateral'),/^右侧/)
  await mobile.tap('#reverse')
  assert.match(await mobile.innerText('#lateral'),/^左侧/)
  await mobile.tap('#drive')
  await mobile.waitForSelector('#game[data-rendered][data-practice="section"]')
  assert.equal(new URL(mobile.url()).searchParams.get('to'),'10')
  await mobile.tap('[data-action="pause"]')
  await mobile.tap('.pause-links [data-nav="help"]')
  const popup=mobile.waitForEvent('popup')
  await mobile.getByRole('link',{name:'站旁地形'}).tap()
  const section=await popup
  await section.waitForSelector('#status[hidden]',{state:'attached'})
  assert.equal(await section.inputValue('#line'),'dl202')
  assert.equal(await section.inputValue('#station'),'11')
  assert.equal(new URL(section.url()).searchParams.get('dir'),'back')
  await section.close()
  assert.equal(new URL(mobile.url()).searchParams.get('to'),'10')
  console.log('站旁地形页',visits,'个站次，',links.size,'个不同方向入口，',rows.length,'行核查表，9 种窗口宽度及触屏试驾通过')
}finally{await client.close()}
