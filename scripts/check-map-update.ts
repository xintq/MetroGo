#!/usr/bin/env bun
/** 通过本地网页的驾驶指南和试驾清单核对四城所有区间，实际开车检查新入口和存档隔离。 */
import {strict as assert} from 'node:assert'
import {chromium,type Page} from 'playwright-core'
import type {Mesh,Scene} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet.ts'
import {lines,fullTrip} from '../src/game/network.ts'
import {practiceFleet,type PracticeMode} from '../src/game/practice.ts'
import type {CarState,UpdatePacket} from '../src/game/protocol.ts'
import {areaOf} from '../src/world/street-data.ts'
import type {GeoTile} from '../src/world/street-projection.ts'
import {gunzipSync} from 'node:zlib'
import {Track} from '../src/world/track.ts'
import {dalianCrossings} from '../src/world/short-bridges.ts'

const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
interface Frame {tag:number;visible:boolean;bounds:number[]}
interface Scope extends Window {
  __THREE_DEVTOOLS__:EventTarget
  projection?:(vertices:number[][])=>{labels:Frame[];corners:number[][]}
}
function hook([key,save]:string[]){
  if(!localStorage.getItem(key))localStorage.setItem(key,save)
  const host=window as unknown as Scope
  const events=host.__THREE_DEVTOOLS__=new EventTarget()
  events.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const render=scene.onAfterRender
    scene.onAfterRender=function(renderer,scene,camera,...args){
      render.call(this,renderer,scene,camera,...args)
      if(renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      host.projection=vertices=>{
        const {width,height}=renderer.domElement.getBoundingClientRect()
        const labels:Frame[]=[]
        const scale=camera.projectionMatrix.elements[5]*height*.5
        scene.traverse(obj=>{
          if(!(obj as Mesh).isMesh || (obj.renderOrder!==9 && obj.renderOrder!==10))return
          const depth=-obj.position.clone().applyMatrix4(camera.matrixWorldInverse).z
          const p=obj.position.clone().project(camera)
          const x=(p.x+1)*width*.5,y=(1-p.y)*height*.5
          const w=obj.scale.x*scale/depth*.5,h=obj.scale.y*scale/depth*.5
          labels.push({tag:obj.renderOrder,visible:obj.visible,bounds:[x-w,y-h,x+w,y+h]})
        })
        const corners=vertices.map(([x,y,z])=>{
          const p=camera.position.clone().set(x,y,z).project(camera)
          return [(p.x+1)*width*.5,(1-p.y)*height*.5]
        })
        return {labels,corners}
      }
    }
  })
}

