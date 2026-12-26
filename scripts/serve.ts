#!/usr/bin/env bun
import { join, resolve } from 'node:path'
import { version as appVersion } from '../package.json'
import { createSession } from './simulation'

const host='127.0.0.1'
const root=resolve(import.meta.dir,Bun.env.METRO_STATIC??'../dist')
const port=Number(Bun.env.METRO_PORT ?? 5188)
if (!Number.isInteger(port) || port<1 || port>65535) throw new Error('METRO_PORT 必须为有效端口')
if (!await Bun.file(join(root,'index.html')).exists()) {
  console.error('尚未生成网页。请先运行 bun run build。')
  process.exit(1)
}

const media=[...new Bun.Glob('audio/**/*.mp3').scanSync({cwd:root,onlyFiles:true,followSymlinks:true})].length
const homepage=`http://${host}:${port}/`
const plain=(msg:string,status:number)=>new Response(msg,{status,headers:{'Content-Type':'text/plain; charset=utf-8'}})

function acceptsGzip(request:Request) {
  const encodings=request.headers.get('accept-encoding')??''
  return encodings.toLowerCase().split(',').some(entry=>{
    const [encoding,quality]=entry.trim().split(/\s*;\s*q\s*=\s*/)
    return encoding==='gzip' && (quality===undefined || Number(quality)>0)
  })
}

async function staticFile(request:Request,resource:string) {
  const valid=/^\/(?:[\w-]+\/)*[\w-][\w.-]*$/.test(resource)
  if(!valid || resource.includes('..')) return plain('没有找到这项游戏资源',404)
  const file=Bun.file(join(root,resource))
  if (!await file.exists()) return plain('资源不存在，请刷新游戏',404)
  const headers=new Headers({
    'Content-Type':file.type || 'application/octet-stream',
    'Cache-Control':resource.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-cache',
    'Accept-Ranges':'bytes',
  })
  let body=file
  const dataset=/^\/api\/([\w-]+\.json)$/.exec(resource)
  if(dataset && file.size>=1024) {
    headers.set('Vary','Accept-Encoding')
    if(!request.headers.has('range') && acceptsGzip(request)) {
      const packed=Bun.file(join(root,'.gzip',dataset[1]+'.gz'))
      if(await packed.exists() && packed.lastModified===file.lastModified) {
        body=packed
        headers.set('Content-Encoding','gzip')
      }
    }
  }
  const etag=`"${file.size.toString(16)}-${file.lastModified.toString(16)}${body===file?'':'-gzip'}"`
  headers.set('ETag',etag)
  if(request.headers.get('if-none-match')===etag) return new Response(null,{status:304,headers})
  const range=request.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/)
  if (range) {
    const start=Number(range[1])
    const end=range[2]?Math.min(Number(range[2]),file.size-1):file.size-1
    if(start>end) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${file.size}`}})
    headers.set('Content-Range',`bytes ${start}-${end}/${file.size}`)
    headers.set('Content-Length',String(end-start+1))
    return new Response(request.method==='HEAD'?null:file.slice(start,end+1),{status:206,headers})
  }
  headers.set('Content-Length',String(body.size))
  return new Response(request.method==='HEAD'?null:body,{headers})
}

interface Session {sim?:ReturnType<typeof createSession>}
const server=Bun.serve({
  hostname:host,port,
  websocket:{
    data:{} as Session,
    idleTimeout:0,
    open(ws){
      ws.data.sim=createSession(message=>{ws.sendText(message)})
    },
    message(ws,data){
      try {ws.data.sim?.receive(String(data))}
      catch {ws.close(1003,'无效的驾驶指令')}
    },
    close(ws){ws.data.sim?.close()},
  },
  fetch(request,server) {
    if(request.method!=='GET' && request.method!=='HEAD') return plain('仅支持读取',405)
    const resource=new URL(request.url).pathname
    if(resource==='/simulation'){
      if(server.upgrade(request,{data:{}})) return
      return plain('请使用 WebSocket 连接',426)
    }
    if(resource==='/api/health') {
      return Response.json({service:'metro-driver',version:1,appVersion,bunVersion:Bun.version,media},{
        headers:{'Cache-Control':'no-store'},
      })
    }
    return staticFile(request, resource==='/'?'/index.html':resource)
  },
})
console.log(`地铁出发！ MetroGo! v${appVersion} 已启动  ${homepage}\n本机运行中，按 Ctrl+C 可停止服务。`)
if (Bun.argv.includes('--open') && process.platform==='darwin') Bun.spawn(['/usr/bin/open',homepage])
process.on('SIGINT',()=>{void server.stop(true)})
process.on('SIGTERM',()=>{void server.stop(true)})
