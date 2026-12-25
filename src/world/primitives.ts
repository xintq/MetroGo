import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { scenePhoto } from './photo-loader'

export const PI = Math.PI
export const V = T.Vector3
export type XYZ = [number, number, number]
export type Tint = T.ColorRepresentation
export const mix = (a:number,b:number,t:number) => a+(b-a)*t
export const saturate = (x:number) => Math.min(1,Math.max(0,x))
export function smooth(x:number) {
  const t = saturate(x)
  return t*t*(3-2*t)
}
export function randomSeed(seed:number) {
  let n=seed|0
  return () => {
    n = (Math.imul(n,1664525) + 1013904223) | 0
    return (n>>>0)/4294967296
  }
}

export function paint(width: number, height: number, draw: (ctx: CanvasRenderingContext2D)=>void) {
  const canvas = document.createElement('canvas')
  canvas.width=width
  canvas.height=height
  const ctx=canvas.getContext('2d')!
  draw(ctx)
  const texture=new T.CanvasTexture(canvas)
  texture.colorSpace=T.SRGBColorSpace
  texture.anisotropy=4
  return texture
}

export function text(ctx:CanvasRenderingContext2D, value:string, x:number, y:number, size:number,
                     color:string, align:CanvasTextAlign='center', maxWidth?:number, weight=700) {
  ctx.fillStyle=color
  ctx.font=`${weight} ${size}px "PingFang SC","Microsoft YaHei",sans-serif`
  ctx.textAlign=align
  ctx.textBaseline='middle'
  if (maxWidth) ctx.fillText(value,x,y,maxWidth)
  else ctx.fillText(value,x,y)
}

export function release(group:T.Object3D) {
  group.traverse(object=>{
    if (object instanceof T.InstancedMesh) object.dispose()
  })
  group.removeFromParent()
}

/** 同一条线路的轨道、站台和车厢共享几何与材质。 */
export class Materials {
  box = new T.BoxGeometry()
  soft = new RoundedBoxGeometry(1,1,1,2,.14)
  bevel = new RoundedBoxGeometry(1,1,1,1,.045)
  cylinder = new T.CylinderGeometry(.5,.5,1,12)
  lens = new T.CylinderGeometry(.5,.5,1,36)
  pipe = new T.CylinderGeometry(.5,.5,1,7)
  sphere = new T.SphereGeometry(.5,12,8)
  leaves = new T.IcosahedronGeometry(.5,1)
  plane = new T.PlaneGeometry()
  lit = new T.MeshLambertMaterial()
  flat = new T.MeshBasicMaterial()
  metal = new T.MeshPhongMaterial({shininess:30,specular:0x505c6b})
  glass = new T.MeshPhongMaterial({
    transparent:true, opacity:.27, side:T.DoubleSide, depthWrite:false,
    shininess:14, specular:0x394751,
  })
  extra: T.BufferGeometry[]=[]
  constructor(private readonly onImageReady?:(texture:T.Texture)=>void,private readonly sharedImages?:Materials){
    this.glass.forceSinglePass=true
  }
  textures=new Map<string,T.Material>()
  private images=new Map<string,T.Texture>()

  get imagesReady(){
    for(const map of this.images.values())if(!map.image)return false
    return true
  }

  /** 供着色器共享的贴图随线路销毁。 */
  image(url:string,repeat=false):T.Texture {
    // 路网与电车街使用不同的净空着色器，沥青、坡地等原图由同一趟列车持有并释放。
    if(this.sharedImages)return this.sharedImages.image(url,repeat)
    let map=this.images.get(url)
    if(!map) {
      map=scenePhoto(url,texture=>{
        if(this.images.get(url)===texture)this.onImageReady?.(texture)
      })
      map.colorSpace=T.SRGBColorSpace
      map.anisotropy=4
      if(repeat)map.wrapS=map.wrapT=T.RepeatWrapping
      this.images.set(url,map)
    }
    return map
  }

