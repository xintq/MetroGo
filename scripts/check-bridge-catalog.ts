#!/usr/bin/env bun
/** 从试驾页进入核查表，核对浏览器实际显示的区间、差异放大图、试驾方向与下载内容。 */
import {strict as assert} from 'node:assert'
import {chromium,type Page} from 'playwright-core'
import {lines} from '../src/game/network'
import {Fleet,SAVE_KEY} from '../src/game/fleet'

const origin=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const clean=new Fleet()
clean.options.sound=false
const stored=clean.serialize()
const browser=await chromium.launch({channel:'chrome',headless:true})
const page=await browser.newPage({viewport:{width:1366,height:840},acceptDownloads:true})
const issues:string[]=[]
page.on('pageerror',err=>issues.push(err.message))
page.on('response',response=>{if(response.status()>=400)issues.push(response.url())})
await page.addInitScript(([name,game])=>{
  if(localStorage.getItem(name)===null)localStorage.setItem(name,game)
},[SAVE_KEY,stored])

async function inspectSize(view:Page,width:number,height:number){
  await view.setViewportSize({width,height})
  const bad=await view.evaluate(()=>{
    const errors=[]
    if(document.documentElement.scrollWidth>innerWidth)errors.push('横向溢出')
    for(const obj of document.querySelectorAll('summary, button, a, #near-marker, .identity, .arrow, .zoom, .direction, .range span, .stat, .parallel, .head-row, .head-row span')){
      const box=obj.getBoundingClientRect()
      if(!box.width)continue
      const clipped=box.left<-.25 || box.right>innerWidth+.25 || obj.scrollWidth>obj.clientWidth+1 && obj.clientWidth>0
      const small=obj.matches('button,a,#near-marker') && box.height<41
      if(clipped || small)errors.push((small?'小按钮 ':'内容截断 ')+obj.className+' '+obj.textContent?.slice(0,40)+' '+box.width)
    }
    return errors.slice(0,8)
  })
  assert.deepEqual(bad,[],width+'×'+height+' 布局 '+bad.join('，'))
}