async function checkSites(page:Page,original:Fleet){
  for(const name of ['beijiushui-map','tianlilu','shapingba','zaoshanlu'] as const){
    const train=practiceFleet(name,original.options).active
    const point=areaOf(train.line,train.current).point
    const response=await fetch(new URL('/api/places/'+point+'.gz',site))
    assert(response.ok)
    const geo=JSON.parse(gunzipSync(await response.bytes()).toString()) as {
      tiles:Record<string,GeoTile>;exits:[string,number,number,number][]
    }
    const vertices:number[][]=geo.exits.map(([,x,y,z])=>[x,y+3.89,z])
    const halls:number[]=[]
    for(const tile of Object.values(geo.tiles)){
      for(const [index,[osm,kind]] of Object.entries(tile.surveyed??{})){
        if(kind!=='transportation')continue
        halls.push(osm)
        const row=tile.b[Number(index)]
        const floor=tile.footings![2*Number(index)+1]*.01+.2
        for(let i=2;i<row.length;i+=2){
          for(const y of [floor+row[1],row[0]])vertices.push([row[i],y,row[i+1]])
        }
      }
    }
    if(name==='beijiushui-map')assert.deepEqual(halls.sort(),[1595601642,1595601643])
    await page.goto(site+'?practice='+name,{waitUntil:'domcontentloaded'})
    const ready=async()=>{
      await page.waitForSelector('#neighborhood[data-mode="aerial"]')
      await page.waitForSelector('#street-status',{state:'hidden'})
      await page.waitForFunction(()=>!!(window as unknown as Scope).projection)
    }
    await ready()
    for(const [width,height] of [[1240,822],[390,844],[320,568],[844,390],[768,980],[1366,856]]){
      await page.setViewportSize({width,height})
      await page.waitForTimeout(300)
      const problems=await page.evaluate(({vertices,exits})=>{
        const canvas=document.querySelector('#world')!.getBoundingClientRect()
        const result=(window as unknown as Scope).projection!(vertices)
        const boxes=['.street-box','.land-credit','#trip-map'].map(selector=>{
          const r=document.querySelector(selector)!.getBoundingClientRect()
          return [r.left,r.top,r.right,r.bottom]
        }).filter(([x,y,r,b])=>r>x && b>y)
        const overlap=([x,y,r,b]:number[])=>boxes.some(([u,v,s,t])=>x<s && y<t && u<r && v<b)
        const failed:string[]=[]
        if(result.labels.length!==exits+1)failed.push('标记数量不同')
        for(const pin of result.labels){
          const [x,y,r,b]=pin.bounds
          if(!pin.visible || overlap(pin.bounds) || x<0 || y<0 || r>canvas.width+.5 || b>canvas.height+.5)failed.push('站名或出口遮挡 '+pin.tag)
          boxes.push(pin.bounds)
        }
        for(const [x,y] of result.corners){
          if(x<0 || y<0 || x>canvas.width || y>canvas.height || overlap([x-1,y-1,x+1,y+1]))failed.push('建筑或出口坐标被遮挡 '+Math.round(x)+','+Math.round(y))
        }
        return failed
      },{vertices,exits:geo.exits.length})
      assert.deepEqual(problems,[],name+' '+width+'×'+height+' '+problems.join(' '))
    }
    await page.locator('#street-mode').click()
    await page.waitForSelector('#neighborhood:is([data-mode="street"],[data-mode="photo"])')
    await page.waitForSelector('#street-status',{state:'hidden'})
    await page.locator('#street-mode').click()
    await ready()
    await page.keyboard.press('Digit1')
    await page.waitForSelector('#game[data-view="cab"]')
    await page.keyboard.press('a')
    await page.waitForSelector('[data-action="auto"][aria-pressed="true"]')
    await page.waitForFunction(()=>Number(document.querySelector('#speed')?.textContent)>0,undefined,{timeout:8500})
    console.log(name,'6 种尺寸，实拍、鸟瞰和驾驶室互切，自动发车通过')
  }
}

