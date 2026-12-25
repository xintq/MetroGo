import * as T from 'three'

async function bitmap(url:string,flipY:boolean) {
  const response=await fetch(url)
  if(!response.ok)throw Error(`贴图 ${url} 返回 HTTP ${response.status}`)
  return createImageBitmap(await response.blob(),{
    imageOrientation:flipY?'flipY':'none',
    premultiplyAlpha:'none',
    colorSpaceConversion:'none',
  })
}

/** 楼面、车身和树冠可能在同一帧第一次进入视野。先异步解码，材质保留自己的纹理对象。 */
export function scenePhoto(url:string,onLoad?:(texture:T.Texture)=>void) {
  if(typeof createImageBitmap!=='function')return new T.TextureLoader().load(url,onLoad)
  const texture=new T.Texture()
  let disposed=false
  let loaded:ImageBitmap|undefined
  texture.addEventListener('dispose',()=>{
    disposed=true
    loaded?.close()
    loaded=undefined
  })
  const ready=(image:ImageBitmap|HTMLImageElement)=>{
    if(disposed){
      if('close' in image)image.close()
      return
    }
    if('close' in image)loaded=image
    texture.image=image
    texture.needsUpdate=true
    onLoad?.(texture)
  }
  void bitmap(url,true).then(ready,()=>{
    if(!disposed)new T.ImageLoader().load(url,ready,undefined,error=>console.warn('街景贴图未能载入',url,error))
  })
  return texture
}

/** 先在浏览器的图片解码线程处理方向，再分帧上传。避免初次进入某个站台时同时上传几十张贴图。 */
export async function decodePhoto(url:string,flipY:boolean) {
  let texture:T.Texture
  if(typeof createImageBitmap==='function'){
    const image=await bitmap(url,flipY)
    texture=new T.Texture(image)
    texture.addEventListener('dispose',()=>image.close())
  }else{
    texture=await new T.TextureLoader().loadAsync(url)
    texture.flipY=flipY
  }
  texture.colorSpace=T.SRGBColorSpace
  texture.needsUpdate=true
  return texture
}

interface Pending {texture:T.Texture;done:()=>void}
const pending:Pending[]=[]
export function queuePhoto(texture:T.Texture){
  return new Promise<void>(resolve=>{
    // 快速换车时，尚未上传的车身贴图可能已经跟着旧车辆释放。
    const cancel=()=>{
      const index=pending.indexOf(item)
      if(index>=0)pending.splice(index,1)
      item.done()
    }
    const item={texture,done:()=>{
      texture.removeEventListener('dispose',cancel)
      resolve()
    }}
    texture.addEventListener('dispose',cancel)
    pending.push(item)
  })
}
export function uploadPhoto(renderer:Pick<T.WebGLRenderer,'initTexture'>){
  const next=pending.shift()
  if(!next)return false
  renderer.initTexture(next.texture)
  next.done()
  return true
}
