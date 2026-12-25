import * as T from 'three'
import type { Line } from '../game/network'
import { type Batch, type Materials, PI, paint, text } from './primitives'
import { imageName, vehicles } from './livery-data'
import { finishes } from './body-paint'
import { carriageLight, vehicleRain } from './vehicle-photo'
import { copySideView,wetWindows } from './side-glass'

export { carriageLight } from './vehicle-photo'

interface Style {
  top:number
  bottom:number
  width:number
  double?:boolean
}

// 尺寸以轨面为零点，沿用各型实车的窗沿和色带高度。
const styles:Record<string,Style>={
  cq2:{top:3.093,bottom:1.923,width:2.584,double:true},
  cq3:{top:3.062,bottom:1.926,width:2.645,double:true},
  cq3b:{top:3.062,bottom:1.926,width:2.645,double:true},
  sy1:{top:2.952,bottom:1.89,width:1.831},
  sy2:{top:3.112,bottom:2.078,width:1.568},
  dl1:{top:3.105,bottom:2.093,width:1.664},
  dl2:{top:3.105,bottom:2.093,width:1.664},
  dl3:{top:2.986,bottom:1.875,width:2.557,double:true},
  dl12:{top:2.992,bottom:2.061,width:1.774},
  dl13:{top:3.105,bottom:2.105,width:1.614},
  qd3:{top:2.953,bottom:1.863,width:1.462},
  qd4:{top:3.073,bottom:2.095,width:1.501},
  qd6:{top:3.114,bottom:2.074,width:1.574},
  qd8:{top:3.076,bottom:1.957,width:1.569},
  qd11:{top:3.057,bottom:2.02,width:2.465,double:true},
  qd13:{top:3.107,bottom:2.04,width:1.463},
}
function styleFor(line:Line) {
  return styles[line.id]??styles[vehicles[line.id].side]??styles.sy2
}

const pieces=new WeakMap<Materials,Map<string,T.BufferGeometry>>()
function geometry(m:Materials,key:string,make:()=>T.BufferGeometry) {
  if(!pieces.has(m))pieces.set(m,new Map())
  const cache=pieces.get(m)!
  if(!cache.has(key)){
    const section=make()
    m.extra.push(section)
    cache.set(key,section)
  }
  return cache.get(key)!
}

function rounded(width:number,height:number,radius:number,offsetY=0){
  const x=width*.5,lo=offsetY-height*.5,hi=offsetY+height*.5
  const r=Math.min(x,height*.5,radius)
  const shape=new T.Shape()
  shape.moveTo(-x+r,lo)
  shape.lineTo(x-r,lo)
  shape.quadraticCurveTo(x,lo,x,lo+r)
  shape.lineTo(x,hi-r)
  shape.quadraticCurveTo(x,hi,x-r,hi)
  shape.lineTo(-x+r,hi)
  shape.quadraticCurveTo(-x,hi,-x,hi-r)
  shape.lineTo(-x,lo+r)
  shape.quadraticCurveTo(-x,lo,-x+r,lo)
  return shape
}

/** 雨滴按实际米数分布，窗沿积雪则按玻璃自身范围定位。 */
function glassPane(width:number,height:number,radius:number,segments:number) {
  const pane=new T.ShapeGeometry(rounded(width,height,radius),segments)
  const position=pane.getAttribute('position')
  const uv=pane.getAttribute('uv')
  for(let i=0;i<position.count;i++){
    uv.setXY(i,position.getX(i)/width+.5,position.getY(i)/height+.5)
  }
  return pane
}

