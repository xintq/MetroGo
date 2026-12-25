#!/usr/bin/env bun
/** 进入或离开隧道前，从真实驾驶位向洞门及其后方发出可见性查询。
 * 复用本帧的深度缓冲区，不改颜色和深度，也不在游戏里添加任何辅助模型。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import type {Mesh,PerspectiveCamera,Scene} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip,lines,type Line} from '../src/game/network'
import type {StreetPlan} from '../src/world/road-plan'
import {Track} from '../src/world/track'

type Result={passed:boolean[];error:number;frames:number;tiles:Record<string,number[]>;position:number}
interface WatchWindow extends Window {
  __THREE_DEVTOOLS__:EventTarget
  check?:Result
}

function watch({key,save,line,targets}:{key:string;save:string;line:string;targets:number[][]}){
  localStorage.setItem(key,save)
  const host=window as unknown as WatchWindow
  const hooks=host.__THREE_DEVTOOLS__=new EventTarget()
  function issue(gl:WebGL2RenderingContext,view:PerspectiveCamera){
    const program=gl.createProgram()!
    for(const [kind,source] of [
      [gl.VERTEX_SHADER,'#version 300 es\nuniform vec3 sampleAt;void main(){gl_Position=vec4(sampleAt,1.);gl_PointSize=2.;}'],
      [gl.FRAGMENT_SHADER,'#version 300 es\nprecision highp float;out vec4 color;void main(){color=vec4(0.);}'],
    ] as const){
      const shader=gl.createShader(kind)!
      gl.shaderSource(shader,source)
      gl.compileShader(shader)
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(String(gl.getShaderInfoLog(shader)))
      gl.attachShader(program,shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(String(gl.getProgramInfoLog(program)))
    const prior=gl.getParameter(gl.CURRENT_PROGRAM)
    const color=gl.getParameter(gl.COLOR_WRITEMASK)
    const write=gl.getParameter(gl.DEPTH_WRITEMASK)
    const enabled=gl.isEnabled(gl.DEPTH_TEST)
    const operation=gl.getParameter(gl.DEPTH_FUNC)
    const ref=gl.getUniformLocation(program,'sampleAt')
    const queries:WebGLQuery[]=[]
    function test(x:number,y:number,z:number){
      const query=gl.createQuery()!
      gl.uniform3f(ref,x,y,z)
      gl.beginQuery(gl.ANY_SAMPLES_PASSED,query)
      gl.drawArrays(gl.POINTS,0,1)
      gl.endQuery(gl.ANY_SAMPLES_PASSED)
      queries.push(query)
    }
    gl.useProgram(program)
    gl.colorMask(false,false,false,false)
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(false)
    gl.depthFunc(gl.LESS)
    // 两个对照点。深度恰为 1 时不能通过，与地形位置无关。
    test(0,0,-1)
    test(0,0,1)
    for(const [x,y,z] of targets){
      const local=view.position.clone().set(x,y,z).applyMatrix4(view.matrixWorldInverse)
      const depth=Math.log2(1-local.z)/Math.log2(1+view.far)
      const pixel=local.applyMatrix4(view.projectionMatrix)
      if(Math.max(Math.abs(pixel.x),Math.abs(pixel.y))>.997 || !(depth>0 && depth<1))throw Error('检查点超出前窗')
      test(pixel.x,pixel.y,2*depth-1)
    }
    gl.depthFunc(operation)
    if(!enabled)gl.disable(gl.DEPTH_TEST)
    gl.depthMask(write)
    gl.colorMask(color[0],color[1],color[2],color[3])
    gl.useProgram(prior)
    gl.deleteProgram(program)
    return queries
  }
  hooks.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    let frames=0
    const render=scene.onAfterRender
    let queries:WebGLQuery[]|undefined
    const tiles:Record<string,number[]>={}
    scene.onAfterRender=function(renderer,stage,camera,...args){
      render.call(this,renderer,stage,camera,...args)
      if(host.check || renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      const rig=stage.children.find(node=>node.visible && node.userData.line===line)
      if(!rig || ++frames<9)return
      const gl=renderer.getContext() as WebGL2RenderingContext
      if(!queries){
        const names=['洞口沿街覆土','洞口翼墙和跨路外墙','公路上方封闭廊道']
        stage.traverseVisible(node=>{
          const layer=names.indexOf(node.name)
          if(layer<0)return
          const terrain=node.parent?.children.find(item=>item.name.startsWith('地形 '))
          if(!terrain)throw Error('坡面不属于已绘制的地块')
          const counts=tiles[terrain.name.slice(3)]??=[0,0,0]
          counts[layer]+=(node as Mesh).geometry.index!.count/3
        })
        queries=issue(gl,camera as PerspectiveCamera)
        return
      }
      if(!queries.every(q=>gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE)))return
      const passed=queries.map(q=>Boolean(gl.getQueryParameter(q,gl.QUERY_RESULT)))
      for(const q of queries)gl.deleteQuery(q)
      host.check={frames,passed,error:gl.getError(),tiles,position:rig.userData.position}
    }
  })
}

function approaches(line:Line){
  const list=[]
  for(const reverse of [false,true]){
    const trip=fullTrip(line.id)
    if(reverse)[trip.from,trip.to]=[trip.to,trip.from]
    const fleet=new Fleet()
    assert(fleet.assign(trip))
    fleet.trains=[fleet.active]
    fleet.setWeather('summer','clear')
    Object.assign(fleet.options,{quality:'low',sound:false,motion:false,rate:1,camera:'front',mapFolded:true})
    const track=new Track(fleet.active)
    let inside=track.environment(0)==='tunnel'
    for(let d=1;d<track.length;d++){
      const entry=track.environment(d)==='tunnel'
      if(entry===inside)continue
      inside=entry
      const position=d-12
      const current=fleet.active.stops.findIndex(stop=>stop.distance>position)-1
      assert(current>=0 && position>0)
      Object.assign(fleet.active.state,{current,position,phase:'driving',speed:0,auto:false,power:0,door:0})
      const targets=[]
      for(const ahead of [1,12]){
        const f=track.frame(d+ahead)
        for(const y of [1.32,2.52])for(const x of [-.6,0,.6])targets.push(f.local(x,y).toArray())
      }
      list.push({reverse,position,entry,at:Math.round(track.chainage(d)*10)/10,targets,save:fleet.serialize()})
    }
  }
  return list
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const options=process.argv.slice(2)
const selected=options.filter(value=>!value.startsWith('--'))
const report=options.includes('--report')
const preview=options.includes('--sample')
const inventory=options.includes('--list')
const source=await (await fetch(endpoint)).text()
const build=source.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const browser=inventory?undefined:await chromium.launch({channel:'chrome',headless:true})
const checks=[]
let probes=0,blocked=0,tiles=0
try{
  for(const line of lines){
    if(selected.length && !selected.includes(line.id))continue
    if(line.stations.every(stop=>stop.type==='tunnel'))continue
    const list=approaches(line)
    if(!list.length)continue
    const id=line.id
    if(inventory){
      console.log(id,list.length)
      continue
    }
    const pavement='/api/paving/'+id+'.gz'
    const response=await fetch(new URL(pavement,endpoint))
    assert(response.ok)
    const plan=JSON.parse(gunzipSync(await response.bytes()).toString()) as StreetPlan
    const context=await browser!.newContext({viewport:{width:1024,height:690}})
    const jobs=preview?[list[0],list.at(-1)!]:list
    try{
      for(const {reverse,position,entry,at,targets,save} of jobs){
        const page=await context.newPage()
        const label=[id,reverse?'回程':'正向',at,entry?'进洞':'出洞'].join(' ')
        const errors:string[]=[]
        let received=false
        page.on('pageerror',err=>errors.push(err.message))
        page.on('console',message=>{
          if(message.type()==='error'||/图层未载入|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
        })
        page.on('response',resp=>{
          if(resp.status()>=400)errors.push(resp.url())
          if(new URL(resp.url()).pathname===pavement)received=true
        })
        try{
          await page.addInitScript(watch,{key:SAVE_KEY,line:id,save,targets})
          await page.goto(endpoint,{waitUntil:'domcontentloaded'})
          await page.waitForSelector('#game[data-view="front"][data-rendered]',{timeout:35000})
          await page.waitForFunction(()=>!!(window as unknown as WatchWindow).check,null,{timeout:18000})
          const state=await page.evaluate(()=>(window as unknown as WatchWindow).check!)
          assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
          assert.deepEqual(errors,[])
          assert(received,label+' 路网没有载入')
          assert.equal(state.error,0)
          assert(Math.abs(state.position-position)<1,label+' 车头里程不符')
          const [near,far,...points]=state.passed
          assert(near && !far,label+' 遮挡查询对照不符')
          assert.equal(points.length,targets.length)
          probes+=points.length
          const hidden=points.flatMap((ok,i)=>ok?[]:[i])
          if(hidden.length)console.error(label,'疑似遮挡',hidden)
          blocked+=hidden.length
          for(const [name,counts] of Object.entries(state.tiles)){
            const packed=plan.sites?.[name]?.portalGround
            assert(packed,label+' 未知地形 '+name)
            const banks=packed.verges?.reduce((sum,rows)=>sum+8*(rows.length/10-1),0)??0
            assert.deepEqual(counts,[packed.soil.length/3+banks,packed.walls.length/3,packed.casing.length/3],label+' 地形缺面')
            tiles++
          }
          checks.push({id,reverse,at,entry,tiles:Object.keys(state.tiles),probes:points.length,hidden})
        }catch(error){
          console.error(label,errors.slice(0,4))
          throw error
        }finally{
          await page.close()
        }
      }
    }finally{
      await context.close()
    }
    console.log(id,jobs.length,'个进出洞方向，累计',checks.length,'处，疑似遮挡',blocked)
  }
}finally{
  await browser?.close()
}
const totals={build,directions:checks.length,probes,blocked,tiles}
console.log(JSON.stringify(totals))
assert.equal(blocked,0,'进出洞前窗存在遮挡，请核对里程和实际深度')
if(report){
  assert(!selected.length && !preview && !inventory)
  assert(checks.length===324 && tiles>0 && probes===12*checks.length)
  await Bun.write('docs/road-network/portal-views.json',JSON.stringify({...totals,checks},null,2)+'\n')
}
