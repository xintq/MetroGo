import * as T from 'three'
import type { Line, Stop } from '../game/network'
import { shortName } from '../game/network'
import { lineSymbol, operatorMark, operatorName } from '../game/operators'
import { paint, text, type Materials } from './primitives'
import { frontImage, imageName, vehicles } from './livery-data'
import { cabMask } from './front-layout'
import { noseMark } from './nose-mark'
import { paintTransfers,paintTransferUniforms,repairPaint } from './front-repair'

/** 隧道、站台和露天的反射光强由当前列车所在的位置决定。 */
export const carriageLight={
  daylight:{value:0},station:{value:0},sky:{value:new T.Color(0xc0e2f2)},
}

/** 列车外部的湿润度单独更新，车厢内饰与隧道内没有雨天高光。 */
export const vehicleRain={value:0}

/** 车头、车侧和车内的显示内容均取实际交路，包含区间车与反向车。 */
export function destination(m:Materials,station:Stop,line:Line,nose=false) {
  const small=nose&&(line.id==='dl1'||line.city==='cq')
  const redLed=nose && line.id==='sy9'
  const panel=m.surface((small || redLed?'front-stop':'dest')+station.index,()=>paint(960,160,c=>{
    c.fillStyle='#061017'
    c.fillRect(0,0,960,160)
    c.fillStyle='#28373d'
    c.fillRect(9,7,942,146)
    c.fillStyle='#070e11'
    c.fillRect(13,11,934,138)
    const name=shortName(station.name)
    if(small) {
      text(c,name.split('').join(' '),480,84,119,'#ff6243','center',864,720)
    }else{
      const symbol=lineSymbol(line)
      const labelWidth=symbol.length>1 ? 206 : 143
      text(c,symbol,17+labelWidth*.5,84,108,redLed?'#ff6045':'#ffb641','center',labelWidth-12,700)
      c.fillStyle='#905426'
      c.fillRect(labelWidth+24,33,3,95)
      text(c,name,478+labelWidth*.5,84,110,redLed?'#ff6445':'#ffda67','center',861-labelWidth,700)
    }
    c.fillStyle='#170f0752'
    for(let x=14;x<946;x+=5)c.fillRect(x,12,1,136)
    for(let y=13;y<146;y+=5)c.fillRect(14,y,932,1)
  }),true)
  const mat=panel as T.MeshBasicMaterial
  mat.map!.anisotropy=16
  mat.side=T.FrontSide
  return mat
}

/** 车身字样在车皮外侧，标志从本地运营方原图载入。 */
export function operatorDecal(m:Materials,line:Line) {
  const key='door-mark-'+line.city
  if(!m.textures.has(key)){
    const map=m.image(operatorMark(line.city))
    map.anisotropy=16
    const logo=new T.MeshBasicMaterial({map,alphaTest:.47})
    m.textures.set(key,logo)
  }
  const lettering=m.surface('operator-type',()=>paint(512,96,c=>{
    text(c,operatorName(line),256,53,80,'#142d42','center',500,750)
  }),true)
  const name=lettering as T.MeshBasicMaterial
  name.alphaTest=.38
  name.map!.anisotropy=16
  name.side=T.FrontSide
  return {logo:m.textures.get(key)!,name}
}

const mainLamp=`
  uniform vec2 lampPosition,tailPosition;
  uniform vec4 displayBounds;
  uniform sampler2D destinationMap;
  uniform float leadingEnd;
`

const updateLamps=`
  // 只允许在灯碗内压暗原片中的红色尾灯或白色前灯。红色涂装始终保留。
  vec2 folded = vec2(min(uvPhoto.x,1.-uvPhoto.x),uvPhoto.y);
  float redPixel = smoothstep(.06,.32,raw.r-max(raw.g,raw.b));
  float whitePixel = smoothstep(.4,.83,min(min(raw.r,raw.g),raw.b));
  float tailLens = 1.-smoothstep(.018,.034,length((folded-tailPosition)*vec2(.947,1.)));
  float lampLens = 1.-smoothstep(.013,.031,length((folded-lampPosition)*vec2(.947,1.)));
  raw=mix(raw,vec3(.039,.042,.049),tailLens*redPixel*leadingEnd+lampLens*whitePixel*(1.-leadingEnd));
`

