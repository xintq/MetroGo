#!/usr/bin/env bun
/** 逐站点击正式线路图和站外按钮，校验全景、照片、鸟瞰加载及返回驾驶时的车次。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import {gunzipSync} from 'node:zlib'
import {stationForLine,stationMouths,stationViaduct,type SurfaceSite} from '../src/world/overground'
import {groundCheck,watchGround,type Observer} from './geo/station_relief/browser'
import { lines, shortName } from '../src/game/network.ts'
import { areaOf, photoPeriod, alongViews, railImage } from '../src/world/street-data.ts'
import { streetImage } from '../src/world/street-projection.ts'
import {stationRoads,type RoadSurface} from '../src/world/station-roads'
import {stationTrams} from '../src/world/tram-paving'

/** 把离线全站路网拆回页面的逐层缓冲区。即使面数一致，路口顶点次序不同也会使
 * 接缝或桥栏引用错误的三角形。对每层核对位置、面索引、纹理和车道属性。 */
function signature(surface:RoadSurface,layer:{vertex:number;vertices:number;face:number;faces:number}){
  const {vertex,vertices,face,faces}=layer
  const fields=[
    new Float32Array(surface.xyz.slice(3*vertex,3*(vertex+vertices))),
    new Uint32Array(surface.indices.slice(3*face,3*(face+faces)).map(i=>i-vertex)),
    new Float32Array(surface.uv.slice(2*vertex,2*(vertex+vertices))),
    new Float32Array(surface.lanes.slice(4*vertex,4*(vertex+vertices))),
    Float32Array.from({length:vertices},(_,i)=>surface.coverage?.[vertex+i]??1),
  ]
  return fields.map(field=>{
    let sum=2166136261
    for(const value of new Uint8Array(field.buffer))sum=Math.imul(sum^value,16777619)
    return sum>>>0
  }).join('/')
}

const browser=await chromium.launch({channel:'chrome',headless:true})
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const errors:string[]=[]
const locations=new Set<number>()
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const report=process.argv.includes('--report')
const source=await (await fetch(site)).text()
const build=source.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
const checks:{line:string;station:string;site:number;vertices:number;walls:number;drawn:string[];detailed:string[];
  mouths:number;slopes:number;decks:number;fitted:number;roadFaces:number;verifiedLevels:number;tramFaces:number;
  entrances:number;guides:number;shared:number;banks:number;raisedHomes?:number;
  galleries:number;boreSegments:number;galleryPlants:number;groundFaces:number}[]=[]