  surface(key:string, make:()=>T.Texture, illuminated=false, transparent=false) {
    if (!this.textures.has(key)) {
      const map=make()
      const props={map,transparent,depthWrite:!transparent,side:T.DoubleSide}
      this.textures.set(key,illuminated ? new T.MeshBasicMaterial(props) : new T.MeshLambertMaterial(props))
    }
    return this.textures.get(key)!
  }

  dispose() {
    for(const obj of Object.values(this)){
      if (obj instanceof T.BufferGeometry || obj instanceof T.Material) obj.dispose()
    }
    for (const geometry of this.extra) geometry.dispose()
    for (const mat of this.textures.values()) {
      if ('map' in mat && mat.map instanceof T.Texture) mat.map.dispose()
      mat.dispose()
    }
    this.textures.clear()
    for(const map of this.images.values())map.dispose()
    this.images.clear()
  }
}

interface PartCollection {
  geometry:T.BufferGeometry
  material:T.Material
  transforms:T.Matrix4[]
  colors:Tint[]
  opacities?:number[]
}

// 透明实例的颜色属性归本批次所有。保留原始几何的引用，供离线复核识别柱、梁和管。
const sharedShapes=new WeakMap<T.BufferGeometry,T.BufferGeometry>()
export function originalShape(geometry:T.BufferGeometry){
  return sharedShapes.get(geometry)??geometry
}

function fadedParts(m:Materials,shape:T.BufferGeometry,solid:T.Material,opacities:number[]){
  const key='faded-parts-'+solid.id
  let material=m.textures.get(key)
  if(!material){
    material=solid.clone()
    material.transparent=true
    material.vertexColors=true
    material.alphaTest=.002
    material.forceSinglePass=true
    m.textures.set(key,material)
  }
  // Three.js 将实例本色乘以 RGBA 顶点色。只改变最后一个字节，不改动位置矩阵和共用形状。
  const geometry=shape.clone()
  sharedShapes.set(geometry,shape)
  const tint=new Uint8Array(opacities.length*4).fill(255)
  for(let i=0;i<opacities.length;i++)tint[i*4+3]=Math.round(255*saturate(opacities[i]))
  geometry.setAttribute('color',new T.InstancedBufferAttribute(tint,4,true))
  const mesh=new T.InstancedMesh(geometry,material,opacities.length)
  mesh.addEventListener('dispose',()=>geometry.dispose())
  return mesh
}

const up = new V(0,1,0)
const euler = new T.Euler()
const rotation = new T.Quaternion()
const vector = new V()
const scale = new V()
const start = new V()
const end = new V()

/** 先在局部坐标中放置零件，再按几何和材质合批，减少重复的 GPU 调用。 */
export class Batch {
  private collections = new Map<number, PartCollection>()
  private frame=new T.Matrix4()
  opacity=1
  constructor(public m:Materials) {}

  at(x=0,y=0,z=0,yaw=0,longitudinal=1,pitch=0) {
    this.frame.makeRotationFromEuler(euler.set(pitch,yaw,0,'YXZ'))
      .scale(vector.set(1,1,longitudinal)).setPosition(x,y,z)
    return this
  }

  private add(geometry:T.BufferGeometry,material:T.Material,color:Tint,pos:T.Vector3,q:T.Quaternion,size:T.Vector3) {
    const key=(geometry.id*1000000+material.id)*(this.opacity<1?-1:1)
    let record=this.collections.get(key)
    if (!record) {
      record={geometry,material,transforms:[],colors:[]}
      if(this.opacity<1)record.opacities=[]
      this.collections.set(key,record)
    }
    record.opacities?.push(this.opacity)
    record.colors.push(color)
    record.transforms.push(new T.Matrix4().compose(pos,q,size).premultiply(this.frame))
  }

