import * as T from 'three'
import { fullSweep, wiperTrace, type WiperAngles } from './wiper-motion'

/** 左右各一排水膜分区。每个分区记录刮片经过后重新积起的水量。 */
const sectors=192

export class WetGlass {
  private dampness=new Float32Array(sectors*2)
  private mask=new Uint8Array(sectors*2)
  private texture=new T.DataTexture(this.mask,sectors,2,T.RedFormat)
  private frame?:T.FramebufferTexture
  private plane=new T.PlaneGeometry(2,2)
  private camera=new T.Camera()
  private screen:T.Mesh
  private size=new T.Vector2()
  private exposure=0
  private rain=0
  private snow=0
  private uniforms={
    view:{value:null as T.FramebufferTexture|null},water:{value:this.texture},
    geometryPx:{value:new T.Vector3()},weather:{value:new T.Vector4()},time:{value:0},
  }
  private shader=new T.ShaderMaterial({
    uniforms:this.uniforms,depthWrite:false,depthTest:false,
    vertexShader:`
      varying vec2 coord;
      void main(){
        coord=uv;
        gl_Position=vec4(position.xy,0.,1.);
      }
    `,
    fragmentShader:`
      varying vec2 coord;
      uniform sampler2D view,water;
      uniform vec3 geometryPx;
      uniform vec4 weather;
      uniform float time;
      float hash21(vec2 a) {
        vec3 p=fract(vec3(a.xyx)*vec3(.1031,.1030,.0973));
        p+=dot(p,p.yzx+33.33);
        return fract((p.x+p.y)*p.z);
      }
      float noise(vec2 p){
        vec2 i=floor(p),u=fract(p);
        u=u*u*(3.-2.*u);
        return mix(mix(hash21(i),hash21(i+vec2(1.,0.)),u.x),
                   mix(hash21(i+vec2(0.,1.)),hash21(i+1.),u.x),u.y);
      }
      ${wiperTrace}
      void main() {
        vec2 viewport=geometryPx.xy;
        vec2 p=coord*viewport;
        vec2 trace=wipeTrace(vec2(abs(p.x-.5*viewport.x)/geometryPx.z,coord.y));
        float row=coord.x<.5?.25:.75;
        float density=mix(weather.z,texture2D(water,vec2(trace.x,row)).r,trace.y);
        vec3 image=texture2D(view,coord).rgb;
        if(density<.019){gl_FragColor=vec4(image,1.);return;}
        float rain=weather.x,snow=weather.y;
        vec2 flow=vec2(p.x*.071,p.y*.009+time*.31);
        float streak=noise(flow);
        float fine=noise(p*.46);
        float grain=noise(vec2(p.x*.022,p.y*.034+time*.08));
        float edge=pow(clamp(length((coord-.5)*vec2(1.34,1.52)),0.,1.),2.);
        // 成片的水膜与细水痕以不同的速度向下滑，雾度随局部水量变化。
        float sheet=noise(vec2(p.x*.0064+grain*.19,p.y*.004+time*.028));
        float mist=density*(.38+.35*grain+.47*sheet+.20*edge);
        vec2 shift=vec2((streak-.5)*3.2,(grain-.5)*1.5)*rain;
        vec2 center=coord+shift*mist/viewport;
        vec2 delta=(.6+mist*3.3)*vec2(.88,1.11)/viewport;
        vec3 blurred=texture2D(view,center).rgb*.2;
        blurred+=(texture2D(view,center+delta).rgb+texture2D(view,center-delta).rgb+
                  texture2D(view,center+vec2(delta.x,-delta.y)).rgb+texture2D(view,center+vec2(-delta.x,delta.y)).rgb)*.113;
        vec2 arm=delta*1.65;
        blurred+=(texture2D(view,center+vec2(arm.x,0.)).rgb+texture2D(view,center-vec2(arm.x,0.)).rgb+
                  texture2D(view,center+vec2(0.,arm.y)).rgb+texture2D(view,center-vec2(0.,arm.y)).rgb)*.087;
        float haze=mist*(1.12*rain+.76*snow);
        vec3 color=mix(image,blurred,clamp(haze,0.,.94));
        vec3 light=mix(vec3(.48,.58,.64),vec3(.78,.87,.94),weather.w);
        color=mix(color,light,clamp(mist*(.17+.085*edge)*rain,0.,.3));
        color+=rain*mist*((streak-.45)*.045+(fine-.5)*.021);
        // 雪沿玻璃下缘、外角和刮片止点积聚，留下不规则的融水边缘。
        float baseSnow=1.-smoothstep(.017,.168+grain*.08,coord.y);
        float rimSnow=1.-smoothstep(.002,.061+grain*.03,min(coord.x,1.-coord.x));
        float ice=clamp(.15+edge*.2+.87*baseSnow+.68*rimSnow,0.,1.);
        float icePatch=smoothstep(.25,.68,.59*grain+.25*fine+.42*ice);
        vec3 crystal=mix(vec3(.68,.75,.80),vec3(.92,.966,1.),fine)*mix(.69,1.,weather.w);
        color=mix(color,crystal,min(.94,snow*density*(.097+ice*icePatch)));
        gl_FragColor=vec4(color,1.);
      }
    `,
  })

