import * as T from 'three'

/** 附着物固定在每块玻璃本地坐标系。车门开合时随门扇移动，窗框以内的乘客不会沾上雨雪。 */
export const sideWeather={
  rain:{value:0},snow:{value:0},time:{value:0},
  outside:{value:null as T.FramebufferTexture|null},pixels:{value:new T.Vector2()},
}
let pending=false

/** 每次换车、手选天气和进入实拍时重置。列车自然穿过洞口则保留并逐渐消退。 */
export class SideDeposits {
  private last=0
  private conditions=''
  reset() {
    this.last=0
    sideWeather.rain.value=0
    sideWeather.snow.value=0
    prepareSideView(false)
  }
  update(rain:number,snow:number,conditions:string,now=performance.now()*.001) {
    const dt=Math.max(0,Math.min(.1,now-this.last))
    const reset=!this.last || conditions!==this.conditions
    this.last=now
    this.conditions=conditions
    sideWeather.time.value=(sideWeather.time.value+dt)%86400
    const change=(current:number,amount:number,dryRate:number)=>{
      if(reset)return amount
      if(current<amount)return Math.min(amount,current+dt*1.25)
      return Math.max(amount,current-dt*dryRate)
    }
    sideWeather.rain.value=change(sideWeather.rain.value,rain,.65)
    sideWeather.snow.value=change(sideWeather.snow.value,snow,.46)
  }
}

/** 客室的所有窗共用一次显存拷贝。晴天、隧道或转到其他视角时不保留全屏纹理。 */
export function prepareSideView(active:boolean) {
  pending=active && sideWeather.rain.value+sideWeather.snow.value>.01
  if(pending || !sideWeather.outside.value)return
  sideWeather.outside.value.dispose()
  sideWeather.outside.value=null
  sideWeather.pixels.value.set(0,0)
}

/** 透明客窗绘制前，窗外环境、不透明的乘客和窗框已写入颜色和深度缓冲。 */
export function copySideView(renderer:T.WebGLRenderer) {
  if(!pending || renderer.getRenderTarget())return
  pending=false
  const {x,y}=renderer.getDrawingBufferSize(sideWeather.pixels.value)
  let frame=sideWeather.outside.value
  if(!frame || frame.image.width!==x || frame.image.height!==y){
    frame?.dispose()
    frame=new T.FramebufferTexture(x,y)
    frame.magFilter=frame.minFilter=T.LinearFilter
    sideWeather.outside.value=frame
  }
  renderer.copyFramebufferToTexture(frame)
}

