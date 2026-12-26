#!/usr/bin/env bun
/** 只读检查正式入口、网页依赖、媒体随机读取和发布资源。--full 额外逐字节核对文件摘要。 */
import { strict as assert } from 'node:assert'
import { createReadStream } from 'node:fs'
import { join,resolve } from 'node:path'
import { engines, version as appVersion } from '../package.json'

const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const root=resolve(import.meta.dir,'..')
const source=join(root,'public')
const published=join(root,'dist')
const full=process.argv.includes('--full')
const assets=new Set<string>()
const files=[...new Bun.Glob('**/*').scanSync({cwd:source,onlyFiles:true})].sort()
const audio=files.filter(name=>name.startsWith('audio/') && name.endsWith('.mp3'))
const rides=files.filter(name=>name.startsWith('rides/') && name.endsWith('.mp4'))

async function digest(file:string) {
  const hasher=new Bun.CryptoHasher('sha256')
  for await(const part of createReadStream(file,{highWaterMark:1024*1024}))hasher.update(part)
  return hasher.digest('hex')
}

const health=await (await fetch(new URL('/api/health',site))).json() as {service:string;appVersion:string;bunVersion:string;media:number}
assert.equal(health.service,'metro-driver')
assert.equal(health.appVersion,appVersion,'运行中的游戏版本与 package.json 不一致')
assert.ok(health.bunVersion && Bun.semver.satisfies(health.bunVersion,engines.bun),'运行中的 Bun 版本不满足 package.json 要求')
assert.equal(health.media,audio.length)
const pages = ['index.html']
if (await Bun.file(join(root, 'recorder.html')).exists()) pages.push('recorder.html')
for(const name of pages){
  const page=await fetch(new URL(name==='index.html'?'/':'/recorder.html?line=dl5',site))
  assert.equal(page.status,200)
  const html=await page.text()
  assert.equal(html,await Bun.file(join(published,name)).text())
  const entries=[...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)]
  assert(entries.length>=2,name+' 缺少构建入口')
  for(const entry of entries)assets.add(entry[1])
}
for(const resource of assets){
  const response=await fetch(new URL(resource,site))
  assert.equal(response.status,200,resource)
  const body=await response.bytes()
  assert.equal(body.length,Bun.file(join(published,resource)).size,resource)
  if(!/\.(?:js|css)$/.test(resource))continue
  for(const hit of new TextDecoder().decode(body).matchAll(/(?:\/assets\/|\.\/)([\w-]+\.(?:json|js|css|woff2?))\b/g)){
    assets.add('/assets/'+hit[1])
  }
}

for(const name of [...audio,...rides]){
  const url=new URL('/'+name,site)
  const file=Bun.file(join(published,name))
  const meta=await fetch(url,{method:'HEAD'})
  assert.equal(meta.status,200,name)
  assert.equal(meta.headers.get('accept-ranges'),'bytes',name)
  assert.equal(Number(meta.headers.get('content-length')),file.size,name)
  assert(meta.headers.get('content-type')?.startsWith(name.endsWith('mp4')?'video/':'audio/'),name)
  // 取文件中部，验证拖动实拍进度或跳到广播片段时能按字节读取。
  const offset=Math.floor(file.size*.51)
  const response=await fetch(url,{headers:{Range:`bytes=${offset}-${offset+1023}`}})
  assert.equal(response.status,206,name)
  assert.equal(response.headers.get('content-range'),`bytes ${offset}-${offset+1023}/${file.size}`)
  assert.deepEqual(await response.bytes(),await file.slice(offset,offset+1024).bytes(),name)
}
console.log(pages.length,'个页面引用',assets.size,'个构建文件，',audio.length,'条音轨和',rides.length,'段视频的分段读取通过')

let originalBytes=0
let compressedBytes=0
for(const name of ['network','tracks','places','announcements']) {
  const resource='api/'+name+'.json'
  const url=new URL(resource,site)
  const original=await Bun.file(join(source,resource)).bytes()
  const headers={'Accept-Encoding':'gzip'}
  const packed=await fetch(url,{headers,decompress:false})
  assert.equal(packed.status,200,resource)
  assert.equal(packed.headers.get('content-encoding'),'gzip')
  assert.equal(packed.headers.get('vary'),'Accept-Encoding')
  const bytes=await packed.bytes()
  assert.deepEqual(Bun.gunzipSync(bytes),original,resource)
  originalBytes+=original.length
  compressedBytes+=bytes.length
  const etag=packed.headers.get('etag')
  assert.ok(etag)
  const cached=await fetch(url,{headers:{...headers,'If-None-Match':etag}})
  assert.equal(cached.status,304)
  const plain=await fetch(url,{method:'HEAD',headers:{'Accept-Encoding':'gzip;q=0','If-None-Match':etag}})
  assert.equal(plain.status,200)
  assert.equal(plain.headers.get('content-encoding'),null)
  assert.equal(Number(plain.headers.get('content-length')),original.length)
  const range=await fetch(url,{headers:{...headers,Range:'bytes=10-39'}})
  assert.equal(range.status,206)
  assert.equal(range.headers.get('content-encoding'),null)
  assert.deepEqual(await range.bytes(),original.slice(10,40))
}
assert.ok(compressedBytes<originalBytes)
console.log('启动数据压缩、缓存和分段读取通过，传输字节',originalBytes,'→',compressedBytes)

let bytes=0
let maps=0
let next=0
async function verifyFiles() {
  while(next<files.length){
    const name=files[next++]
    const from=join(source,name)
    const to=join(published,name)
    const size=Bun.file(from).size
    assert(Bun.file(to).size===size && size>0,name+' 发布文件缺失或长度不符')
    if(full){
      const [original,output]=await Promise.all([digest(from),digest(to)])
      assert.equal(output,original,name+' 发布摘要不符')
      // 驾驶路网、地形与站区成套更新，核实已启动的 Bun 进程从同一版目录提供它们。
      if(/^api\/(?:paving|scenes|places|parks|woodland)\/[^/]+\.gz$/.test(name)){
        const reply=await fetch(new URL('/'+name,site),{cache:'no-store'})
        assert.equal(reply.status,200,name+' 地图请求失败')
        const served=new Bun.CryptoHasher('sha256').update(await reply.bytes()).digest('hex')
        assert.equal(served,original,name+' 网页收到的地图与发布版本不同')
        maps++
      }
    }
    bytes+=size
  }
}
await Promise.all([verifyFiles(),verifyFiles()])
if(full)console.log('通过网页地址逐个核对',maps,'个行车、站区及绿化图层')
console.log('已核对',files.length,'个资源，',bytes,'字节，',full?'SHA-256 全部一致':'文件长度全部一致')
