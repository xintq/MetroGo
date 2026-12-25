import * as T from 'three'
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js'

/** 机械主控手柄独立于前方的三维镜头，实拍模式下也能操作。只在换档和尺寸变化时重绘。 */
export class MasterHandle {
  private scene=new T.Scene()
  private view=new T.OrthographicCamera(-1,1,1,-1,.1,10)
  private renderer:T.WebGLRenderer
  private shaft=new T.Group()
  private grip=new T.Group()
  private shadow:T.Mesh
  private current=0
  private target=0
  private frame=0

  constructor(private canvas:HTMLCanvasElement) {
    this.renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'low-power'})
    this.renderer.setClearColor(0,0)
    this.view.position.z=5
    this.scene.add(new T.HemisphereLight(0xe4f8ff,0x8292ae,1.42))
    const key=new T.DirectionalLight(0xfff8ea,2.52)
    key.position.set(-2,3.8,3.9)
    const rim=new T.DirectionalLight(0xb8deff,2.8)
    rim.position.set(1.3,1.5,-1)
    this.scene.add(key,rim,this.shaft,this.grip)

    const alloy=new T.MeshPhongMaterial({color:0x9ca9ad,specular:0xffffff,shininess:54})
    const steel=new T.MeshPhongMaterial({color:0x47535d,specular:0xbfd2d8,shininess:43})
    const rubber=new T.MeshPhongMaterial({color:0x20262c,specular:0x6a737c,shininess:24})
    const inset=new T.MeshPhongMaterial({color:0x0c1115,specular:0x354047,shininess:10})
    const ivory=new T.MeshPhongMaterial({color:0xe6e1d1,specular:0xeee7d6,shininess:22})
    const cap=new T.MeshPhongMaterial({color:0xffae35,specular:0xf9cb72,shininess:30})
    function block(group:T.Group,material:T.Material,w:number,h:number,d:number,r:number,x:number,y:number,z:number){
      const shape=new T.Mesh(new RoundedBoxGeometry(w,h,d,4,r),material)
      shape.position.set(x,y,z)
      group.add(shape)
    }
    function cylinder(group:T.Group,material:T.Material,top:number,bottom:number,length:number,z:number){
      const shaft=new T.Mesh(new T.CylinderGeometry(top,bottom,length,36),material)
      shaft.rotation.x=Math.PI*.5
      shaft.position.z=z
      group.add(shaft)
    }
    this.shaft.position.set(0,-.17,-.41)
    cylinder(this.shaft,steel,.052,.065,1.05,.51)
    cylinder(this.shaft,alloy,.049,.05,.79,.60)
    for(let i=0;i<5;i++){
      const radius=.128-.013*i
      cylinder(this.shaft,rubber,radius*.92,radius,.044,.035+i*.047)
    }
    cylinder(this.shaft,steel,.086,.084,.09,.89)
    cylinder(this.shaft,alloy,.094,.094,.022,.94)

    // 从侧剖面旋转成带掌托的防滑握把。锁紧环、端盖和警惕按钮随轴共同转动。
    const shape=[
      [-.51,.051],[-.508,.102],[-.482,.143],[-.43,.166],[-.37,.166],[-.31,.155],
      [-.13,.145],[.13,.145],[.31,.155],[.37,.166],[.43,.166],[.482,.143],[.508,.102],[.51,.051],
    ]
    const barrel=new T.Mesh(new T.LatheGeometry(shape.map(([x,r])=>new T.Vector2(r,x)),44),rubber)
    barrel.rotation.z=Math.PI*.5
    this.grip.add(barrel)
    for(const sign of [-1,1]){
      for(const [x,r,thickness,mat] of [
        [.463,.153,.008,steel],[.49,.128,.009,alloy],[.29,.155,.006,inset],
        [.26,.153,.006,inset],[.23,.152,.006,inset],[.20,.15,.006,inset],
      ] as const){
        const ring=new T.Mesh(new T.TorusGeometry(r,thickness,8,36),mat)
        ring.rotation.y=Math.PI/2
        ring.position.x=sign*x
        this.grip.add(ring)
      }
      const end=new T.Mesh(new T.CylinderGeometry(.104,.105,.044,32),steel)
      end.rotation.z=sign*Math.PI/2
      end.position.x=sign*.51
      this.grip.add(end)
    }
    block(this.grip,steel,.28,.324,.282,.066,0,0,0)
    block(this.grip,inset,.219,.248,.067,.028,0,0,.132)
    block(this.grip,ivory,.18,.045,.02,.012,0,0,.167)
    block(this.grip,cap,.28,.086,.144,.035,-.297,.114,.044)
    const shadowMaterial=new T.ShaderMaterial({
      transparent:true,depthWrite:false,
      vertexShader:`varying vec2 coords; void main(){coords=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader:`varying vec2 coords;void main(){float a=1.-smoothstep(.2,.52,length(coords-.5));gl_FragColor=vec4(.008,.015,.022,.8*a);}`,
    })
    this.shadow=new T.Mesh(new T.PlaneGeometry(1.42,.61),shadowMaterial)
    this.scene.add(this.shadow)
    new ResizeObserver(()=>this.resize()).observe(canvas)
    this.resize()
  }
  private resize(){
    const w=this.canvas.clientWidth,h=this.canvas.clientHeight
    if(!w||!h)return
    this.renderer.setPixelRatio(Math.min(2.4,Math.max(1.5,devicePixelRatio)))
    this.renderer.setSize(w,h,false)
    const ratio=w/h
    this.view.left=-ratio*.924
    this.view.right=ratio*1.076
    this.view.updateProjectionMatrix()
    this.grip.scale.x=this.shadow.scale.x=Math.min(1.34,ratio*1.54)
    this.draw()
  }
  private draw(){
    const y=-this.current*.1925
    const theta=Math.asin((y-this.shaft.position.y)/1.07)
    this.shaft.rotation.x=-theta
    this.grip.position.set(0,y,this.shaft.position.z+1.07*Math.cos(theta))
    this.grip.rotation.x=-theta*.76
    this.shadow.position.set(.03,y-.087,-.62)
    this.renderer.render(this.scene,this.view)
  }
  move(notch:number,animate:boolean){
    if(notch===this.target)return
    this.target=notch
    if(this.frame)cancelAnimationFrame(this.frame)
    const start=performance.now(),from=this.current
    const duration=animate?Math.min(190,72+Math.abs(from-notch)*19):0
    const update=(now:number)=>{
      const progress=duration?Math.min(1,Math.max(0,(now-start)/duration)):1
      this.current=from+(this.target-from)*progress*(2-progress)
      this.draw()
      this.frame=progress<1?requestAnimationFrame(update):0
    }
    update(start)
  }
}