export function windowGlass(m:Materials) {
  const key='通透客室玻璃'
  if(!m.textures.has(key)){
    const glass=new T.MeshPhongMaterial({
      color:0x789aad,transparent:true,opacity:.18,depthWrite:false,side:T.DoubleSide,
      specular:0x64798b,shininess:81,
    })
    glass.name=key
    glass.forceSinglePass=true
    glass.onBeforeRender=copySideView
    glass.onBeforeCompile=shader=>{
      shader.uniforms.lightOutside=carriageLight.daylight
      shader.uniforms.lightPlatform=carriageLight.station
      shader.uniforms.skyTint=carriageLight.sky
      shader.uniforms.water=vehicleRain
      shader.fragmentShader=`
        uniform float lightOutside,lightPlatform,water;
        uniform vec3 skyTint;
      `+shader.fragmentShader
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
        // 玻璃没有照片底图。斜看时增强掠射反光，正视或从车内看时降低着色。
        vec3 eye=normalize(vViewPosition);
        vec3 ray=inverseTransformDirection(reflect(-eye,normal),viewMatrix);
        float grazing=pow(1.-clamp(dot(eye,normal),0.,1.),3.);
        vec3 stationLight=mix(vec3(.095,.13,.16),vec3(.54,.65,.76),lightPlatform);
        vec3 reflection=mix(stationLight,skyTint*mix(.22,1.,smoothstep(-.21,.38,ray.y)),lightOutside);
        float strip=smoothstep(.03,.065,ray.y)*(1.-smoothstep(.067,.098,ray.y));
        reflection+=vec3(.35,.38,.4)*strip*lightPlatform;
        outgoingLight=mix(outgoingLight,reflection,.39+.28*grazing);
        diffuseColor.a=(gl_FrontFacing?.245:.098)+.33*grazing+.025*water;
        #include <opaque_fragment>
      `) 
      wetWindows(shader)
    }
    m.textures.set(key,glass)
  }
  return m.textures.get(key)!
}

function enamel(m:Materials,part:'window'|'door',line:Line) {
  const name=imageName(line.id,part)
  const key='铝合金外板-'+name
  if(!m.textures.has(key)){
    const stock=new T.MeshPhongMaterial({
      color:0xf5f6f7,specular:0x666d72,shininess:38,emissive:0xd9e1e4,emissiveIntensity:.39,
    })
    const photo=m.image(`/world/fleet-hd/${name}.webp`)
    photo.anisotropy=16
    stock.name=key
    stock.onBeforeCompile=shader=>{
      // 只采集实拍下裙板的金属明暗。把原片的车窗、人物和环境倒影完全排除在取样区域外。
      shader.uniforms.materialPhoto={value:photo}
      shader.uniforms.exteriorWet=vehicleRain
      const area=name==='cq2-window'?[.425,.022,.064,.071]:name==='cq2-door'?[.036,.025,.75,.07]:[.015,.043,.97,.02]
      shader.uniforms.satinArea={value:new T.Vector4(...area)}
      shader.uniforms.sunLevel=carriageLight.daylight
      shader.vertexShader='varying vec3 sheet;\n'+shader.vertexShader
      shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n sheet=position;')
      shader.fragmentShader=`
        uniform sampler2D materialPhoto;
        uniform vec4 satinArea;
        uniform float exteriorWet,sunLevel;
        varying vec3 sheet;
      `+shader.fragmentShader
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
        float s=sheet.x*.31+.5;
        float profile=sheet.y*.42+.5;
        vec2 chrome=satinArea.xy+satinArea.zw*clamp(vec2(s,profile),0.,1.);
        float satin=texture2D(materialPhoto,chrome,1.3).g;
        float roll=.88+.094*smoothstep(.0,.31,profile)+.037*cos(sheet.y*6.);
        vec3 ray=inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
        float highlight=1.-smoothstep(.03,.59,abs(ray.y-.16));
        outgoingLight*=roll*(.946+.135*clamp(satin,.02,.91));
        outgoingLight+=vec3(.048,.052,.054)*highlight*(.82+sunLevel+exteriorWet);
        #include <opaque_fragment>
      `)
    }
    m.textures.set(key,stock)
  }
  return m.textures.get(key)!
}

export function beltFinish(m:Materials,tint:T.ColorRepresentation) {
  const key='腰带-'+String(tint)
  if(!m.textures.has(key)){
    m.textures.set(key,new T.MeshPhongMaterial({
      color:tint,emissive:tint,emissiveIntensity:.57,shininess:33,specular:0x252a29,
    }))
  }
  return m.textures.get(key)!
}