let total=0,panoramas=0,photo=0,aerial=0,along=0,railViews=0,surface=0
try {
  for(const line of lines){
    if(requested.length && !requested.includes(line.id))continue
    const page=await browser.newPage({viewport:{width:1032,height:704}})
    await page.addInitScript(watchGround,{aerial:true})
    const assets=new Set<string>()
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{
      if(m.type()==='error' || /站区影像拼合失败|重庆补植层未能载入|Shader Error|CONTEXT_LOST/.test(m.text()))errors.push(m.text())
    })
    page.on('response',resp=>{
      if(resp.status()>=400)errors.push(resp.status()+' '+resp.url())
      else assets.add(new URL(resp.url()).pathname)
    })
    await page.goto(site,{waitUntil:'networkidle',timeout:45000})
    if(build)assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
    const startTrain=await page.locator('#train-id').textContent()
    await page.keyboard.press('m')
    await page.click(`button[data-city="${line.city}"]`)
    await page.click(`[data-line="${line.id}"]`)
    await page.click('[data-find="0"]')
    await page.click('[data-explore="0"]')
    const waitFor=async(mode:string,item:string)=>{
      await page.waitForSelector(`#neighborhood[data-mode="${mode}"]`,{timeout:8500})
      await page.waitForSelector('#street-status',{state:'hidden',timeout:8500})
      const start=Date.now()
      while(!assets.has(item) && Date.now()-start<5500)await page.waitForTimeout(60)
      assert.ok(assets.has(item),`${line.id} 加载失败 ${item}`)
      if(mode==='aerial' && line.stations[current].type!=='tunnel'){
        await page.waitForFunction(id=>document.documentElement.dataset.checkedRail===id,line.id,{timeout:8500})
        const response=await fetch(new URL(item,site))
        assert(response.ok)
        const area=JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()) as SurfaceSite
        const {tiles,rail}=stationForLine(area,line.id)
        const station=line.stations[current]
        const geometry=await page.evaluate(()=>(window as unknown as Observer).slopes)
        const label=line.id+' '+station.name
        assert(rail && geometry,label+' 没有读取到场景')
        const result=groundCheck(tiles)(geometry,label,true)
        const {mouths,slopes,decks,entrances,guides,banks,roadFaces,roadLevels,tramFaces}=geometry
        const arms=rail.adjacent?[rail,rail.adjacent]:[rail]
        const planned=arms.flatMap(arm=>stationMouths(arm,stationViaduct(arm,tiles)))
        const surfaceRows=new Set<string>()
        const pavement:RoadSurface={xyz:[],indices:[],lanes:[],uv:[]}
        const {elevated,ranges}=stationRoads(tiles,pavement)
        const portals=Object.values(tiles).flatMap(tile=>tile.stationPassages??[])
        const ramps=portals.filter(p=>p.mode==='ramp')
        const approachFaces=ramps.reduce((n,p)=>n+(p.seam!.length-2)*p.floor.length/6,0)
        let fitted=0
        for(const [key,tile] of Object.entries(tiles)){
          for(const row of tile.stationDecks?.flatMap(deck=>deck.rows)??[])surfaceRows.add(key+'/'+row)
          for(const row of tile.stationDeckLinks??[])surfaceRows.add(key+'/'+row)
          for(const layer of tile.stationPaving??[]){
            for(const [block,rows] of Object.entries(layer.rows??{})){
              for(const row of rows)surfaceRows.add(block+'/'+row)
              if(layer.sources)fitted+=rows.length
            }
          }
        }
        assert.equal(mouths,planned.length,label+' 隧道口数量不符')
        assert.equal(decks,surfaceRows.size,label+' 上跨道路没有完整装入站区')
        assert.equal(roadFaces,pavement.indices.length/3+elevated*2+approachFaces,label+' 道路实际提交的三角形数不符')
        for(const level of ranges){
          const expected=level.faces?signature(pavement,level):undefined
          assert.equal(roadLevels[level.index]??undefined,expected,label+' 第 '+level.index+' 层路面顶点或索引与离线结果不一致')
        }
        if(line.kind==='tram'){
          const tracks=stationTrams(tiles)
          assert(tracks.some(t=>t.line===line.id),label+' 缺少嵌轨铺装')
          const hasDeck=tracks.some(t=>t.open.length || t.platforms.some(p=>!p.mark))
          assert.equal(tramFaces>0,hasDeck,label+' 电车站台或引道没有显示')
        }
        assert.equal(entrances,portals.filter(p=>p.mode!=='guide').length,label+' 公路洞口实例数不符')
        assert.equal(guides,portals.filter(p=>p.mode==='guide').length,label+' 进洞导向标记数量不符')
        const shared=portals.filter(p=>p.sharedWith).length
        assert.equal(shared,portals.filter(p=>p.sharesWith).length,label+' 共用洞门缺少对应车道')
        assert.equal(banks,portals.filter(p=>p.bank).length,label+' 洞顶覆土缺失')
        const covers=portals.flatMap(p=>p.gallery?[p.gallery]:[])
        const boreSegments=Object.values(tiles).reduce((sum,t)=>sum+Object.keys(t.stationBores??{}).length,0)
        const galleryPlants=geometry.galleryPlants
        assert.equal(geometry.galleryFaces,covers.reduce((sum,c)=>sum+(c.rows.length/9-1)*56,0),label+' 贯通通道覆土缺面')
        // 每座引桥有一张与顶面对应的底板，两侧每段合计四个三角形。
        // 同一站区内另有贯通洞时，只多出左右衬砌和顶棚。
        const rampShells=ramps.reduce((sum,p)=>sum+4*p.floor.length/6,approachFaces)
        const galleryShells=covers.reduce((sum,c)=>sum+(c.last-c.first+2)*6,0)
        assert.equal(geometry.liningFaces,rampShells+galleryShells,label+' 洞内侧墙、顶板或引桥缺面')
        if(covers.length){
          assert.equal(boreSegments,64,label+' 河口两幅公路缺段')
          const routes=new Set(Object.values(tiles).flatMap(t=>Object.values(t.stationBores??{})))
          assert(!ramps.some(p=>routes.has(p.way)),label+' 洞内车道不应再叠放引桥')
          assert(galleryPlants>0,label+' 洞顶没有加载植被')
        }
        if(station.name==='土湾')assert.equal(slopes,2,label+' 两端洞口缺少护坡')
        if(station.name==='唐家沱')assert.equal(slopes,0,label+' 洞口不应覆盖楼基或道路')
        checks.push({line:line.id,station:station.name,site:areaOf(line,station).point,
          mouths,slopes,decks,fitted,roadFaces,verifiedLevels:roadLevels.filter(Boolean).length,tramFaces,entrances,
          guides:guides-shared,shared,banks,galleries:covers.length,boreSegments,galleryPlants,...result})
        surface++
      }
      await page.waitForTimeout(80)
      if(errors.length)throw Error(errors.slice(-3).join('\n'))
    }
    let current=0
    for(const [index,station] of line.stations.entries()){
      current=index
      await page.evaluate(()=>{
        delete document.documentElement.dataset.checkedRail
        delete (window as unknown as Observer).slopes
      })
      if(index>0)await page.click('[data-action="street-next"]')
      const area=areaOf(line,station)
      locations.add(area.point)
      const title=shortName(station.name)
      await page.waitForFunction(s=>document.getElementById('street-station')!.innerText.includes(s),title,{timeout:8000})
      const mode=area.pano?'street':'photo'
      const image=area.pano?streetImage(area.pano.id):`/world/station-photos/${area.point}.webp`
      const model=`/api/places/${area.point}.gz`
      const first=await page.locator('#neighborhood').getAttribute('data-mode')
      if(first==='aerial')await waitFor('aerial',model)
      else await waitFor(mode,image)
      await page.click('#street-mode')
      if(first==='aerial')await waitFor(mode,image)
      else await waitFor('aerial',model)
      const layer=`/api/parks/${area.point}.gz`
      assert.equal(assets.has(layer),line.city==='cq',line.id+' 站区植被层 '+area.point)
      if(area.pano)panoramas++
      else photo++
      aerial++
      total++
      assert.equal(await page.locator('#train-id').textContent(),startTrain)
    }
    const pictures=alongViews(line.id)
    assert.equal(await page.locator('#street-along').isVisible(),pictures.length>0)
    if(pictures.length){
      await page.click('#street-along')
      for(let step=0;step<pictures.length;step++){
        if(step>0)await page.click('[data-action="street-next"]')
        const index=(pictures.length-1+step)%pictures.length
        const camera=pictures[index]
        await page.waitForFunction(count=>document.querySelector('#street-info')!.textContent!.endsWith(count),
          `${index+1} / ${pictures.length}`,{timeout:8500})
        if('seconds' in camera){
          await waitFor('along-photo',railImage(camera))
          const caption=await page.locator('#street-info').innerText()
          assert(caption.includes(camera.subject) && caption.includes('侧窗实拍'))
          assert(await page.locator('#neighborhood .photo-credit').isHidden())
          railViews++
        }else{
          await waitFor('along',streetImage(camera.id))
          assert.ok((await page.locator('#street-info').innerText()).includes(photoPeriod(camera.date)))
          along++
        }
        assert.equal(await page.locator('#train-id').textContent(),startTrain)
      }
      await page.click('#street-along')
      await page.waitForSelector('#neighborhood:is([data-mode="street"],[data-mode="photo"],[data-mode="aerial"])')
      await page.locator('#street-mode').waitFor({state:'visible'})
      assert.equal(await page.locator('#street-along').getAttribute('aria-pressed'),'false')
    }
    console.log(line.id,line.stations.length,'站双视图和',pictures.length,'处沿线实景完成，累计',total,'个线路站点，去重',locations.size)
    await page.context().close()
  }
  if(!requested.length){
    assert.equal(total,844)
    assert.equal(locations.size,737)
    assert.equal(aerial,844)
    assert.equal(surface,238)
    assert.equal(along,62)
    assert.equal(railViews,5)
  }
  assert.deepEqual(errors,[])
  const stats={total,unique:locations.size,panoramas,photo,aerial,surface,along,railViews,
    mouths:checks.reduce((n,r)=>n+r.mouths,0),slopes:checks.reduce((n,r)=>n+r.slopes,0),
    decks:checks.reduce((n,r)=>n+r.decks,0),
    fitted:checks.reduce((n,r)=>n+r.fitted,0),roadFaces:checks.reduce((n,r)=>n+r.roadFaces,0),
    verifiedLevels:checks.reduce((n,r)=>n+r.verifiedLevels,0),
    tramFaces:checks.reduce((n,r)=>n+r.tramFaces,0),
    entrances:checks.reduce((n,r)=>n+r.entrances,0),guides:checks.reduce((n,r)=>n+r.guides,0),
    shared:checks.reduce((n,r)=>n+r.shared,0),
    banks:checks.reduce((n,r)=>n+r.banks,0),
    galleries:checks.reduce((n,r)=>n+r.galleries,0),boreSegments:checks.reduce((n,r)=>n+r.boreSegments,0),
    galleryPlants:checks.reduce((n,r)=>n+r.galleryPlants,0),
    groundFaces:checks.reduce((n,r)=>n+r.groundFaces,0),
    grids:checks.reduce((n,r)=>n+r.drawn.length,0),
    vertices:checks.reduce((n,r)=>n+r.vertices,0),walls:checks.reduce((n,r)=>n+r.walls,0)}
  if(!requested.length){
    assert.equal(stats.mouths,36,'34 处洞门，换乘站的两处各在另一条线另加载一次')
    const gardenViews=checks.filter(check=>[430,431,432].includes(check.site))
    assert.equal(gardenViews.length,3)
    for(const view of gardenViews){
      assert.equal(view.decks-view.fitted,21,view.station+' 沁园南北便道缺段')
      assert.equal(view.raisedHomes,10,view.station+' 沁园高处住宅缺失')
    }
    const spans=[[492,144],[493,371],[527,379],[553,48],[573,257],[619,252]]
    let expected=63
    for(const [site,segments] of spans){
      const entries=checks.filter(row=>row.site===site)
      assert.equal(entries.length,site===492 || site===493?2:1,site+' 缺少线路视角')
      for(const row of entries)assert.equal(row.decks-row.fitted,segments,row.station+' 站区桥面缺段')
      expected+=entries.length*segments
    }
    assert.equal(stats.decks,expected+stats.fitted,'换乘站各方向与全部桥面清单不一致')
    const unique=[...new Map(checks.map(s=>[s.site,s])).values()]
    assert.equal(unique.length,226)
    assert.equal(unique.reduce((n,s)=>n+s.galleries,0),3)
    assert.equal(unique.reduce((n,s)=>n+s.boreSegments,0),192)
    assert.equal(unique.reduce((n,s)=>n+s.entrances+s.shared+s.guides,0),430,'曾家岩四个专用洞口以外的站外公路隧道端点')
  }
  console.log('站点浏览器测试通过',JSON.stringify(stats))
  if(report){
    assert(!requested.length && build,'完整报告需在正式版核对所有线路')
    await Bun.write('docs/station-relief/aerial.json',JSON.stringify({build,...stats,checks},null,2)+'\n')
  }
}finally{await browser.close()}
