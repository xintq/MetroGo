import * as T from 'three'
import type { Options } from '../game/fleet'
import type { Forecast, Weather } from '../game/weather'
import { PI, mix, randomSeed } from './primitives'
import { decodePhoto, queuePhoto } from './photo-loader'
import { LIZIBA_SPAN } from './track'

interface Condition {
  image:string
  sun:number
  light:number
  haze:number
  rain:number
  snow:number
  sky:number
  fog:number
}

const conditions:Record<Weather,Condition>={
  clear:{image:'clear',sun:1.04,light:1,haze:0,rain:0,snow:0,sky:0xffffff,fog:0xc9e7fa},
  clouds:{image:'clouds',sun:.91,light:1.04,haze:.03,rain:0,snow:0,sky:0xffffff,fog:0xc9e1ef},
  overcast:{image:'grey',sun:.24,light:1.21,haze:.16,rain:0,snow:0,sky:0xf4f8fc,fog:0xcbd6de},
  rain:{image:'grey',sun:.095,light:.98,haze:.45,rain:1,snow:0,sky:0x9caec2,fog:0x99aebe},
  mist:{image:'mist',sun:.27,light:1.16,haze:.96,rain:0,snow:0,sky:0xe9f3f6,fog:0xd9e4e6},
  snow:{image:'snow',sun:.26,light:1.18,haze:.54,rain:0,snow:1,sky:0xe0edf8,fog:0xd9e6f4},
}

// 自定义地表着色器共用同一组天气参数，远山、树林、道路和车站一同变化。
export const atmosphere={
  seasonTone:{value:new T.Vector3()},sunStrength:{value:1},cloudHaze:{value:0},wetness:{value:0},snowfall:{value:0},airColor:{value:new T.Color(0xc9e7fa)},
}

// 山坡、植被、道路和沿线建筑共用以米计的能见度。颜色在输出到屏幕前以线性光混合。
export const landscapeHaze=`
  float landscapeFog(float meters,float amount) {
    return 1.-exp(-meters*(.000125+amount*amount*.0037));
  }
`