// 0914 原片中灯带亮起红光。与熄灯底图同一条二次曲线，光只从实际透镜和导光条发出。
const sy9Lamps=`
  vec2 lamps=vec2(min(uvPhoto.x,1.-uvPhoto.x),uvPhoto.y)*vec2(1024.,1088.);
  float aaLamp=clamp(fwidth(lamps.y),.85,9.);
  if(lamps.x<278. && lamps.y>621. && lamps.y<895.){
    float t=clamp((lamps.x-66.)/156.,0.,1.);
    vec2 gap=lamps-vec2(66.+132.*t+24.*t*t,673.+112.*t-15.*t*t);
    vec2 tangent=vec2(132.+48.*t,112.-30.*t);
    t=clamp(t+dot(gap,tangent)/dot(tangent,tangent),0.,1.);
    float stripe=length(lamps-vec2(66.+132.*t+24.*t*t,673.+112.*t-15.*t*t));
    float beam=1.-smoothstep(5.5-aaLamp,7.2+aaLamp,stripe);
    float outer=length(lamps-vec2(143.,768.));
    float inner=length(lamps-vec2(197.,804.));
    float bulb=1.-smoothstep(5.5,17.+aaLamp,outer);
    float secondary=1.-smoothstep(4.,15.+aaLamp,inner);
    vec3 guide=mix(vec3(1.,.017,.008),vec3(.89,.94,1.),leadingEnd);
    float facets=.81+.83*raw.g;
    float halo=.064*exp(-stripe*.057);
    outgoingLight+=guide*(beam*facets+halo)*mix(1.34,.86,leadingEnd);
    outgoingLight+=vec3(1.,.93,.77)*leadingEnd*(1.68*bulb+.38*secondary)*facets;
  }
`

const displaySurface=`
  // 在相同的双曲面 UV 内嵌显示屏，没有浮空的矩形或二次深度写入。
  vec2 screen=(uvPhoto-displayBounds.xy)/(displayBounds.zw-displayBounds.xy);
  vec2 rim=min(screen,1.-screen);
  float border=min(rim.x*5.,rim.y);
  vec2 pixel=fwidth(screen);
  float aa=clamp(max(pixel.x*5.,pixel.y)*.65,.008,.28);
  float insidePanel=smoothstep(-aa,aa,border);
  vec3 signage=texture2D(destinationMap,vec2(screen.x,1.-screen.y)).rgb;
  // 近看可分辨灯珠，缩小时逐渐合并，避免行驶时出现摩尔纹。
  vec2 grid=vec2(20.*(displayBounds.z-displayBounds.x)/(displayBounds.w-displayBounds.y),20.);
  float pitch=max(pixel.x*grid.x,pixel.y*grid.y);
  float dotShape=1.-smoothstep(.31,.53,length(fract(screen*grid)-.5));
  float gain=mix(.56+dotShape*.87,1.,smoothstep(.29,.83,pitch));
  outgoingLight=mix(outgoingLight,signage*gain*1.28+vec3(.003,.004,.006),insidePanel);
`

// 一号线原片的雨刷跨过窗框一直延伸到白色车漆。用同车另一侧的绿白分界补全，保留灯组。
const depotPaint=`
  vec2 centered=uvPhoto-vec2(.5,.6914);
  float badge=(1.-smoothstep(.047,.14,abs(centered.y)))*(1.-smoothstep(.057,.12,abs(centered.x)));
  vec2 mark=vec2(vMapUv.x,vMapUv.y-.309*centered.y*badge);
  photo=texture2D(map,mark,-.24);
  vec2 repairArea=abs((uvPhoto-vec2(.301,.601))/vec2(.09,.074));
  float repair=1.-smoothstep(.765,1.,max(repairArea.x,repairArea.y));
  vec4 opposite=texture2D(map,vec2(1.-vMapUv.x,vMapUv.y),-.24);
  photo=mix(photo,opposite,repair);
`

// 青岛 6 号线上一对雨刷底座落在银灰色检修盖上。只在盖板内沿本列的干净漆面延伸取样。
const hatchPaint=`
  photo=texture2D(map,vMapUv,-.24);
  vec2 panel=uvPhoto*vec2(976.,1037.);
  float cover=(1.-smoothstep(42.,53.,abs(panel.x-330.+(panel.y-636.)*.427)))
             *smoothstep(595.,608.,panel.y)*(1.-smoothstep(670.,682.,panel.y));
  vec4 metal=texture2D(map,vec2(vMapUv.x,1.-(694.+(panel.y-655.)*.28)/1037.),-.1);
  metal.rgb*=mix(1.09,.98,smoothstep(603.,675.,panel.y));
  metal.rgb*=1.-.5*(1.-smoothstep(.45,2.,abs(panel.y-633.)));
  photo=mix(photo,metal,cover);
`
const applyBadge=`
  vec2 localMark=(uvPhoto-badgeBounds.xy)/(badgeBounds.zw-badgeBounds.xy);
  vec4 ink=texture2D(badgeMap,vec2(localMark.x,1.-localMark.y));
  vec2 withinMark=step(vec2(0.),localMark)*step(localMark,vec2(1.));
  raw=mix(raw,ink.rgb,ink.a*withinMark.x*withinMark.y);
`