  constructor(renderer?:T.WebGLRenderer){
    this.texture.minFilter=this.texture.magFilter=T.LinearFilter
    this.texture.needsUpdate=true
    this.screen=new T.Mesh(this.plane,this.shader)
    this.screen.frustumCulled=false
    // 天气随机切换时不必等到雨点落下才提交编译。
    renderer?.compile(this.screen,this.camera)
  }

  update(dt:number,rain:number,snow:number,speed:number,from:WiperAngles,to:WiperAngles,reversed=false){
    const precipitation=Math.max(rain,snow)
    const deposit=(.195+speed*.006)*rain+(.117+speed*.004)*snow
    const drying=precipitation<.025 ? .66 : 0
    const change=(x:number)=>Math.max(0,Math.min(1,x+dt*(deposit*(1-.64*x)-drying)))
    if(this.exposure===0 && precipitation>.25){
      this.dampness.fill(.38)
      this.exposure=.38
    }
    this.exposure=change(this.exposure)
    if(precipitation>.01 || !this.exposure){
      this.rain=rain
      this.snow=snow
    }
    for(const side of ['left','right'] as const){
      const offset=side==='left'?0:sectors
      const low=Math.min(from[side],to[side])-1.15
      const high=reversed?fullSweep:Math.max(from[side],to[side])+1.15
      for(let i=0;i<sectors;i++){
        const angle=(i+.5)*fullSweep/sectors
        const wiped=(reversed || from[side]!==to[side]) && angle>=low && angle<=high
        const index=i+offset
        this.dampness[index]=wiped?0:change(this.dampness[index])
        this.mask[index]=Math.round(this.dampness[index]*255)
      }
    }
    this.texture.needsUpdate=true
    this.uniforms.time.value=(this.uniforms.time.value+dt)%7200
  }

  get load() {return this.exposure}
  get sectors(){return this.texture}
  get centerLoad() {
    const center=Math.floor(sectors*.46)
    return Math.max(this.dampness[center],this.dampness[sectors+center])
  }

  reset(){
    this.exposure=this.rain=this.snow=0
    this.dampness.fill(0)
    this.mask.fill(0)
    this.texture.needsUpdate=true
  }

  /** 在显存中读取刚渲染的场景。雨刮器、速度表和线路图保持清晰。 */
  render(renderer:T.WebGLRenderer,w:number,h:number,paneWidth:number,day:boolean) {
    if(!this.exposure || !w || !h)return
    renderer.getDrawingBufferSize(this.size)
    const {x,y}=this.size
    if(!this.frame || this.frame.image.width!==x || this.frame.image.height!==y){
      this.frame?.dispose()
      this.frame=new T.FramebufferTexture(x,y)
      this.frame.minFilter=this.frame.magFilter=T.LinearFilter
      this.uniforms.view.value=this.frame
    }
    this.uniforms.geometryPx.value.set(w,h,paneWidth)
    this.uniforms.weather.value.set(this.rain,this.snow,this.exposure,day?1:0)
    renderer.copyFramebufferToTexture(this.frame)
    const auto=renderer.autoClear
    renderer.autoClear=false
    renderer.render(this.screen,this.camera)
    renderer.autoClear=auto
  }

  release(){
    this.frame?.dispose()
    this.frame=undefined
    this.uniforms.view.value=null
  }

  dispose() {
    this.release()
    this.texture.dispose()
    this.plane.dispose()
    this.shader.dispose()
  }
}
