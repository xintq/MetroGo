import {describe,expect,test} from 'bun:test'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {Group,Mesh,Raycaster,ShaderMaterial,Vector2,Vector3} from 'three'
import {Materials,release} from '../src/world/primitives'
import {buildPlazaStreets} from '../src/world/roads'
import {stationLevels,stationRoads,type RoadSurface} from '../src/world/station-roads'
import {groundAt,terrainHeight,type GeoTile,type StationPassage} from '../src/world/street-projection'
import {buildSlopeWalls} from '../src/world/slope-wall'
import {groundPatch} from '../src/world/street-grounds'

const root=process.env.METRO_AREA_DIR??'public/api/places'
async function neighborhood(point:number){
  const packed=await Bun.file(join(root,point+'.gz')).bytes()
  return JSON.parse(gunzipSync(packed).toString()).tiles as Record<string,GeoTile>
}

describe('路端连接和洞内通行',()=>{
  test('学苑广场挡墙的临路石面与回填土分开，坡顶航片坐标连续',async()=>{
    const tiles=await neighborhood(456)
    const materials=new Materials(),layer=new ShaderMaterial()
    materials.textures.set('坡道毛石护面0',materials.flat)
    let pairs=0
    for(const tile of Object.values(tiles)){
      if(!tile.slopeWalls?.length)continue
      const group=new Group()
      buildSlopeWalls(group,materials,tile.slopeWalls,false,false,{tile,layer})
      const wall=group.getObjectByName('坡脚石砌挡墙') as Mesh
      expect(wall.material).toEqual([materials.flat,layer])
      const {geometry}=wall
      const position=geometry.getAttribute('position'),uv=geometry.getAttribute('uv')
      const [face,back]=geometry.groups
      expect(face.start).toBe(0)
      expect(back.start).toBe(face.count)
      expect(back.count+face.count).toBe(geometry.index!.count)
      const sample=new Vector2()
      for(let i=2;i<position.count;i+=4){
        expect(position.getY(i)).toBe(position.getY(i-1))
        for(const j of [i,i+1]){
          groundAt(tile,position.getX(j),position.getZ(j),sample)
          expect(uv.getX(j)).toBeCloseTo(sample.x,6)
          expect(uv.getY(j)).toBeCloseTo(sample.y,6)
          expect(geometry.getAttribute('normal').getY(j)).toBeGreaterThan(0)
        }
        pairs++
      }
      geometry.dispose()
      release(group)
    }
    expect(pairs).toBeGreaterThan(330)
    layer.dispose()
    materials.dispose()
  })

  test('远景洞口沿里程回到航片，路口另一支的铺装不跟着消失',()=>{
    const portal:StationPassage={row:2,end:1,way:1,mode:'guide',floor:[],inner:[],clearance:0,
      covered:false,compact:false,height:0}
    const tile:GeoTile={
      c:[500,-150,900,-150,500,150,900,150],e:[0,0,0,0],b:[],t:[],
      r:[[6,657,0,0,694,0,0,-2],[6,694,0,0,710,0,0,-2],[6,710,0,0,725,0,0,-2],
        [4,694,0,0,694,0,19,-1]],stationPassages:[portal],
    }
    const model:RoadSurface={xyz:[],indices:[],lanes:[],uv:[]}
    stationRoads({here:tile},model)
    const samples=(x:number)=>model.indices.filter(i=>Math.abs(model.xyz[i*3]-x)<.02)
      .map(i=>model.coverage?.[i]??1)
    expect(samples(725).length).toBeGreaterThan(0)
    expect(Math.max(...samples(725))).toBeLessThan(.001)
    expect(Math.max(...samples(710))).toBeCloseTo(15/31,5)
    expect(Math.min(...samples(657))).toBe(1)
    const branch=model.indices.filter(i=>model.xyz[i*3+2]>10)
    expect(branch.length).toBeGreaterThan(0)
    for(const i of branch)expect(model.coverage?.[i]??1).toBe(1)
  })

  test('河口两幅公路在三张鸟瞰图上都保留连续净空和顶板',async()=>{
    for(const point of [461,462,463]){
      const tiles=await neighborhood(point)
      const floor=stationLevels(tiles)[0].tiles
      const group=new Group(),materials=new Materials()
      materials.textures.set('station-asphalt',materials.flat)
      buildPlazaStreets(group,materials,tiles,false)
      group.updateMatrixWorld(true)
      const shell=group.getObjectByName('站区公路洞门')!
      expect(shell).toBeDefined()
      const lining=shell.children.filter(o=>o instanceof Mesh && !('isInstancedMesh' in o) && !o.name)
      expect(lining.length).toBeGreaterThan(0)
      const up=new Vector3(0,1,0),ray=new Raycaster()
      let profiles=0
      for(const tile of Object.values(tiles)){
        for(const [index,way] of Object.entries(tile.stationBores??{})){
          expect([655202733,1271465283]).toContain(way)
          const [width,x,,z,u,,v]=tile.r[Number(index)]
          const length=Math.hypot(u-x,v-z)
          for(const offset of [-.42,0,.42]){
            const a=(x+u)*.5+(v-z)*width*offset/length
            const b=(z+v)*.5-(u-x)*width*offset/length
            const height=terrainHeight(floor,a,b)+.12
            ray.set(new Vector3(a,height+.05,b),up)
            const roof=ray.intersectObjects(lining,false)[0]
            expect(roof).toBeDefined()
            expect(roof.distance).toBeGreaterThan(4.5)
            expect(roof.distance).toBeLessThan(6.6)
            profiles++
          }
        }
      }
      expect(profiles).toBe(192)
      release(group)
      materials.dispose()
    }
  })

  test('体育路分流后按单车道入洞，袁家岗的上层引道保留原始来源',async()=>{
    const first=Object.values(await neighborhood(493))
    const branch=first.find(t=>t.stationPassages?.some(r=>r.way===1348652267))!
    const door=branch.stationPassages!.find(r=>r.way===1348652267)!
    expect(door.mode).toBe('ground')
    expect(branch.r[door.row][7]).toBe(1)
    expect(branch.stationApproaches?.[door.row][8]).toBe(2)
    const second=Object.values(await neighborhood(496))
    const decks=second.flatMap(t=>t.stationPaving??[])
    const deck=decks.find(d=>d.name==='长江二路与奥体东路')!
    expect(deck.sources).toEqual([150328457,1324232512,1550708477])
    expect(Object.values(deck.rows!).flat()).toHaveLength(25)
    const portals=second.flatMap(t=>t.stationPassages??[]).filter(p=>p.way===176821537)
    expect(portals.map(p=>p.mode)).toEqual(['inset','inset'])
  })

  test('小平岛前两条路接往真实球场，台地侧墙只在外沿落地',async()=>{
    const sites=Object.values(await neighborhood(463)).flatMap(t=>t.streetSites?.grounds??[])
    for(const [field,road] of [[989299063,989299062],[989299067,989299066]]){
      const site=sites.find(p=>p.way===field)!
      expect(site.kind).toBe('soccer')
      expect(site.goals).toHaveLength(12)
      expect(site.walks!.some(w=>w.way===road)).toBe(true)
      for(const part of [site,...site.walks!]){
        const mesh=groundPatch(part,site.frame,part===site?'soccer':'walk')
        expect(mesh.xyz.every(Number.isFinite)).toBe(true)
        expect(mesh.uv.length/2).toBe(mesh.xyz.length/3)
        expect(mesh.edges.length/12).toBe(part.rim!.length/4)
        const edges=new Map<string,number>()
        for(let i=0;i<mesh.faces.length;i++){
          const a=mesh.faces[i],b=mesh.faces[i%3===2?i-2:i+1]
          const key=[Math.min(a,b),Math.max(a,b)].join('/')
          edges.set(key,(edges.get(key)??0)+1)
        }
        expect([...edges.values()].every(count=>count===1 || count===2)).toBe(true)
        expect([...edges.values()].filter(count=>count===1)).toHaveLength(mesh.edges.length/12)
        for(let i=0;i<mesh.edges.length;i+=12){
          expect(mesh.edges[i+1]).toBeGreaterThan(mesh.edges[i+7])
          expect(mesh.edges[i+4]).toBeGreaterThan(mesh.edges[i+10])
        }
      }
    }
  })
})