/** 车门和车身共用以车厢中心为原点的色带，关门后图案连成一条线。 */
function sideStripes(b:Batch,line:Line,x:number,side:number,z:number,width:number){
  const m=b.m
  const {waist,edge,pattern}=finishes[line.id]
  if(!waist)return
  if(pattern==='dots'){
    const left=z-width*.5,right=z+width*.5
    for(let i=Math.ceil(left/.091);i<=Math.floor(right/.091);i++){
      const along=i*.091
      const bend=Math.sin(along*.752)*.119
      for(const row of [-1,0,1]){
        const diameter=.043+.029*(.5+.5*Math.cos(along*1.26+row))
        if(along-left<diameter*.5 || right-along<diameter*.5)continue
        b.pole(0xffffff,side*x,waist.y+bend+row*.079,along,diameter,.009,beltFinish(m,waist.color),0,PI/2)
      }
    }
    return
  }
  for(const stripe of [waist,edge]){
    if(!stripe)continue
    const mat=beltFinish(m,stripe.color)
    if(!pattern){
      b.box(0xffffff,side*x,stripe.y,z,.008,stripe.height,width-.002,mat)
    }else{
      // 单轨为上下相错的缓弧，快线为首尾错开的蓝色双带。斜接时以相邻采样点为共同端点。
      const bend=(s:number)=>pattern==='swoosh'?.091*Math.tanh(s*.72):
        .116*Math.sin(s*PI/4.8)+.026*Math.cos(s*PI/2.4)
      const n=Math.ceil(width/.285)
      const step=width/n
      for(let i=0;i<n;i++){
        const start=z-width*.5+i*step
        const a=bend(start),c=bend(start+step)
        b.box(0xffffff,side*x,stripe.y+(a+c)*.5,start+step*.5,.009,stripe.height,
          Math.hypot(step,c-a)+.003,mat,0,-Math.atan2(c-a,step))
      }
    }
  }
  if(!pattern && !edge)b.box(0xe4e9ed,side*(x+.001),waist.y+waist.height*.5+.009,z,.008,.012,width-.002,m.metal)
}

/** 每块车体和门扇都是真开孔。玻璃、内外胶条和车皮分别落在不同的深度上。 */
function panelWithOpening(b:Batch,side:number,z:number,width:number,low:number,high:number,
                          opening:number,base:number,top:number,line:Line,door:boolean) {
  const m=b.m
  const height=high-low,cy=(low+high)*.5
  const windowH=top-base,windowY=(top+base)*.5
  const turn=side*PI/2
  const r=door?.089:.128
  const depth=door?.095:.113
  const outer=door?1.453:1.437
  const blank=opening===0
  const finish=finishes[line.id]
  const panel=geometry(m,`板${width.toFixed(3)}-${height}-${opening}`,()=>{
    const skin=rounded(width,height,.007)
    if(!blank)skin.holes.push(rounded(opening,windowH,r,windowY-cy))
    const shell=new T.ExtrudeGeometry(skin,{steps:1,depth,bevelEnabled:false,curveSegments:5})
    return shell.translate(0,0,-depth*.5)
  })
  b.shape(panel,enamel(m,door?'door':'window',line),0xffffff,side*(outer-depth*.5),cy,z,1,1,1,0,turn)
  const face=outer+.004
  if(!door || !finish.breakAtDoors){
    sideStripes(b,line,face,side,z,width)
  }
  if(!door) {
    b.box(0x78838b,side*face,low+.033,z,.011,.036,width-.001,m.metal)
    b.box(0xb9c3c4,side*face,high-.112,z,.008,.017,width-.001,m.metal)
  }
  const surround=door?(finish.doors??finish.windows):finish.windows
  if(surround!==undefined) {
    const fringe=(width-opening)*.5
    for(const direction of [-1,1]){
      b.box(0xffffff,side*(face-.001),windowY,z+direction*(opening+fringe)*.5,.008,windowH+.098,fringe-.001,beltFinish(m,surround))
      if(finish.glassDivider) b.box(finish.glassDivider,side*(face+.007),windowY,z+direction*(width*.5-.011),.01,windowH+.1,.022,m.metal)
      if(!blank)b.box(0xffffff,side*(face-.001),windowY+direction*(windowH+.049)*.5,z,.008,.049,opening+.002,beltFinish(m,surround))
    }
  }
  if(blank)return
  const gasket=geometry(m,`密封框${opening}-${windowH}`,()=>{
    const frame=rounded(opening+.036,windowH+.036,r+.018)
    frame.holes.push(rounded(opening-.078,windowH-.078,r-.039))
    const body=new T.ExtrudeGeometry(frame,{depth:depth+.028,curveSegments:5,bevelSegments:1,bevelThickness:.004,bevelSize:.004})
    return body.translate(0,0,-(depth+.028)*.5)
  })
  const rim=geometry(m,`金属包边${opening}-${windowH}`,()=>{
    const edge=rounded(opening+.059,windowH+.059,r+.03)
    edge.holes.push(rounded(opening+.033,windowH+.033,r+.016))
    return new T.ShapeGeometry(edge,6)
  })
  const glass=geometry(m,`客窗${opening}-${windowH}`,()=>glassPane(opening,windowH,r,6))
  b.shape(gasket,m.metal,0x263338,side*(outer-depth*.5),windowY,z,1,1,1,0,turn)
  b.shape(rim,m.metal,0x9ca9ad,side*(outer+.012),windowY,z,1,1,1,0,turn)
  b.shape(glass,windowGlass(m),0xffffff,side*(outer-.018),windowY,z,1,1,1,0,turn)
}