export function photoMaterial(m:Materials,line:Line,part:'front'|'cab',head=true,station?:Stop) {
  const profile=vehicles[line.id]
  const source=imageName(line.id,part)
  const front=part==='front'
  const twinLamps=front && profile.front==='sy9'
  const repair=front && profile.front==='dl1-depot'?depotPaint:
    front && profile.front==='qd6'?hatchPaint:undefined
  const key=front?`${source}-${station!.index}-${head}`:source
  const previous=m.textures.get(key)
  if(previous)return previous
  const url=front?frontImage(line.id):`/world/fleet-hd/${source}.webp`
  const map=m.image(url)
  // Three.js 会按设备支持上限钳制各向异性。保留完整层级，避免运动时窗沿闪白。
  map.anisotropy=16
  map.magFilter=T.LinearFilter
  map.minFilter=T.LinearMipmapLinearFilter
  const mat=new T.MeshPhongMaterial({
    map,alphaMap:cabMask(m,line.id,front),alphaTest:.5,shininess:54,specular:0x293643,
    emissive:0xffffff,emissiveIntensity:front?.225:.17,
    color:front?0xf4f6f7:0xf7f8f8,
  })
  mat.name='列车实拍 '+key
  const board=front?destination(m,station!,line,true).map:null
  const badge=front?noseMark(m,line):undefined
  const transfers=front?paintTransfers(profile.front):undefined
  if(transfers)mat.defines={PATCH_COUNT:transfers.length}
  mat.onBeforeCompile=shader=>{
    shader.uniforms.skyTint=carriageLight.sky
    shader.uniforms.daylight=carriageLight.daylight
    shader.uniforms.atPlatform=carriageLight.station
    shader.uniforms.rainAmount=vehicleRain
    if(front){
      shader.uniforms.lampPosition={value:new T.Vector2(...profile.lamp)}
      shader.uniforms.tailPosition={value:new T.Vector2(...(profile.tail??profile.lamp))}
      shader.uniforms.leadingEnd={value:head?1:0}
      shader.uniforms.displayBounds={value:new T.Vector4(...profile.display)}
      shader.uniforms.destinationMap={value:board}
    }
    if(transfers)shader.uniforms.repairs={value:transfers}
    if(badge){
      shader.uniforms.badgeMap={value:badge.map}
      shader.uniforms.badgeBounds={value:badge.bounds}
    }
    shader.fragmentShader=`
      ${badge?'uniform sampler2D badgeMap; uniform vec4 badgeBounds;':''}
      ${transfers?paintTransferUniforms:''}
      uniform vec3 skyTint;
      uniform float daylight,atPlatform;
      uniform float rainAmount;
      ${front?mainLamp:''}
    `+shader.fragmentShader
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
      vec2 uvPhoto=vec2(vMapUv.x,1.-vMapUv.y);
      vec4 photo;
      ${repair??'photo=texture2D(map,vMapUv,-.24);'}
      vec3 raw=photo.rgb;
      ${transfers?repairPaint:''}
      ${front && !twinLamps?updateLamps:''}
      // 黑色饰板、陶瓷边和密封条不再保留原片的天棚、树木或发光字。
      vec3 finish=texture2D(alphaMap,vAlphaMapUv).rgb;
      float sealTone=finish.b;
      float rolloff=1.-smoothstep(.23,.83,uvPhoto.y);
      float shoulder=pow(abs(uvPhoto.x-.5)*2.,3.);
      vec3 lacquer=vec3(.005,.008,.013)+vec3(.063,.076,.084)*sealTone*sealTone;
      lacquer+=vec3(.005,.008,.011)*(.56*rolloff+shoulder);
      vec2 texels=floor(uvPhoto*vec2(874.,930.));
      float grain=fract(52.982*fract(dot(texels,vec2(.06711056,.00583715))))-.5;
      float grainAmount=1.-smoothstep(.0012,.0038,max(fwidth(uvPhoto.x),fwidth(uvPhoto.y)));
      lacquer*=1.+grain*grainAmount*.183;
      raw=mix(raw,lacquer,finish.r);
      ${badge?applyBadge:''}
      diffuseColor*=vec4(raw,photo.a);
      totalEmissiveRadiance*=raw;
    `)
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec3 eye=normalize(vViewPosition);
      vec3 reflection=inverseTransformDirection(reflect(-eye,normal),viewMatrix);
      float fresnel=pow(1.-clamp(dot(normal,eye),0.,1.),3.);
      vec3 inside=mix(vec3(.032,.050,.064),vec3(.16,.21,.23),atPlatform);
      vec3 lighting=mix(inside,skyTint*mix(.19,1.,smoothstep(-.26,.39,reflection.y)),daylight);
      float clearCoat=finish.r*(.011+.17*fresnel)+rainAmount*(.013+.09*fresnel);
      outgoingLight=mix(outgoingLight,lighting,clearCoat);
      ${twinLamps?sy9Lamps:''}
      ${front?displaySurface:''}
      #include <opaque_fragment>
    `)
  }
  mat.customProgramCacheKey=()=>[
    'metro',part,repair || twinLamps?profile.front:'base',badge?'mark':'plain',transfers?.length??0,
  ].join('-')
  m.textures.set(key,mat)
  return mat
}
