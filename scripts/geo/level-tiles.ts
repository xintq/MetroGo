import {join} from 'node:path'
import {rename} from 'node:fs/promises'
import {gzipSync,gunzipSync} from 'node:zlib'
import {groundAt,type GeoTile} from '../../src/world/street-projection.ts'

export async function save(file:string,raw:Uint8Array){
  const next=file+'.next'
  await Bun.write(next,gzipSync(raw,{level:5}))
  await rename(next,file)
}

/** 同一全局网格编号的两条边、四个角必须取同一个最小值。 */
export function stitch(tiles:Record<string,GeoTile>) {
  const edges=new Map<number,[GeoTile,number][]>()
  function mark(tile:GeoTile,index:number,u:number,v:number) {
    const key=u*10_000_000+v
    if(!edges.has(key))edges.set(key,[])
    edges.get(key)!.push([tile,index])
  }
  for(const [key,tile] of Object.entries(tiles)){
    if(tile.slopes)throw new Error('请先校正底图路床，再细分站区坡地。细格路面请运行 station_relief/settle.ts')
    const [x,y]=key.split('-').map(Number)
    const n=Math.round(Math.sqrt(tile.e.length))-1
    for(let i=0;i<=n;i++) {
      mark(tile,i,x*n+i,y*n)
      mark(tile,n*(n+1)+i,x*n+i,y*n+n)
      if(i>0 && i<n) {
        mark(tile,i*(n+1),x*n,y*n+i)
        mark(tile,i*(n+1)+n,x*n+n,y*n+i)
      }
    }
  }
  for(const near of edges.values()){
    const common=Math.min(...near.map(([tile,index])=>tile.e[index]))
    for(const [tile,index] of near)tile.e[index]=common
  }
}

export async function adjustTrees(tiles:Record<string,GeoTile>,root:string,changedTiles?:Set<GeoTile>){
  let changed=0,uncovered=0
  const list=Object.values(tiles)
  function sample(tile:GeoTile,x:number,z:number){
    const value=groundAt(tile,x,z)
    if(value!==undefined)return value
    for(const other of list){
      const h=groundAt(other,x,z)
      if(h!==undefined)return h
    }
    uncovered++
    return undefined
  }
  for(const tile of list){
    if(changedTiles && !changedTiles.has(tile))continue
    for(const tree of tile.t){
      const h=sample(tile,tree[0],tree[2])
      if(h===undefined || Math.abs(tree[1]-h)<.015)continue
      tree[1]=Math.round(h*100)/100
      changed++
    }
    if(changedTiles && tile.grove){
      const grove=tile.grove
      for(let i=0;i<grove.length;i+=4){
        const level=sample(tile,grove[i]*.1,grove[i+2]*.1)
        if(level===undefined || grove[i+1]===Math.round(level*10))continue
        grove[i+1]=Math.round(level*10)
        changed++
      }
    }
    if(!tile.forest)continue
    const name=join(root,'woodland',tile.forest+'.gz')
    const raw=gunzipSync(await Bun.file(name).bytes())
    const rows=new Uint16Array(raw.buffer,raw.byteOffset,raw.byteLength/2)
    const {c}=tile
    let dirty=false
    for(let i=0;i<rows.length;i+=4){
      const u=rows[i]/65535,v=rows[i+1]/65535
      const x=c[0]+(c[2]-c[0])*u+(c[4]-c[0])*v
      const z=c[1]+(c[3]-c[1])*u+(c[5]-c[1])*v
      const h=sample(tile,x,z)
      if(h===undefined || Math.abs(rows[i+2]*.1-h)<.063)continue
      const rounded=Math.max(0,Math.round(h*10))
      if(rounded===rows[i+2])continue
      rows[i+2]=rounded
      dirty=true
      changed++
    }
    if(dirty)await save(name,raw)
  }
  return {changed,uncovered}
}
