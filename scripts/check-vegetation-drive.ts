#!/usr/bin/env bun
/** 用正式服务逐线检查地图层、近景与远景 WebP、前方及车外视图。仅保存取样统计。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY,type Options} from '../src/game/fleet.ts'
import {fullTrip,lines} from '../src/game/network.ts'
import {Track} from '../src/world/track.ts'

type TestCase={id:string;meters:number;day?:Options['day'];season?:Options['season'];weather?:Options['weather'];low?:boolean}
const main:Record<string,number>={
  cq1:32592,cq2:4595,cq3:43620,cq3b:6318,cq4:26001,cq5:46642,cq6:52464,cq6b:778,
  cq9:9084,cq10:28132,cq15:17864,cq18:4998,cqgb:688,cqloop:35200,cqjt:12380,cqbt:11398,
}
assert.deepEqual(Object.keys(main).sort(),lines.filter(l=>l.city==='cq').map(l=>l.id).sort())
const cases:TestCase[]=[
  ...Object.entries(main).map(([id,meters])=>({id,meters})),
  {id:'cq2',meters:5465,low:true,day:'night',weather:'rain'},
  {id:'cq3',meters:23184,season:'winter',weather:'snow'},
  {id:'cqjt',meters:12617},
  {id:'cqjt',meters:15258,season:'autumn',day:'dusk',weather:'clouds'},
  {id:'dl12',meters:21500},{id:'sy3',meters:7408},{id:'qd11',meters:31136},
]
const selected=process.argv.slice(2)
const url=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
const loaded=new Set<string>()
let checked=0
try{
  for(const entry of cases){
    const {id,meters}=entry
    if(selected.length && !selected.includes(id))continue
    const f=new Fleet()
    f.assign(fullTrip(id))
    const train=f.active
    const track=new Track(train)
    assert.notEqual(track.environment(meters),'tunnel',id+' 露天取样点不可用')
    const current=train.stops.reduce((prev,stop,i)=>stop.distance<=meters?i:prev,0)
    train.crowdSeed=521
    Object.assign(train.state,{current,position:meters,phase:'driving',speed:14,auto:true,held:true})
    f.setWeather(entry.season??'summer',entry.weather??'clear')
    Object.assign(f.options,{motion:false,sound:false,mapFolded:true,camera:'front',quality:entry.low?'low':'high',day:entry.day??'sun'})
    const page=await client.newPage({viewport:{width:1216,height:798}})
    const errors:string[]=[]
    const files=new Set<string>(),layers=new Set<string>()
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{
      if(message.type()==='error' || /未能载入|加载失败|WebGL: INVALID|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
    })
    page.on('response',response=>{
      const name=new URL(response.url()).pathname
      if(response.status()>=400)errors.push(name+' '+response.status())
      if(name.startsWith('/world/foliage/'))files.add(name.split('/').at(-1)!)
      if(name.startsWith('/api/parks/'))layers.add(name)
    })
    try{
      await page.addInitScript(([key,data])=>localStorage.setItem(key,data),[SAVE_KEY,f.serialize()])
      await page.goto(url,{waitUntil:'networkidle',timeout:45000})
      await page.waitForSelector('#game[data-rendered][data-view="front"]')
      await page.waitForTimeout(1000)
      const sample=()=>page.evaluate(async()=>{
        const gl=document.querySelector<HTMLCanvasElement>('#world')!.getContext('webgl2')!
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
        const width=gl.drawingBufferWidth,height=gl.drawingBufferHeight
        const pixels=new Uint8Array(width*height*4)
        gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
        let peak=0,base=255,green=0,total=0
        for(let i=0;i<pixels.length;i+=28){
          const r=pixels[i],g=pixels[i+1],b=pixels[i+2]
          const light=.21*r+.72*g+.07*b
          peak=Math.max(peak,light)
          base=Math.min(base,light)
          if(g>r*1.09 && g>b*1.13 && g>25)green++
          total++
        }
        return {error:gl.getError(),range:Math.round(peak-base),greenPercent:+(100*green/total).toFixed(2)}
      })
      const front=await sample()
      await page.keyboard.press('Digit3')
      await page.waitForSelector('#game[data-view="outside"]')
      await page.waitForTimeout(730)
      const outside=await sample()
      for(const obs of [front,outside]){
        assert.equal(obs.error,0)
        assert(obs.range>24,id+' 场景亮度范围异常')
      }
      const local=[...files].filter(n=>n.startsWith('cq-'))
      if(train.line.city==='cq'){
        assert.deepEqual([...layers],['/api/parks/'+id+'.gz'])
        assert.equal(files.size,local.length)
        assert(local.some(value=>value.endsWith('-top.webp')),id+' 缺少俯视投影')
        assert(local.some(value=>value.endsWith('-cross.webp')),id+' 缺少侧投影')
        if(id==='cq2'){
          for(const asset of ['cq-bough.webp','cq-crown.webp','cq-understory.webp'])assert(files.has(asset))
          if(!entry.weather)assert(front.greenPercent>4)
        }
        for(const file of local)loaded.add(file)
      }else{
        assert.equal(layers.size,0)
        assert.equal(local.length,0)
        if(id==='dl12')assert([...files].some(key=>key.startsWith('pine-')))
      }
      console.log(id,meters,f.options.day,f.options.weather,local.length,JSON.stringify({front,outside}))
      assert.deepEqual(errors,[])
      checked++
    }finally{await page.context().close()}
  }
  if(!selected.length){
    assert.equal(loaded.size,21)
    assert.equal(checked,cases.length)
  }
  console.log('车外和前方场景通过',checked,'组，重庆枝叶和投影',loaded.size,'份')
}finally{await client.close()}
