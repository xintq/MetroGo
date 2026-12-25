#!/usr/bin/env bun
/** 用连续的 OSM 两幅公路和东侧步道跨越地块边界。原路段保留作位置索引。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {save} from '../level-tiles'
import {roadContacts} from '../road-contact'
import {type SurfaceSite} from '../../../src/world/overground'
import {type GeoTile} from '../../../src/world/street-projection'
import {NO_OVERHEAD,NO_ROAD_PIER,RAISED_DECK} from '../../../src/world/viaduct'

const root=resolve(process.env.METRO_DIR??'public/api')
const write=process.argv.includes('--write')
if(write)assert(![resolve('public/api'),resolve('dist/api')].includes(root),'只对独立地图副本运行')
const file=join(root,'places/492.gz')
const site=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as SurfaceSite
const south=site.tiles['14-13041-6782'],north=site.tiles['14-13041-6781']
assert(site.rail?.line==='cq2' && site.connections?.some(arm=>arm.line==='cq10'))
const links:number[]=[],decks:NonNullable<GeoTile['stationDecks']>=[]
const upper=[[-477,230.45],[-421,228.8],[-274,223.9],[-213,222.96],[-145,224.12],[-82,225.76],
  [0,226.28],[54,227.74],[93,229.38],[116,230.54],[145,232.17],[166,233.82]]
const walk=[[-477,221.21],[-414,217.73],[-275,213.03],[-209,212.66],[-107,215.16],[-26,215.81],
  [12,215.22],[50,213.15],[81,210.87]]

function grade(profile:number[][],z:number){
  const next=profile.findIndex(node=>node[0]>=z)
  assert(next>0,'超出曾家岩桥面范围 '+z)
  const [a,y]=profile[next-1],[b,h]=profile[next]
  return y+(z-a)*(h-y)/(b-a)
}

function deck(way:number,start:number,last:number,link:number,northbound:boolean,sources:number[]){
  const footway=way===1292124026
  const indices=Array.from({length:last-start+1},(_,i)=>i+start)
  const sequence=indices.map(index=>south.r[index])
  const remote=north.r[link]
  if(northbound)sequence.push(remote)
  else sequence.unshift(remote)
  links.push(link)
  const width=footway?1.91:6.06
  const vertices:number[]=[]
  let distance=0
  const flags=NO_OVERHEAD|NO_ROAD_PIER|RAISED_DECK
  function insert(x:number,z:number){
    const y=grade(footway?walk:upper,z)
    vertices.push(Math.round(x*100),Math.round(y*100),Math.round(z*100),Math.round(distance*100),flags)
  }
  for(const [j,row] of sequence.entries()){
    const [w,x,,z,u,,v]=row
    assert(w===width && row[7]===(footway?0:2),'曾家岩桥面路段属性改变')
    if(!j)insert(x,z)
    else assert(x===sequence[j-1][4] && z===sequence[j-1][6],'曾家岩跨区路段不连续')
    distance+=Math.hypot(u-x,v-z)
    insert(u,v)
  }
  const to=vertices.at(-2)!*.01
  decks.push({name:footway?'曾家岩大桥东侧步道':'曾家岩大桥',ref:'',width,
    rank:footway?-2:3,one:true,lanes:footway?1:2,speed:footway?5:50,bridge:true,dirt:false,
    overpass:{way,at:to*.5,from:0,to,depth:footway?1.:1.38,continuous:true,piers:[]},
    points:vertices,rows:indices,sources:[way,...sources]})
}

// 两岸公路都接隧道，不能与桥下的滨江路或山坡上方的地面道路合并。
deck(907042296,523,572,1,false,[907042314,907042299])
deck(907042301,573,620,2,true,[907042300,907042311])
deck(1292124026,680,722,6,false,[])
const result=roadContacts(site.tiles,decks)
assert(result.min>.06 && !result.buried && !result.missing,'曾家岩公路或人行桥受到地形遮挡 '+result.min)
if(write){
  assert(!south.stationDecks && !north.stationDeckLinks)
  south.stationDecks=decks
  north.stationDeckLinks=links
  await save(file,new TextEncoder().encode(JSON.stringify(site)))
}else{
  assert.deepEqual(south.stationDecks,decks)
  assert.deepEqual(north.stationDeckLinks,links)
}
console.log('曾家岩两幅公路及人行桥',result.contacts,'个地面交点，最小高差',result.min)