export function wetWindows(shader:T.WebGLProgramParametersWithUniforms) {
  shader.uniforms.windowRain=sideWeather.rain
  shader.uniforms.windowSnow=sideWeather.snow
  shader.uniforms.windowTime=sideWeather.time
  shader.uniforms.outsideFrame=sideWeather.outside
  shader.uniforms.windowPixels=sideWeather.pixels
  shader.vertexShader='varying vec3 pane; varying vec2 paneUV;\n'+shader.vertexShader
  shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',`
    #include <begin_vertex>
    pane=vec3(position.xy,0.);
    paneUV=uv;
    #ifdef USE_INSTANCING
      // 有轨电车窗用缩放的平面，按实例的宽高还原尺度，保持雪花形状。
      pane.xy*=vec2(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz));
      pane.z=fract(dot(instanceMatrix[3].xz,vec2(.219,.394)));
    #endif
  `)
  shader.fragmentShader=`
    varying vec3 pane;
    varying vec2 paneUV;
    uniform float windowRain, windowSnow, windowTime;
    uniform sampler2D outsideFrame;
    uniform vec2 windowPixels;
    vec3 paneSeed(vec2 cell) {
      vec3 p=fract(vec3(cell.xyx)*vec3(.1031,.1030,.0973));
      p+=dot(p,p.yzx+33.33);
      return fract((p.xxy+p.yzz)*p.zyx);
    }
    // 返回水珠的高光和遮光，靠近镜头才显示水珠的明暗边缘。
    vec2 beads(vec2 uv,float moving,float aa){
      vec3 seed=paneSeed(floor(uv));
      vec2 p=fract(uv)-.24-.52*seed.xy;
      p.y*=1.-.44*moving;
      float radius=.034+.105*seed.z*seed.z;
      float r=length(p);
      float body=1.-smoothstep(radius-aa,radius+aa,r);
      float shine=1.-smoothstep(.0,radius*.54+aa,length(p+vec2(.28,-.45)*radius));
      float streak=(1.-smoothstep(.008,.04+aa,abs(p.x)))*smoothstep(.0,.06,p.y);
      return vec2(shine+.24*streak*moving,body*(.7+min(.3,r/radius*.3)));
    }
    float crystal(vec2 uv,float aa) {
      vec3 seed=paneSeed(floor(uv));
      vec2 p=fract(uv)-.23-.54*seed.xy;
      // 玻璃上的雪晶有的保持分枝，有的和融水粘成不对称的小团。
      p.y*=.82+.37*seed.x;
      float angle=atan(p.y,p.x)+seed.y*9.;
      float r=length(p);
      float radius=(.041+.124*seed.z*seed.z)*(1.+.13*sin(5.*angle+seed.z*7.)+.07*sin(2.*angle));
      float spoke=abs(sin(3.*angle))*r;
      float arms=1.-smoothstep(.011,.029+aa,spoke);
      float core=1.-smoothstep(.14*radius,.88*radius+aa,r);
      float outer=1.-smoothstep(.72*radius-aa,radius+aa,r);
      float branches=mix(.22,.72,smoothstep(.48,1.,seed.x));
      return outer*mix(.56+.42*core,.13+.87*arms,branches)*(.76+.24*seed.y);
    }
  `+shader.fragmentShader
  shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
    float closeUp=1.-smoothstep(2.,11.,length(vViewPosition));
    float pixelWidth=max(fwidth(pane.x),fwidth(pane.y));
    float cleanDetail=0.;
    if((windowRain+windowSnow)*closeUp>.003) {
      vec2 origin=pane.xy+vec2(pane.z*3.1,pane.z*8.6);
      float aa=clamp(pixelWidth*8.,.01,.087);
      float beadsNear=closeUp*(1.-smoothstep(.005,.015,pixelWidth));
      if(windowRain>.005){
        vec2 wet=beads(origin*18.,0.,aa);
        vec2 moving=origin*11.;
        float flow=.24+.91*paneSeed(vec2(floor(moving.x),pane.z)).x;
        moving.y+=windowTime*flow;
        wet+=beads(moving,1.,aa);
        float highlight=clamp(wet.x*beadsNear*windowRain,0.,1.);
        float dark=clamp(wet.y*beadsNear*windowRain,0.,1.);
        cleanDetail=max(dark,highlight);
        outgoingLight=mix(outgoingLight,vec3(.06,.13,.2),dark*.89);
        outgoingLight=mix(outgoingLight,vec3(.95,.99,1.),highlight);
        diffuseColor.a+=.067*closeUp*windowRain+.29*dark+.49*highlight;
      }
      if(windowSnow>.005){
        float snow=crystal(origin*12.,aa)*beadsNear;
        // 下窗角容易堆雪，融化处留一条略暗的水线。用玻璃的 UV 定位不同车型的窗沿。
        float end=1.-smoothstep(.0,.13,min(paneUV.x,1.-paneUV.x));
        float grain=mix(paneSeed(floor(origin*145.)).x,.5,smoothstep(.003,.01,pixelWidth));
        float ridge=.078+.055*end+.012*sin(origin.x*21.)+.007*sin(origin.x*47.)+.012*(grain-.5);
        float above=paneUV.y-ridge*sqrt(windowSnow);
        float frost=(1.-smoothstep(-.024,.008,above))*closeUp;
        float thaw=(1.-smoothstep(.0,.012,abs(above-.005)))*windowSnow*closeUp;
        float settled=clamp((snow+.86*frost)*windowSnow,0.,1.);
        cleanDetail=max(cleanDetail,max(settled,thaw*.42));
        vec3 crystalTint=mix(vec3(.44,.55,.69),vec3(.90,.95,.99),clamp(lightOutside+.24,0.,1.));
        outgoingLight=mix(outgoingLight,vec3(.18,.25,.31),thaw*.34);
        outgoingLight=mix(outgoingLight,crystalTint*(.89+.15*grain),settled);
        diffuseColor.a+=settled*.8+windowSnow*.032*closeUp+thaw*.11;
      }
      diffuseColor.a=min(.97,diffuseColor.a);
    }
    #include <opaque_fragment>
  `)
  shader.fragmentShader=shader.fragmentShader.replace('#include <colorspace_fragment>',`
    #include <colorspace_fragment>
    // 在玻璃片元内偏移采样，保留近处雨珠的轮廓。车内人物由原来的深度关系遮挡。
    if(windowPixels.x>0. && closeUp>.08) {
      vec2 uv=gl_FragCoord.xy/windowPixels;
      vec2 stripe=pane.xy*vec2(34.,3.)+vec2(pane.z*16.,windowTime*.23);
      float waviness=sin(stripe.x+sin(stripe.y)*.87);
      float fog=closeUp*(windowRain*.76+windowSnow*.49)*(1.-.84*cleanDetail);
      vec2 bend=vec2(waviness,sin(stripe.x*.55+stripe.y))*.68*windowRain;
      vec2 at=uv+bend/windowPixels;
      vec2 stepPx=clamp(windowPixels.y/610.,.78,1.55)*(1.8+1.12*fog)/windowPixels;
      vec3 smeared=texture2D(outsideFrame,at).rgb*.16;
      smeared+=(texture2D(outsideFrame,at+stepPx).rgb+texture2D(outsideFrame,at-stepPx).rgb+
                texture2D(outsideFrame,at+vec2(stepPx.x,-stepPx.y)).rgb+texture2D(outsideFrame,at+vec2(-stepPx.x,stepPx.y)).rgb)*.12;
      vec2 axis=stepPx*1.6;
      smeared+=(texture2D(outsideFrame,at+vec2(axis.x,0.)).rgb+texture2D(outsideFrame,at-vec2(axis.x,0.)).rgb+
                texture2D(outsideFrame,at+vec2(0.,axis.y)).rgb+texture2D(outsideFrame,at-vec2(0.,axis.y)).rgb)*.09;
      smeared=mix(smeared,vec3(.69,.78,.85),fog*(.155+.047*waviness));
      gl_FragColor.rgb=mix(gl_FragColor.rgb,smeared,.81*(1.-cleanDetail));
      gl_FragColor.a=min(.97,gl_FragColor.a+fog*.72);
    }
  `)
}