export function carriagePanel(b:Batch,line:Line,side:number,z:number,width:number,numbered:boolean) {
  const style=styleFor(line)
  const opening=width<1.38?0:Math.min(width-.363,style.width)
  panelWithOpening(b,side,z,width,1.02,3.446,opening,style.bottom,style.top,line,false)
  if(!opening)return
  if(style.double)b.box(0x233440,side*1.382,(style.top+style.bottom)*.5,z,.122,style.top-style.bottom,.066)
  if(numbered && line.id==='dl12'){
    const number=b.m.surface('dl12-number',()=>paint(384,94,c=>{
      text(c,'2164',192,50,82,'#f3f5f7','center',341,640)
    }),true)
    number.side=T.FrontSide
    number.alphaTest=.42
    b.panel(number,side*1.451,finishes.dl12.waist!.y,z,.43,.115,side*PI/2)
  }
}

export function carriageDoor(b:Batch,line:Line,side:number,half:number,mid:number) {
  const style=styleFor(line)
  const top=Math.min(3.056,style.top)
  const bottom=line.id==='sy1'?style.bottom:Math.max(2.004,style.bottom)
  panelWithOpening(b,side,mid,.711,1.11,3.208,.46,bottom,top,line,true)
  b.box(0x1d272e,side*1.408,2.156,mid-half*.355,.122,2.084,.018)
  b.box(0x839198,side*1.418,2.152,mid+half*.358,.092,2.079,.012,b.m.metal)
  b.box(0x859195,side*1.452,1.168,mid,.023,.082,.704,b.m.metal)
  b.box(0xf7ca46,side*1.355,1.786,mid,.014,.078,.678)
  if(half===1) {
    b.pole(0x445661,side*1.46,1.415,mid+.192,.061,.019,b.m.metal,0,PI/2)
    b.box(0x1c2a32,side*1.471,1.415,mid+.192,.006,.008,.032)
  }
}

/** 司机室玻璃采用深色的内衬和独立的外层玻璃，避免把拍摄现场的树木贴在驾驶窗上。 */
export function cabWindow(b:Batch,line:Line,side:number,start:number) {
  const m=b.m
  const turn=side*PI/2
  const {waist,windows,lowerAccent}=finishes[line.id]
  const mid=start+.739
  if(waist)sideStripes(b,line,1.44,side,mid,1.12)
  if(windows)b.box(0xffffff,side*1.428,2.597,mid,.008,1.036,1.119,beltFinish(m,windows))
  if(lowerAccent)b.box(0xffffff,side*1.434,1.107,mid,.012,.08,1.118,beltFinish(m,lowerAccent))
  const gasket=geometry(m,'司机室窗框',()=>new T.ShapeGeometry(rounded(.793,.954,.114),7))
  const glass=geometry(m,'司机室玻璃',()=>glassPane(.713,.872,.092,7))
  b.shape(gasket,m.metal,0x263645,side*1.434,2.597,mid+.019,1,1,1,0,turn)
  b.shape(glass,m.metal,0x152939,side*1.44,2.597,mid+.019,1,1,1,0,turn)
  b.shape(glass,windowGlass(m),0xffffff,side*1.449,2.597,mid+.019,1,1,1,0,turn)
  b.box(0x1b2c36,side*1.449,2.599,mid+.151,.012,.887,.027)
  const door=start+1.822
  for(const s of [-1,1]){
    b.box(0x445661,side*1.451,2.159,door+s*.4,.014,2.101,.012)
    b.box(0x445661,side*1.451,2.159+s*1.043,door,.014,.014,.812)
  }
  b.shape(gasket,m.metal,0x2a373d,side*1.45,2.596,door,.81,1,1,0,turn)
  b.shape(glass,m.metal,0x162832,side*1.455,2.596,door,.81,1,1,0,turn)
  b.shape(glass,windowGlass(m),0xffffff,side*1.462,2.596,door,.81,1,1,0,turn)
  b.box(0x243b46,side*1.458,2.056,door+.301,.029,.056,.091)
  b.box(0xd2d8d9,side*1.483,2.056,door+.262,.02,.018,.112,m.metal)
}