function precipitation(winter:boolean) {
  const shape=new T.InstancedBufferGeometry()
  const corners=[-1,-1,0,1,-1,0,-1,1,0,1,1,0]
  shape.setAttribute('position',new T.Float32BufferAttribute(corners,3))
  shape.setIndex([0,1,2,2,1,3])
  const count=winter?5700:7100
  const positions=new Float32Array(count*4)
  const r=randomSeed(winter?1995:7923)
  for(let i=0;i<positions.length;i++)positions[i]=r()
  shape.setAttribute('seed',new T.InstancedBufferAttribute(positions,4))
  shape.instanceCount=count
  const shader=new T.ShaderMaterial({
    transparent:true,depthWrite:false,side:T.DoubleSide,
    uniforms:{
      elapsed:{value:0},amount:{value:0},wind:{value:1},inside:{value:0},
      nocturnal:{value:0},viewer:{value:new T.Vector3()},
      tunnel:{value:new T.Vector3()},roof:{value:new T.Vector4()},
      station:{value:new T.Vector4()},stationAxis:{value:new T.Vector2()},
    },
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>

      attribute vec4 seed;
      uniform float elapsed,amount,wind,inside;
      uniform vec3 viewer,tunnel;
      uniform vec4 roof;
      uniform vec4 station;
      uniform vec2 stationAxis;
      varying vec2 local;
      varying float strength;
      void main(){
        const bool snow=${winter?'true':'false'};
        vec3 span=vec3(43.,23.,43.);
        vec3 world=seed.xyz*span;
        float rate=snow ? 1.64+seed.w*1.12 : 13.5+seed.w*6.8;
        world.y-=elapsed*rate;
        world.x+=elapsed*wind*.92;
        if(snow) {
          world.x+=sin(elapsed*1.66+seed.w*163.)*.6;
          world.z+=cos(elapsed*1.49+seed.x*48.)*.75;
        }
        vec3 delta=mod(world-viewer+span*.5,span)-span*.5;
        float distanceToEye=length(delta);
        vec3 point=viewer+delta;
        vec2 lateral=point.xz-tunnel.xz;
        float crossTrack=dot(roof.xy,lateral);
        float aboveDeck=point.y-tunnel.y;
        float underRoof=step(.5,roof.z)*step(1.43,crossTrack*roof.w)*step(crossTrack*roof.w,9.3)*step(aboveDeck,5.51);
        if(station.w>.5) {
          vec2 offset=point.xz-station.xz;
          float across=abs(dot(offset,stationAxis));
          float along=abs(dot(offset,vec2(-stationAxis.y,stationAxis.x)));
          if(across<${LIZIBA_SPAN.halfWidth} && along<${LIZIBA_SPAN.length*.5} && point.y<station.y+${LIZIBA_SPAN.roof})underRoof=1.;
        }
        float inCar=step(.5,inside)*step(abs(crossTrack),1.49)*step(aboveDeck,3.8);
        float fade=(1.-smoothstep(14.,21.,distanceToEye))*smoothstep(.75,2.,distanceToEye);
        strength=amount*fade*(1.-inCar)*(1.-underRoof)*smoothstep(.05,.72,aboveDeck);
        vec4 mv=viewMatrix*vec4(point,1.);
        float width=snow?.021+.025*seed.w:.005+.003*seed.w;
        float h=snow?width:.141+.071*seed.w;
        mv.x+=width*position.x-position.y*(snow?0.:.011*wind);
        mv.y+=h*position.y;
        local=position.xy;
        gl_Position=projectionMatrix*mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <logdepthbuf_pars_fragment>

      varying vec2 local;
      varying float strength;
      uniform float nocturnal;
      void main(){
        float opacity=1.-smoothstep(.22,1.,length(local));
        gl_FragColor=vec4(mix(vec3(.86,.95,1.),vec3(.58,.73,.92),nocturnal),opacity*strength*${winter?'.88':'.57'});
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
  })
  shader.forceSinglePass=true
  const field=new T.Mesh(shape,shader)
  field.frustumCulled=false
  field.renderOrder=5
  return field
}

function skyShell() {
  const geometry=new T.SphereGeometry(15800,96,44,0,PI*2,0,PI*.518)
  const uniforms={
    primary:{value:null as T.Texture|null},secondary:{value:null as T.Texture|null},
    colorA:{value:new T.Color()},colorB:{value:new T.Color()},
    blend:{value:0},drift:{value:0},...atmosphere,
  }
  const material=new T.ShaderMaterial({
    uniforms,side:T.BackSide,depthWrite:false,toneMapped:false,
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>

      varying vec2 coords;
      void main(){
        coords=uv;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <logdepthbuf_pars_fragment>

      uniform sampler2D primary,secondary;
      uniform vec3 colorA,colorB,airColor;
      uniform float blend,drift,cloudHaze;
      varying vec2 coords;
      void main(){
        vec2 tex=vec2(coords.x+drift,clamp(coords.y*1.036-.036,.003,.996));
        vec3 a=texture2D(primary,tex).rgb*colorA;
        vec3 b=texture2D(secondary,tex).rgb*colorB;
        float mist=cloudHaze*(1.-smoothstep(.0,.68,tex.y));
        vec3 sky=mix(a,b,blend);
        gl_FragColor=vec4(mix(sky,airColor,clamp(mist*.8+.36*(1.-smoothstep(.0,.084,tex.y)),0.,1.)),1.);
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
  })
  const object=new T.Mesh(geometry,material)
  object.rotation.y=1.97
  object.renderOrder=-10
  return object
}

interface Pose {
  x:number
  y:number
  z:number
  yaw:number
}

/** 异步载入实拍天空，混合时保持曝光和云层风向连续。 */
export class WeatherView {
  sky=skyShell()
  private rain=precipitation(false)
  private snow=precipitation(true)
  private maps=new Map<string,T.Texture>()
  private waiting=new Set<string>()
  private disposed=false
  private tint=new T.Color()
  private drift=0
  sun=1
  fill=1
  constructor(scene:T.Scene) {
    scene.add(this.sky,this.rain,this.snow)
  }
  private map(name:string) {
    const ready=this.maps.get(name)
    if(!ready && !this.waiting.has(name)){
      this.waiting.add(name)
      const url=name==='clouds'?'/world/sky.webp':`/world/weather/${name}.webp`
      void decodePhoto(url,true).then(async texture=>{
        if(this.disposed){texture.dispose();return}
        texture.wrapS=T.RepeatWrapping
        await queuePhoto(texture)
        if(this.disposed)texture.dispose()
        else this.maps.set(name,texture)
      }).catch(error=>console.warn('天空贴图载入失败',error))
    }
    return ready
  }
  private mapFor(state:Condition,day:Options['day'],tint:T.Color) {
    const night=day==='night',dusk=day==='dusk'
    const feature=state.sun>.74
    const name=feature && night?'night':feature && dusk?'dusk':state.image
    const tex=this.map(name)
    tint.setHex(state.sky)
    if(state.image==='clear' && day==='sun')tint.setRGB(.86,1.035,1.22)
    if(night)tint.multiply(this.tint.setHex(feature?0x495a85:0x2d4166))
    if(dusk)tint.multiply(this.tint.setHex(feature?0xffddbf:0xffc7aa))
    return tex??this.maps.get('clouds')??this.maps.values().next().value??null
  }
  update(forecast:Forecast,options:Options,elapsed:number,dt:number,position:T.Vector3,track:Pose,
         platform:boolean,right:boolean,hidden:boolean,approaching:boolean,station?:Pose) {
    const a=conditions[forecast.from],b=conditions[forecast.to],t=forecast.blend
    const day=options.day
    atmosphere.seasonTone.value.set(options.season==='spring'?1:0,options.season==='autumn'?1:0,options.season==='winter'?1:0)
    this.sun=mix(a.sun,b.sun,t)
    atmosphere.sunStrength.value=this.sun
    this.fill=mix(a.light,b.light,t)
    atmosphere.cloudHaze.value=mix(a.haze,b.haze,t)
    atmosphere.wetness.value=mix(a.rain,b.rain,t)
    atmosphere.snowfall.value=mix(a.snow,b.snow,t)
    const color=atmosphere.airColor.value.setHex(a.fog).lerp(this.tint.setHex(b.fog),t)
    if(day!=='sun')color.multiply(this.tint.setHex(day==='night'?0x2b4465:0xffc5ac))
    const u=this.sky.material.uniforms
    if(this.sky.visible || approaching){
      this.drift+=Math.min(.22,dt)*forecast.wind*.00019
      u.drift.value=this.drift
      u.primary.value=this.mapFor(a,day,u.colorA.value)
      u.secondary.value=this.mapFor(b,day,u.colorB.value)
      u.blend.value=t
      this.sky.visible=this.sky.visible && !!u.primary.value
      if(!u.secondary.value)u.secondary.value=u.primary.value
      this.sky.position.copy(position)
    }
    for(const field of [this.rain,this.snow]) {
      const amount=field===this.rain?atmosphere.wetness.value:atmosphere.snowfall.value
      field.visible=!hidden && amount>.005
      if(!field.visible)continue
      const w=field.material.uniforms
      w.viewer.value.copy(position)
      w.tunnel.value.set(track.x,track.y,track.z)
      w.roof.value.set(Math.cos(track.yaw),-Math.sin(track.yaw),platform?1:0,right?1:-1)
      if(station){
        w.station.value.set(station.x,station.y,station.z,1)
        w.stationAxis.value.set(Math.cos(station.yaw),-Math.sin(station.yaw))
      }else w.station.value.w=0
      w.elapsed.value=elapsed%3600
      w.amount.value=amount
      w.inside.value=options.camera==='carriage'?1:0
      w.nocturnal.value=day==='night'?1:0
      w.wind.value=forecast.wind
    }
  }
  dispose(){
    this.disposed=true
    for(const obj of [this.sky,this.rain,this.snow]){
      obj.material.dispose()
      obj.geometry.dispose()
    }
    for(const map of this.maps.values())map.dispose()
  }
}
