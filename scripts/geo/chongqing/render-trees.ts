/** 用正在运行的 Vite 开发版离线投影原生立体树。发布版只读取静态 WebP。 */
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { mkdirSync,writeFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { cityCrowns } from '../../../src/world/chongqing-trees'

const output=process.argv[2]
assert(output,'指定空的输出目录，例如 bun scripts/geo/chongqing/render-trees.ts /tmp/cq-crowns')
const origin=process.env.METRO_DEV_ENDPOINT??'http://127.0.0.1:5192'
mkdirSync(output,{recursive:true})
const browser=await chromium.launch({channel:'chrome',headless:true})
const errors:string[]=[]
try{
  const page=await browser.newPage()
  page.on('pageerror',err=>errors.push(err.message))
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  await page.route('**/favicon.ico',req=>req.fulfill({status:204}))
  // 来自同一台开发服务器的空白页面。离线制图只用模块 URL，无需 Vite 热更新。
  await page.route('**/@vite/client',req=>req.fulfill({contentType:'text/javascript',body:'export const injectQuery = value => value'}))
  await page.goto(origin+'/world/people/LICENSE.md')
  await page.setContent('<canvas id="projection"></canvas>')
  const moduleUrl='/src/world/chongqing-trees.ts'
  const projections=await page.evaluate(async({moduleUrl,materialsUrl})=>{
    const code=await fetch(moduleUrl).then(r=>r.text())
    const dep=code.match(/from "(.*?three\.js\?v=[a-z0-9]+)"/)?.[1]
    if(!dep)throw Error('开发版 Three.js 模块不可用')
    const T=await import(dep)
    const {Materials}=await import(materialsUrl)
    const {cityTreeGeometry,cityTreeMaterial,cityCrowns}=await import(moduleUrl)
    const canvas=document.querySelector('canvas')!
    const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,preserveDrawingBuffer:true})
    renderer.setClearColor(0,0)
    const materials=new Materials()
    const mat=cityTreeMaterial(materials,false,false,true)
    const start=performance.now()
    while(['bough','crown','brush'].some(k=>!mat.uniforms[k].value.image?.width)){
      await new Promise(resolve=>requestAnimationFrame(resolve))
      if(performance.now()-start>15000)throw Error('未能加载全部枝叶')
    }
    const result:{name:string;url:string;coverage:number;touches:number;width:number;height:number}[]=[]
    for(const [kind,crown] of cityCrowns.entries()){
      const scene=new T.Scene()
      const geo=cityTreeGeometry(kind,1)
      geo.attributes.tree.setXYZW(0,0,0,0,10)
      geo.attributes.variation.setXYZW(0,0,1,.5,Number(kind===1))
      geo.instanceCount=1
      const object=new T.Mesh(geo,mat)
      object.frustumCulled=false
      scene.add(object)
      for(const suffix of ['','-cross','-top']){
        const top=suffix==='-top'
        const w=(top?crown.crown:crown.width)*10,h=top?w:10
        const camera=new T.OrthographicCamera(-w*.5,w*.5,top?h*.5:9.66,top?-h*.5:-.34,.1,65)
        if(top){
          camera.position.set(0,31,0)
          camera.up.set(0,0,-1)
        }else if(suffix==='-cross')camera.position.set(31,0,0)
        else camera.position.set(0,0,31)
        camera.lookAt(0,0,0)
        const height=Math.round(576/Math.max(1,w/h))
        const width=Math.round(height*w/h)
        renderer.setSize(width*2,height*2)
        renderer.render(scene,camera)
        if(renderer.getContext().getError()!==0)throw Error('正交投影着色器错误')
        const buffer=document.createElement('canvas')
        buffer.width=width
        buffer.height=height
        const ctx=buffer.getContext('2d')!
        ctx.drawImage(canvas,0,0,width,height)
        const rgba=ctx.getImageData(0,0,width,height).data
        let occupied=0,touches=0
        for(let i=3;i<rgba.length;i+=4){
          if(rgba[i]<80)continue
          occupied++
          const index=i>>2
          if(index%width===0 || index%width===width-1 || index<width || top && index>=width*(height-1))touches++
        }
        let url=''
        for(const q of [.94,.9,.85,.78,.7,.62]){
          url=buffer.toDataURL('image/webp',q)
          if(url.length*.75<199000)break
        }
        result.push({name:crown.name+suffix+'.webp',url,coverage:occupied/(height*width),touches,width,height})
      }
      geo.dispose()
    }
    renderer.dispose()
    materials.dispose()
    return result
  },{moduleUrl,materialsUrl:'/src/world/primitives.ts'})
  assert.deepEqual(errors,[])
  assert.equal(projections.length,cityCrowns.length*3)
  for(const {name,url,coverage,touches,width,height} of projections){
    assert(url.startsWith('data:image/webp;base64,'))
    const bytes=Buffer.from(url.split(',')[1],'base64')
    console.log(name,width,height,bytes.length,coverage.toFixed(3),'截边像素',touches)
    assert(coverage>.065 && coverage<.88 && !touches && bytes.length<199000,name)
  }
  for(const {name,url} of projections)writeFileSync(join(output,name),Buffer.from(url.split(',')[1],'base64'),{flag:'wx'})
}finally{
  await browser.close()
}
