import type * as T from 'three'

/** 编译和首次使用是两步。提前分帧查询参数位置，避免首次看见站台或洞外时集中同步 GPU。 */
export class ProgramWarmup {
  private ready=new WeakSet<T.WebGLProgram>()
  private waiting:T.WebGLProgram[]=[]

  constructor(private renderer:T.WebGLRenderer,private camera:T.Camera,private scene:T.Scene){}

  prepare(area:T.Object3D=this.scene,shadows=this.renderer.shadowMap.enabled){
    const previous=this.renderer.shadowMap.enabled
    this.renderer.shadowMap.enabled=shadows
    try {
      void this.renderer.compileAsync(area,this.camera,this.scene).then(()=>{
        this.waiting=(this.renderer.info.programs??[]).filter(program=>!this.ready.has(program))
      }).catch(error=>console.warn('场景预编译中断，按需载入',error))
    } finally {
      this.renderer.shadowMap.enabled=previous
    }
  }

  bindNext(){
    const program=this.waiting.shift()
    // 换线后，已释放的旧材质不能再次查询。
    if(!program || program.usedTimes<=0)return
    program.getUniforms()
    this.ready.add(program)
  }
}