try{
  await page.goto(new URL('world/bridges.html',origin).href)
  await page.locator('#rows li').first().waitFor()
  await page.locator('a[href="/world/bridge-audit.html"]').click()
  await page.waitForSelector('#catalog')
  assert.equal(await page.locator('.route').count(),lines.length)
  await page.locator('.route').evaluateAll(elements=>elements.forEach(element=>(element as HTMLDetailsElement).open=true))
  await page.waitForFunction(()=>document.querySelectorAll('.segments li').length===805)
  await page.locator('.complete').evaluateAll(elements=>elements.forEach(element=>(element as HTMLDetailsElement).open=true))
  const paths=await page.locator('.drive').evaluateAll(items=>items.map(item=>item.getAttribute('href')))
  const expected=[]
  for(const line of lines){
    for(let i=0;i<line.stations.length-1;i++){
      for(const [from,to] of [[i,i+1],[i+1,i]])expected.push('/?practice=section&line='+line.id+'&from='+from+'&to='+to)
    }
  }
  assert.deepEqual(paths,expected)
  const widths=[[320,568],[360,740],[390,844],[600,770],[630,710],[760,810],[768,980],[844,390],[980,810],[1280,800],[1440,920]]
  for(const [width,height] of widths)await inspectSize(page,width,height)
  const saved=page.waitForEvent('download')
  await page.locator('.download').click()
  const file=await saved
  assert.equal(file.suggestedFilename(),'四城高架区间明细.csv')
  const bytes=await Bun.file(await file.path()).bytes()
  assert(Buffer.from(bytes).equals(await Bun.file('docs/map-update/sections.csv').bytes()),'区间明细与当前核查结果不同')
  await file.delete()
  await page.locator('.about summary').click()
  const description=await page.locator('#edges').innerText()
  assert(description.includes('89 处桥头') && description.includes('11 个区间'))
  for(const width of [320,390,768,1280])await inspectSize(page,width,840)
  const tableDownload=page.waitForEvent('download')
  await page.locator('.bridge-download').click()
  const table=await tableDownload
  assert.equal(table.suggestedFilename(),'四城逐桥对照表.csv')
  const tableBytes=await Bun.file(await table.path()).bytes()
  assert(Buffer.from(tableBytes).equals(await Bun.file('docs/map-update/bridge-matches.csv').bytes()),'逐桥明细与当前核查结果不同')
  const rows=new TextDecoder().decode(tableBytes).trim().split(/\r?\n/).slice(1)
  assert.equal(rows.length,338)
  for(const direction of ['正向','返程'])assert.equal(rows.filter(row=>row.split(',')[2]===direction).length,169)
  await table.delete()
  await page.locator('.about summary').click()
  const counts=async()=>page.evaluate(()=>{
    const numbers=document.getElementById('count')!.textContent!.match(/\d+/g)!.map(Number)
    return [document.querySelectorAll('.route').length,numbers[1]]
  })
  for(const [i,city] of ['dl','sy','qd','cq'].entries()){
    const data=lines.filter(line=>line.city===city)
    await page.locator('#cities button').nth(i+1).click()
    assert.deepEqual(await counts(),[data.length,data.reduce((n,line)=>n+line.stations.length-1,0)])
  }
  await page.locator('#cities button').first().click()
  await page.locator('[data-filter=deck]').click()
  assert.deepEqual(await counts(),[25,233])
  await page.locator('[data-filter=diff]').click()
  assert.deepEqual(await counts(),[6,9])
  const differences=await page.locator('.zoom').evaluateAll(items=>items.map(item=>{
    const [start,end,meters]=item.querySelector('b')!.textContent!.replaceAll(',','').match(/\d+/g)!.map(Number)
    const labels=[...item.querySelectorAll('strong')].map(e=>e.textContent)
    return {start,end,meters,labels,marks:item.querySelectorAll('.highlight').length}
  }))
  assert.equal(differences.length,11)
  for(const group of differences){
    assert.equal(group.meters,group.end-group.start)
    assert.equal(group.marks,2)
    assert.equal(new Set(group.labels).size,2)
  }
  assert.equal(differences.reduce((sum,row)=>sum+row.meters,0),266)
  await page.reload()
  await page.waitForSelector('.zoom')
  assert.deepEqual(await counts(),[6,9])
  await page.locator('[data-filter=heads]').click()
  assert.deepEqual(await counts(),[17,43])
  assert((await page.locator('#count').innerText()).includes('89 处桥头'))
  assert(await page.locator('#head-guide').isVisible())
  // 用按原始节点顺序提取的逐桥表直接对照界面，独立核查上桥和下桥的方向。
  const expectedHeads:string[]=[]
  for(const row of rows){
    const [city,name,direction,,,start,end,left,right,shortStart,shortEnd]=row.split(',')
    if(Number(shortStart)>0)expectedHeads.push([city,name,direction,direction==='返程'?'下桥':'上桥',start,left,shortStart].join('/'))
    if(Number(shortEnd)>0)expectedHeads.push([city,name,direction,direction==='返程'?'上桥':'下桥',end,right,shortEnd].join('/'))
  }
  const heads=await page.locator('.head-row').evaluateAll(elements=>elements.map(node=>{
    const city=node.closest('.city-group')!.querySelector('h2')!.textContent
    const line=node.closest('.route')!.querySelector('.identity b')!.textContent
    const [a,,b]=[...node.closest('li')!.querySelectorAll('h3 span')].map(e=>e.textContent)
    const [label,action]=node.querySelector('b')!.textContent!.split(' · ')
    const direction=label==='往'+b?'正向':label==='往'+a?'返程':'方向错误'
    const values=[...node.querySelectorAll('span,strong')].map(e=>e.textContent!.replace(/\D/g,''))
    return [city,line,direction,action,...values].join('/')
  }))
  assert.equal(heads.length,89)
  assert.deepEqual(heads.sort(),expectedHeads.sort())
  const shortMeters=heads.reduce((sum,key)=>sum+Number(key.split('/').at(-1)),0)
  assert.equal(shortMeters,106)
  for(const [width,height] of widths)await inspectSize(page,width,height)
  await page.locator('#search').fill('大连 202 路 学苑广场')
  assert.deepEqual(await counts(),[1,1])
  assert.equal(await page.locator('.head-row').count(),3)
  await page.reload()
  await page.waitForSelector('.head-row')
  assert.equal(await page.locator('.head-row strong',{hasText:'短 4 米'}).count(),1)
  await page.locator('#search').fill('青岛 8 号线 胶东')
  assert.deepEqual(await counts(),[1,1])
  assert.equal(await page.locator('.head-row').count(),2)
  await page.locator('#search').fill('')
  await page.locator('[data-filter=review]').click()
  assert(!await page.locator('#head-guide').isVisible())
  assert.deepEqual(await counts(),[8,11])
  assert.equal(await page.locator('.segments .note').count(),11)
  const near=page.locator('#near')
  assert(await near.isVisible() && await near.isChecked())
  const label=await page.locator('#near-marker').innerText()
  assert(label.includes('前 137 米') && label.includes('从车站发车'))
  const preview=page.locator('.drive[href*="&inspect="]')
  assert.equal(await preview.count(),22)
  const markers=await preview.evaluateAll(buttons=>buttons.map(node=>({
    at:new URL((node as HTMLAnchorElement).href).searchParams.get('inspect'),
    caption:node.querySelector('small')?.textContent,
  })))
  for(const {at,caption} of markers)assert.equal(caption,'观察 '+Number(at).toLocaleString('zh-CN')+' 米处')
  const lianxin=page.locator('.route[data-line="dl13"]')
  assert.equal(await lianxin.locator('.positions').innerText(),'另选桥位')
  assert(!await lianxin.locator('.zoom').first().isVisible())
  await lianxin.locator('.complete summary').click()
  assert(await lianxin.locator('.zoom').first().isVisible())
  for(const [width,height] of widths)await inspectSize(page,width,height)
  await near.uncheck()
  assert.equal(await preview.count(),0)
  assert.equal(await page.locator('.drive small').count(),0)
  assert.equal(await page.locator('.drive').count(),22)
  await page.reload()
  await near.waitFor()
  assert(!await near.isChecked())
  await near.check()
  assert.equal(await preview.count(),22)
  await page.locator('#cities button').nth(1).click()
  assert.deepEqual(await counts(),[2,3])
  await page.locator('#cities button').nth(4).click()
  assert.deepEqual(await counts(),[6,8])
  await page.locator('#cities button').first().click()
  await page.locator('#search').fill('牛角沱')
  await page.locator('#reset').click()
  assert.deepEqual(await counts(),[39,805])
  await page.locator('#search').fill('3号线')
  assert.deepEqual(await counts(),[6,108])
  await page.locator('#search').fill('青岛地铁 11 号线')
  assert.deepEqual(await counts(),[1,20])
  await page.locator('#search').fill('大连 202 路 学苑广场')
  assert.deepEqual(await counts(),[1,2])
  await page.locator('#search').fill('大连 202 路')
  assert.deepEqual(await counts(),[1,18])
  await page.locator('#search').fill('学苑广场')
  assert.deepEqual(await counts(),[2,4])
  assert.deepEqual(await page.locator('.route').evaluateAll(rows=>rows.map(r=>r.getAttribute('data-line'))),['dl1','dl202'])
  await page.locator('#search').fill('学苑广场地铁站')
  assert.deepEqual(await counts(),[1,2])
  await page.locator('#search').fill('新溉大道')
  assert.deepEqual(await counts(),[1,1])
  assert((await page.locator('.observation').innerText()).includes('32,474'))
  await page.locator('#search').fill('龙凤溪出入段线')
  assert.deepEqual(await counts(),[1,1])
  await page.locator('.positions').click()
  await page.waitForSelector('#section-23 .beneath[open]')
  assert.equal(await page.locator('#line').inputValue(),'cq6')
  const section=page.locator('#section-23')
  assert((await section.innerText()).includes('龙凤溪出入段线'))
  for(const [width,height] of widths)await inspectSize(page,width,height)
  await page.locator('a[href="/world/bridge-audit.html"]').click()
  await page.locator('#search').fill('石河黄旗三十里堡')
  await page.locator('.drive').last().click()
  await page.waitForSelector('#game[data-rendered][data-practice="section"]')
  const url=new URL(page.url())
  assert.equal(url.searchParams.get('line'),'dl13')
  assert.equal(url.searchParams.get('from'),'8')
  assert.equal(url.searchParams.get('to'),'7')
  assert.equal(await page.evaluate(name=>localStorage.getItem(name),SAVE_KEY),stored)
  assert.deepEqual(issues,[])
  const summary={lines:lines.length,sections:paths.length/2,driveLinks:paths.length,detailWindows:differences.length,
    differentMeters:266,unconfirmed:11,widths:widths.map(([w])=>w),download:bytes.length,
    bridgeDownload:tableBytes.length,bridgeRows:rows.length,reviewLinks:22,heads:heads.length,shortMeters}
  if(process.argv.includes('--report'))await Bun.write('docs/map-update/catalog-browser.json',JSON.stringify(summary,null,2)+'\n')
  console.log(JSON.stringify(summary))
}finally{
  await browser.close()
}
