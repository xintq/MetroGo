/** 用户亲自选中的门声只保存在当前站点的浏览器存储，绝不随调度快照发送。 */
export type DoorAction = 'open' | 'close'
export interface CustomSound {
  samples:Float32Array
  sampleRate:number
}

let connection:Promise<IDBDatabase>|undefined
function localDatabase() {
  if(!connection) {
    connection=new Promise<IDBDatabase>((resolve,reject)=>{
      const request=indexedDB.open('metro-recordings',1)
      request.onupgradeneeded=()=>request.result.createObjectStore('doors')
      request.onsuccess=()=>resolve(request.result)
      request.onerror=()=>reject(request.error)
    })
  }
  return connection
}

export async function savedSound(line:string,action:DoorAction) {
  const db=await localDatabase()
  return new Promise<CustomSound|undefined>((resolve,reject)=>{
    const request=db.transaction('doors').objectStore('doors').get(line+'-'+action)
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}

export async function changeSound(line:string,action:DoorAction,sound?:CustomSound) {
  const db=await localDatabase()
  const key=line+'-'+action
  return new Promise<void>((resolve,reject)=>{
    const transaction=db.transaction('doors','readwrite')
    const table=transaction.objectStore('doors')
    if(sound)table.put(sound,key)
    else table.delete(key)
    transaction.oncomplete=()=>resolve()
    transaction.onabort=()=>reject(transaction.error)
  })
}

export function asBuffer(ctx:AudioContext,clip:CustomSound) {
  const buffer=ctx.createBuffer(1,clip.samples.length,clip.sampleRate)
  buffer.getChannelData(0).set(clip.samples)
  return buffer
}
