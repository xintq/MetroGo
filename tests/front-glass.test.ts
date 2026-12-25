import {describe,expect,test} from 'bun:test'
import {Texture} from 'three'
import {lines} from '../src/game/network.ts'
import {vehicles,frontImage} from '../src/world/livery-data.ts'
import {paintTransfers} from '../src/world/front-repair.ts'
import {badges} from '../src/world/nose-mark.ts'
import {frontLayouts,geometryRow,photoRow,windowBounds} from '../src/world/front-layout.ts'
import {CabGlass,wiperPanes} from '../src/world/front-glass.ts'
import {WetGlass} from '../src/world/wet-glass.ts'
import {fullSweep,wiperAngles,wiperRig} from '../src/world/wiper-motion.ts'

function inside(points:number[],x:number,y:number){
  let hit=false
  for(let i=0,j=points.length-2;i<points.length;j=i,i+=2){
    const a=points[i],b=points[i+1],c=points[j],d=points[j+1]
    if((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a)hit=!hit
  }
  return hit
}

describe('车头实拍分件与独立挡风玻璃',()=>{
  test('修复的车头只加载一张配准底图，不再用旧矩形取色或重复覆盖车号',async()=>{
    for(const line of lines){
      const source=vehicles[line.id].front
      const updated=['dl5','cq6','sy1','sy9'].includes(source)
      const asset=frontImage(line.id)
      expect(asset).toBe('/world/'+(updated?'coachwork':'fleet-hd')+'/'+source+'-front.webp')
      if(!updated)continue
      expect(paintTransfers(source)).toBeUndefined()
      const file=Bun.file('public'+asset)
      expect(file.size).toBeLessThan(200000)
      const data=await file.slice(0,30).bytes()
      const block=String.fromCharCode(...data.slice(12,16))
      const word=(i:number)=>data[i]+data[i+1]*256
      const dims=block==='VP8X'?[word(24)+1,word(27)+1]:[word(26),word(28)]
      expect(dims).toEqual(frontLayouts[source].size)
    }
    expect(badges.cq6).toBeUndefined()
    const sy9=frontLayouts.sy9
    for(const x of [143,197,827,881]){
      for(const y of [768,804])expect(inside(sy9.trim[0],x,y)).toBeFalse()
    }
    const [left,top,right,bottom]=badges.sy9.bounds
    for(const x of [left,right])for(const y of [top,bottom]){
      expect(inside(sy9.trim[0],x,y)).toBeTrue()
      expect(inside(sy9.panes[0],x,y)).toBeFalse()
    }
  })
  test('每款车头的窗格、车灯和去向屏都按原始图片坐标标定',()=>{
    const fronts=new Set(lines.map(line=>vehicles[line.id].front))
    expect(fronts.size).toBe(35)
    expect(Object.keys(frontLayouts).sort()).toEqual([...fronts,'dl12-cab'].sort())
    let count=0
    for(const [name,layout] of Object.entries(frontLayouts)){
      const [width,height]=layout.size
      if(name!=='dl12-cab')count+=layout.panes.length
      for(const polygon of [...layout.panes,...layout.trim,...layout.preserve??[]]){
        expect(polygon.length).toBeGreaterThanOrEqual(6)
        expect(polygon.length%2).toBe(0)
        expect(polygon.every((v,i)=>Number.isInteger(v) && v>=0 && v<=(i%2?height:width))).toBe(true)
      }
      let edge=0
      for(const pane of layout.panes){
        const {left,right,top,bottom}=windowBounds(pane)
        expect(left).toBeGreaterThanOrEqual(edge)
        expect(right-left).toBeGreaterThan(45)
        expect(bottom-top).toBeGreaterThan(112)
        expect(inside(pane,(left+right)*.5,(top+bottom)*.5)).toBe(true)
        edge=right
      }
    }
    expect(count).toBe(52)
    for(const line of lines){
      const shape=vehicles[line.id]
      const {size:[w,h],panes,preserve}=frontLayouts[shape.front]
      const [left,top,right,bottom]=shape.display
      expect(left<right && top<bottom && left>0 && top>0 && right<1 && bottom<1).toBe(true)
      for(const [u,v] of [shape.lamp,shape.tail??shape.lamp]){
        for(const x of [u,1-u])for(const pane of panes){
          if(inside(pane,w*x,h*v))throw Error(line.id+' 车灯落入玻璃内')
        }
      }
      for(const polygon of preserve??[]){
        if(inside(polygon,(left+right)*w/2,(top+bottom)*h/2))throw Error(line.id+' 去向屏被车身遮挡')
      }
      for(const u of [.05,.25,.5,.75,.95])for(const v of [0,.16,.29,.55,.72,1]){
        expect(geometryRow(shape,u,photoRow(shape,u,v))).toBeCloseTo(v,7)
      }
    }
  })
  test('挡风玻璃只有形状、水膜和当前场景输入，与车头照片隔离',()=>{
    const mask=new Texture()
    for(const line of lines){
      const pane=new CabGlass(mask,line,true,true,-9)
      expect(pane.transparent).toBe(true)
      expect(pane.depthWrite).toBe(false)
      expect(pane.uniforms.maskMap.value).toBe(mask)
      expect(pane.uniforms.reflectionMap.value).toBeNull()
      expect(pane.uniforms.directView.value).toBe(0)
      expect(pane.uniforms).not.toHaveProperty('map')
      for(const key of ['leftPane','rightPane']){
        const {x,y,z,w}=pane.uniforms[key].value
        expect(x<z && y<w && x>=0 && y>=0 && z<=1 && w<=1).toBe(true)
      }
      pane.dispose()
    }
    mask.dispose()
  })
  test('所有车头的刮片从窗底到最高点均留在对应玻璃内，避开去向屏和中柱',()=>{
    const {units,pivotX,pivotY,heel,tip,rise}=wiperRig
    const misses=new Set<string>()
    for(const line of lines){
      const {front,display}=vehicles[line.id]
      const {panes,size:[width,height]}=frontLayouts[front]
      const [left,top,right,bottom]=display
      for(const [side,pane] of wiperPanes(line).entries()){
        const polygon=panes[side===0?0:line.kind==='monorail'?1:panes.length-1]
        for(let degrees=0;degrees<=fullSweep;degrees++){
          const angle=degrees*Math.PI/180
          for(let index=0;index<=20;index++){
            const r=heel+(tip-heel)*index/20
            const outward=(pivotX+r*Math.cos(angle)-rise*Math.sin(angle))/units
            const up=(pivotY+r*Math.sin(angle)+rise*Math.cos(angle))/units
            const u=side===0?pane.z-outward*(pane.z-pane.x):pane.x+outward*(pane.z-pane.x)
            const v=pane.w-up*(pane.w-pane.y)
            if(!inside(polygon,u*width,v*height))misses.add(line.id+' 窗口 '+side)
            if(u>left && u<right && v>top && v<bottom)misses.add(line.id+' 去向屏 '+side)
          }
        }
      }
    }
    expect([...misses]).toEqual([])
  })
  test('车内外雨刮共用分区，左右两排随刮片清除并重新积起雨水',()=>{
    const film=new WetGlass()
    const texture=film.sectors
    const drops=texture.image.data! as Uint8Array
    film.update(2,1,0,9,wiperAngles(0),wiperAngles(0))
    expect(Math.min(...drops)).toBeGreaterThan(110)
    film.update(.5,1,0,9,wiperAngles(0),wiperAngles(.5))
    expect(Math.max(...drops)).toBe(0)
    film.update(.5,1,0,9,wiperAngles(.5),wiperAngles(.5))
    expect(Math.min(...drops)).toBeGreaterThan(0)
    expect(film.sectors).toBe(texture)
    film.reset()
    expect(Math.max(...drops)).toBe(0)
    film.dispose()
  })
})