  shape(geometry:T.BufferGeometry,material:T.Material,color:Tint,x:number,y:number,z:number,
        w:number,h:number,d:number,rx=0,ry=0,rz=0) {
    rotation.setFromEuler(euler.set(rx,ry,rz,'YXZ'))
    this.add(geometry,material,color,vector.set(x,y,z),rotation,scale.set(w,h,d))
  }

  box(color:Tint,x:number,y:number,z:number,w:number,h:number,d:number,material:T.Material=this.m.lit,ry=0,rx=0,rz=0) {
    this.shape(this.m.box,material,color,x,y,z,w,h,d,rx,ry,rz)
  }

  soft(color:Tint,x:number,y:number,z:number,w:number,h:number,d:number,material:T.Material=this.m.lit,ry=0,rx=0,rz=0) {
    this.shape(this.m.soft,material,color,x,y,z,w,h,d,rx,ry,rz)
  }

  panel(material:T.Material,x:number,y:number,z:number,w:number,h:number,ry=0,rx=0,fill:Tint=0xffffff) {
    this.shape(this.m.plane,material,fill,x,y,z,w,h,1,rx,ry)
  }

  pole(color:Tint,x:number,y:number,z:number,diameter:number,h:number,material:T.Material=this.m.lit,rx=0,rz=0) {
    this.shape(this.m.cylinder,material,color,x,y,z,diameter,h,diameter,rx,0,rz)
  }

  beam(color:Tint,a:XYZ,b:XYZ,diameter:number,material:T.Material=this.m.lit) {
    start.fromArray(a)
    end.fromArray(b)
    vector.subVectors(end,start)
    const length=vector.length()
    if (length<.0001) return
    rotation.setFromUnitVectors(up,vector.normalize())
    this.add(this.m.pipe,material,color,vector.addVectors(start,end).multiplyScalar(.5),rotation,scale.set(diameter,length,diameter))
  }

  ball(color:Tint,x:number,y:number,z:number,w:number,h:number,d:number,material:T.Material=this.m.lit) {
    this.shape(this.m.sphere,material,color,x,y,z,w,h,d)
  }

  finish(group:T.Object3D,cast=true,receive=true) {
    for(const {geometry,material,transforms,colors,opacities} of this.collections.values()){
      const mesh=opacities?fadedParts(this.m,geometry,material,opacities):
        new T.InstancedMesh(geometry,material,transforms.length)
      for(let i=0;i<transforms.length;i++){
        mesh.setMatrixAt(i,transforms[i])
        mesh.setColorAt(i,new T.Color(colors[i]))
      }
      mesh.castShadow=cast && !mesh.material.transparent && !(material instanceof T.MeshBasicMaterial)
      mesh.receiveShadow=receive && !mesh.material.transparent
      mesh.computeBoundingSphere()
      group.add(mesh)
    }
    this.collections.clear()
    this.opacity=1
    this.at()
    return group
  }
}

export function contact(m:Materials, wide=false) {
  return m.surface(wide?'underbody':'foot',()=>paint(128,128,c=>{
    for (let i=0;i<32;i++) {
      const t=i/31
      c.fillStyle=wide?'rgba(6,17,25,.033)':'rgba(6,17,25,.012)'
      c.beginPath()
      c.roundRect(2+i,2+i,124-2*i,124-2*i,wide?12-t*8:61-i)
      c.fill()
    }
  }),true,true)
}

export function glow(m:Materials) {
  return m.surface('halo',()=>paint(128,128,c=>{
    const radial=c.createRadialGradient(64,64,1,64,64,64)
    radial.addColorStop(0,'rgba(255,255,255,1)')
    radial.addColorStop(.15,'rgba(255,255,255,.55)')
    radial.addColorStop(.38,'rgba(255,255,255,.15)')
    radial.addColorStop(1,'rgba(255,255,255,0)')
    c.fillStyle=radial
    c.fillRect(0,0,128,128)
  }),true,true)
}