async function list(page:Page){
  await page.goto(site,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('#game[data-rendered]')
  await page.locator('[data-action="pause"]').click()
  await page.locator('.pause-links [data-nav="help"]').click()
  await page.locator('a[href="/world/bridges.html"]').click()
  await page.waitForSelector('#rows li')
  for(const [width,height] of [[320,568],[390,844],[768,980],[844,390],[1280,800]]){
    await page.setViewportSize({width,height})
    const defects=await page.evaluate(()=>{
      const body=document.documentElement
      const clipped=[...document.querySelectorAll('li,.picker,.toggle,a,button,select,input')].filter(el=>{
        const box=el.getBoundingClientRect()
        return box.width && (box.left<-.25 || box.right>innerWidth+.25 || (el.classList.contains('drive') && box.height<41))
      })
      return [body.scrollWidth>innerWidth,clipped.length]
    })
    assert.deepEqual(defects,[false,0],width+' 试驾页有溢出或按钮过小')
  }
  let checked=0,previews=0,passes=0,crossRail=0,water=0
  const source=await fetch(new URL('/api/bridge-guide.json',site))
  assert(source.ok)
  interface SectionLinks {
    portions:[number,number][]
    returnTrip?:{portions:[number,number][]}
    under:{from:number;to:number}[]
    sights?:{name:string;kind:string;at:number}[]
  }
  const catalog=await source.json() as {lines:{id:string;sections:SectionLinks[]}[]}
  let city='',separate=0
  for(const line of lines){
    const tabs=page.locator('#cities button')
    if(city!==line.city){
      await tabs.filter({has:page.locator('img[src$="/'+line.city+'.png"]')}).click()
      city=line.city
    }
    await page.locator('#line').selectOption(line.id)
    const list=catalog.lines.find(item=>item.id===line.id)!
    const expected=list.sections.flatMap((section,i)=>{
      const returns=section.returnTrip?.portions??section.portions
      return [...section.portions.map(([a])=>[i,i+1,a]),...returns.map(([,b])=>[i+1,i,b-1])]
    })
    const buttons=await page.locator('.bridge-views a').evaluateAll(nodes=>nodes.map(node=>(node as HTMLAnchorElement).href))
    assert.equal(buttons.length,expected.length)
    for(const [i,link] of buttons.entries()){
      const params=new URL(link).searchParams
      assert.equal(params.get('line'),line.id)
      assert.equal(params.get('practice'),'section')
      const actual=['from','to','bridge'].map(field=>Number(params.get(field)))
      const index=expected.findIndex(row=>row.every((n,k)=>n===actual[k]))
      assert(index>=0,line.id+' 未预期或重复的试驾入口 '+i+' '+actual)
      expected.splice(index,1)
      previews++
    }
    assert.equal(expected.length,0)
    assert.equal(await page.locator('#rows .direction').count(),2*list.sections.filter(s=>s.returnTrip).length)
    const passesHere=list.sections.flatMap((section,i)=>section.under.flatMap(({from,to})=>[[i+1,i,to],[i,i+1,from]]))
    const under=await page.locator('.crossing-views a').evaluateAll(nodes=>nodes.map(node=>(node as HTMLAnchorElement).href))
    assert.equal(under.length,passesHere.length)
    for(const [i,link] of under.entries()){
      const params=new URL(link).searchParams
      assert.equal(params.get('line'),line.id)
      assert.equal(params.get('practice'),'section')
      assert.deepEqual(['from','to','under'].map(field=>Number(params.get(field))),passesHere[i])
      passes++
    }
    const markers=list.sections.flatMap((section,i)=>(section.sights??[]).flatMap(({kind,at})=>
      [[i+1,i,at,kind],[i,i+1,at,kind]]))
    const overlook=await page.locator('.lookout-views a').evaluateAll(nodes=>nodes.map(node=>(node as HTMLAnchorElement).href))
    assert.equal(overlook.length,markers.length)
    for(const [i,link] of overlook.entries()){
      const params=new URL(link).searchParams
      const [from,to,at,kind]=markers[i]
      const field=kind==='跨铁路'?'over':'bridge'
      assert.equal(params.get('line'),line.id)
      assert.equal(params.get('practice'),'section')
      assert.deepEqual(['from','to',field].map(key=>Number(params.get(key))),[from,to,at])
      if(field==='over')crossRail++
      else if(kind==='分幅高架')separate++
      else water++
    }
    const links=await page.locator('.actions a').evaluateAll(nodes=>nodes.map(node=>(node as HTMLAnchorElement).href))
    assert.equal(links.length,2*(line.stations.length-1))
    for(const [i,link] of links.entries()){
      const params=new URL(link).searchParams
      const origin=Math.floor(i/2)
      assert.equal(params.get('practice'),'section')
      assert.equal(params.get('line'),line.id)
      assert.equal(Number(params.get('from')),origin+1-i%2)
      assert.equal(Number(params.get('to')),origin+i%2)
      checked++
    }
  }
  assert.equal(checked,1610)
  assert.deepEqual([previews,passes,crossRail,water,separate],[663,136,28,128,10])
  await page.getByRole('button',{name:'重庆'}).click()
  await page.locator('#line').selectOption('cqloop')
  await page.locator('#station').fill('鹅公岩')
  assert.equal(await page.locator('#rows li').count(),1)
  assert.equal(await page.locator('.chainage[open] .lookout-views a').count(),2)
  await page.getByRole('button',{name:'青岛'}).click()
  await page.locator('#line').selectOption('qd8')
  await page.locator('#station').fill('大沽河')
  assert.equal(await page.locator('.chainage[open] .lookout-views a').count(),2)
  await page.getByRole('button',{name:'大连'}).click()
  await page.locator('#under').check()
  assert.equal(await page.locator('#rows li').count(),5)
  await page.locator('#station').fill('河口湾大桥')
  assert.equal(await page.locator('#rows li').count(),1)
  assert.equal(await page.locator('.beneath[open] .crossing-views a').count(),2)
  await page.locator('#station').fill('')
  await page.locator('#bridges').check()
  assert.equal(await page.locator('#under').isChecked(),false)
  // 6 座桥分布在 5 个区间，黑石礁至学苑广场含一长一短两座。
  assert.equal(await page.locator('#rows li').count(),5)
  await page.locator('#station').fill('学苑广场')
  assert.equal(await page.locator('#rows li').count(),2)
  await page.locator('.chainage summary').first().click()
  assert((await page.locator('.chainage').first().innerText()).includes('834 米'))
  await page.locator('.actions .drive').nth(1).click()
  await page.waitForSelector('#game[data-rendered][data-practice="section"]')
  console.log('四城 39 条线路及支段，805 个区间，试驾、看桥、下穿、跨铁路、跨水、分幅高架入口和筛选跳转通过',
    {checked,previews,passes,crossRail,water,separate})
}

const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1240,height:822}})
  page.setDefaultTimeout(17500)
  const original=new Fleet()
  original.assign(fullTrip('sy1'))
  original.options.sound=false
  const issues:string[]=[]
  await page.addInitScript(hook,[SAVE_KEY,original.serialize()])
  let active:CarState|undefined
  let events:string[]=[]
  page.on('console',m=>{if(m.type()==='error'||/Shader Error|CONTEXT_LOST/.test(m.text()))issues.push(m.text())})
  page.on('pageerror',err=>issues.push(err.message))
  page.on('response',resp=>{if(resp.status()>=400)issues.push(resp.status()+' '+resp.url())})
  page.on('websocket',socket=>{
    if(!socket.url().endsWith('/simulation'))return
    events=[]
    socket.on('framereceived',frame=>{
      const packet=JSON.parse(String(frame.payload)) as UpdatePacket
      active=packet.trains.find(s=>s.id===packet.activeId)
      assert(active)
      if(active.speed>0 && (active.opening || active.door>0))issues.push('车门联锁异常')
      events.push(...packet.events.map(([,event])=>event))
    })
  })
  const read=()=>page.evaluate(k=>localStorage.getItem(k),SAVE_KEY)
  const liveTrain=():CarState|undefined=>active
  await list(page)
  await page.waitForTimeout(410)
  assert.equal(active?.trip.lineId,'dl202')
  assert.equal(active?.trip.from,10)
  assert.equal(active?.trip.to,11)
  const saved=await read()
  assert.equal(Fleet.restore(saved).activeId,original.activeId)
  await page.keyboard.press('p')
  await page.locator('#panel a[href*="practice=section"]').click()
  await page.waitForSelector('#game[data-rendered][data-practice="section"]')
  await page.keyboard.press('p')
  await page.locator('#panel a[href^="/world/bridges"]').click()
  await page.waitForSelector('#rows li')
  assert.equal(await page.locator('#line').inputValue(),'dl202')
  await page.locator('#line').selectOption('dl13')
  await page.locator('#station').fill('石河黄旗')
  await page.locator('.chainage').filter({hasText:'钓五线'}).locator('summary').click()
  for(const [width,height] of [[320,568],[844,390],[1280,800]]){
    await page.setViewportSize({width,height})
    const defects=await page.evaluate(()=>[...document.querySelectorAll('.chainage[open] .preview')].some(item=>{
      const bounds=item.getBoundingClientRect()
      return bounds.left<0 || bounds.right>innerWidth+1 || bounds.height<42
    }) || document.documentElement.scrollWidth>innerWidth)
    assert(!defects,'看桥入口尺寸异常 '+width)
  }
  const quickLinks=await page.locator('.chainage[open] .bridge-stop').filter({hasText:/钓五线|连鑫路/})
    .locator('a').evaluateAll(nodes=>nodes.map(n=>(n as HTMLAnchorElement).href))
  assert.equal(quickLinks.length,4)
  for(const link of quickLinks){
    const params=new URL(link).searchParams
    const from=Number(params.get('from')),to=Number(params.get('to'))
    const location=Number(params.get('bridge'))
    const crossing=dalianCrossings.find(s=>s.from<=location && s.to>location)!
    const reference=practiceFleet('section',original.options,{lineId:'dl13',from,to,skip:[]},location)
    const track=new Track(reference.active)
    await page.goto(link,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-practice="section"][data-view="outside"][data-rendered]')
    await page.keyboard.press('t')
    await page.keyboard.press('t')
    let seen=false
    const limit=Date.now()+26000
    while(Date.now()<limit){
      const current=liveTrain()
      if(current?.trip.lineId==='dl13' && current.trip.from===from){
        const point=track.chainage(current.position)
        if(point>=crossing.from && point<crossing.to)seen=true
        if(seen && (to>from?point>crossing.to:point<crossing.from))break
      }
      await page.waitForTimeout(24)
    }
    const last=liveTrain()
    assert(seen && last && track.environment(last.position)==='ground',crossing.road+' 没有驶过整座短桥')
    await page.keyboard.press('6')
    await page.locator('#street-along').click()
    await page.waitForSelector('#neighborhood[data-mode="along"]')
    await page.waitForSelector('#street-status',{state:'hidden'})
    assert.equal(await page.locator('#street-station').textContent(),'钓五线')
    await page.keyboard.press('3')
    await page.waitForSelector('#game[data-view="outside"]')
    assert.equal(await read(),saved)
    console.log(crossing.road,from,to,'从桥前驶至桥后、沿线全景、原车次隔离通过')
  }
  await checkSites(page,original)
  for(const mode of ['beijiushui','heishijiao','heishijiao-return','xueyuan','xueyuan-return'] as PracticeMode[]){
    const scene=practiceFleet(mode,original.options).active
    await page.goto(site+'?practice='+mode,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-view="front"][data-rendered]')
    await page.keyboard.press('Digit3')
    await page.waitForSelector('#game[data-view="outside"]')
    for(let i=0;i<3;i++)await page.keyboard.press('t')
    await page.waitForFunction(()=>document.querySelector('#rate')!.textContent?.includes('8'))
    const deadline=Date.now()+52000
    while(!events.includes('shut') && Date.now()<deadline)await page.waitForTimeout(100)
    assert(events.includes('board') && events.includes('shut'),mode+' 未完成停站')
    assert.equal(active?.trip.lineId,scene.line.id)
    assert.equal(active?.current,scene.state.current+1)
    assert.equal(await read(),saved)
    console.log(mode,scene.next.name,'到站、开关门、存档隔离通过')
  }
  await page.keyboard.press('p')
  await page.locator('#panel a[href="/"]').click()
  await page.waitForSelector('#game[data-rendered]:not([data-practice])')
  assert.equal(await page.locator('#train-id').innerText(),original.activeId)
  assert.deepEqual(issues,[])
  console.log('返回原车次',original.activeId,'通过')
}finally{await browser.close()}
