import * as T from 'three'
import { cities, type Line, type Station, shortName } from '../game/network'
import type { Train } from '../game/train'
import { rides } from '../game/recordings'
import type { Options } from '../game/fleet'
import { District, lightPresets } from './landscape'
import { StationAtlas } from './station-atlas'
import { buildPlazaStreets } from './roads'
import { overground, stationForLine, type SurfaceSite } from './overground'
import {stationEntry} from './station-entry'
import { Batch, Materials, paint, text, PI, release } from './primitives'
import { areaOf, districtData, photoPeriod, alongViews, railImage, type Panorama } from './street-data'
import { streetMap,type GeoTile } from './street-projection'
import { framePlaza, placePins, plazaLayout } from './plaza-view'

interface AreaData extends SurfaceSite {
  elevation:number
  exits:[string,number,number,number][]
}
interface ViewControl { yaw:number; pitch:number; zoom:number }
type Mode='street'|'aerial'|'inside'|'along'
type Day=Options['day']
const cache=new Map<number,Promise<AreaData>>()
const rad=PI/180

function getArea(id:number,chongqing:boolean) {
  if(!cache.has(id)) {
    if(cache.size>=8) cache.delete(cache.keys().next().value!)
    const promise=districtData<AreaData>(`/api/places/${id}.gz`,chongqing?id:undefined)
    cache.set(id,promise)
    void promise.catch(()=>cache.delete(id))
  }
  return cache.get(id)!
}

function markerTexture(materials:Materials,label:string,line:Line) {
  return materials.surface('station-'+label,()=>paint(512,120,c=>{
    c.fillStyle='#0a2946'
    c.beginPath()
    c.roundRect(2,2,508,116,24)
    c.fill()
    c.fillStyle=line.color
    c.fillRect(22,17,14,86)
    text(c,label,268,62,69,'#fff','center',435,700)
  }),true,true)
}

function entranceLabel(m:Materials,ref:string) {
  const title=/^[A-Z]/.test(ref)?ref+'口':ref||'出入口'
  const material=m.surface('exit-'+title,()=>paint(252,116,c=>{
    c.fillStyle=ref==='尚未开通'?'#626d7a':'#005c6b'
    c.strokeStyle='#edffff'
    c.lineWidth=7
    c.beginPath()
    c.roundRect(6,6,240,104,28)
    c.fill()
    c.stroke()
    text(c,title,126,60,67,'#fff','center',217,700)
  }),true,true)
  material.depthTest=false
  return material
}

/** 同一组建筑和街道用作站外鸟瞰，也为未收录街景的车站提供独立实景地形。 */
class Plaza {
  scene=new T.Scene()
  private materials=new Materials()
  private blocks:District[]=[]
  private tags:{label:T.Mesh;anchor:T.Vector3;leader:T.Line}[]=[]
  private halls:T.Vector3[][]=[]
  private targets:T.Vector3[]=[]
  private canvas=document.getElementById('world')!
  private panels=Array.from(document.querySelectorAll<HTMLElement>('.street-box,.land-credit,#trip-map'))
  private resize=new ResizeObserver(()=>{this.layout=undefined})
  private layout?:ReturnType<typeof plazaLayout>
  private framing?:ReturnType<typeof framePlaza>
  private lineMaterial=new T.LineBasicMaterial({color:0xe6ffff,transparent:true,opacity:.88,depthTest:false,depthWrite:false})
  private lastView=''
  private fixtures=new T.Group()
  private focus=new T.Vector3()
  private sun=new T.DirectionalLight()
  private sky=new T.HemisphereLight()
  private day:Day

  constructor(private data:AreaData,line:Line,station:Station,day:Day,private atlas?:StationAtlas) {
    this.day=day
    const m=this.materials
    const lighting=lightPresets[day]
    this.scene.background=new T.Color(lighting.fog)
    this.scene.fog=new T.Fog(lighting.fog,340,830)
    this.sky.color.setHex(lighting.upper)
    this.sky.groundColor.setHex(lighting.lower)
    this.sky.intensity=lighting.fill
    this.sun.color.setHex(lighting.sun)
    this.sun.intensity=lighting.direct
    this.sun.position.set(-65,75,35)
    this.scene.add(this.sky,this.sun)
    const layers=new Map<GeoTile,T.ShaderMaterial>()
    for(const [key,tile] of Object.entries(data.tiles)){
      const district=new District(key,tile,m,day,false,{pineBelt:line.id==='dl12',chongqing:line.city==='cq',atlas})
      layers.set(tile,district.groundLayer)
      this.blocks.push(district)
      this.scene.add(district.group)
      for(const [index,entry] of Object.entries(tile.surveyed??{})){
        if(entry[1]!=='transportation')continue
        const [ground,height,...outline]=tile.b[Number(index)]
        const top=(tile.footings?tile.footings[Number(index)*2+1]*.01:ground)+.2+height
        const corners:T.Vector3[]=[]
        for(let i=0;i<outline.length;i+=2){
          corners.push(new T.Vector3(outline[i],top,outline[i+1]),new T.Vector3(outline[i],ground,outline[i+1]))
        }
        this.halls.push(corners)
      }
    }
    atlas?.smoothEdges()
    buildPlazaStreets(this.blocks[0].group,m,data.tiles,day==='night',layers)
    const b=new Batch(m)
    const center=data.elevation
    if(data.rail)this.fixtures.userData.stationLine=data.rail.line
    const landmark=data.rail?overground(m,data.rail,data.tiles,this.fixtures,false,layers):new T.Vector3(0,center+1,0)
    this.focus.copy(landmark).add(new T.Vector3(0,3,0))
    this.marker(landmark.clone().add(new T.Vector3(0,1.35,0)),markerTexture(m,shortName(station.name),line),10)
    for(const [i,[ref,x,y,z]] of data.exits.entries()) {
      // 只在有出口坐标的地方放置出入口，不在未知位置猜测出口号。
      const entry=data.streetEntries?.[i]
      if(entry)stationEntry(b,line.color,entry)
      else if(!data.streetEntries){
        b.at(x,y,z,Math.atan2(x,z))
        b.box(0x244962,0,1.66,0,4.52,3.54,7.36,m.metal)
        b.box(0x8db6ce,0,3.66,0,5.04,.45,8.05,m.metal)
        b.box(line.color,0,3.2,0,4.85,.56,7.94,m.flat)
        b.box(0x162635,0,1.5,3.72,3.86,2.73,.14)
      }
      this.marker(new T.Vector3(x,y+3.89,z),entranceLabel(m,ref),9)
    }
    this.targets=this.tags.map(tag=>tag.anchor).concat(this.halls.flat())
    if(this.halls.length && data.rail){
      for(const [x,y,z,at] of data.rail.rows){
        if(Math.abs(at)<=58)this.targets.push(new T.Vector3(x,y+6.6,z))
      }
    }
    this.resize.observe(this.canvas)
    for(const panel of this.panels)this.resize.observe(panel)
    b.finish(this.fixtures,false,false)
    this.scene.add(this.fixtures)
  }

  private marker(anchor:T.Vector3,material:T.Material,order:number){
    material.depthTest=false
    if('fog' in material)material.fog=false
    const label=new T.Mesh(this.materials.plane,material)
    const connector=new T.BufferGeometry().setFromPoints([anchor,anchor])
    this.materials.extra.push(connector)
    const leader=new T.Line(connector,this.lineMaterial)
    leader.frustumCulled=false
    leader.renderOrder=8
    label.renderOrder=order
    this.scene.add(label,leader)
    this.tags.push({label,anchor,leader})
  }

  view(camera:T.PerspectiveCamera,look:ViewControl) {
    if(!this.layout){
      this.layout=plazaLayout(this.canvas,this.panels)
      if(this.targets.length>1){
        this.framing=framePlaza(this.targets,this.layout,camera.projectionMatrix.elements[5],this.halls.length>0)
      }
      this.lastView=''
    }
    const radius=(this.framing?.radius??228)*look.zoom
    const pitch=T.MathUtils.clamp(.906+look.pitch,.48,1.5)
    const theta=(this.framing?.theta??.19)-look.yaw
    const distance=radius*Math.cos(pitch)
    camera.position.set(distance*Math.sin(theta),radius*Math.sin(pitch),distance*Math.cos(theta))
    if(this.framing)camera.position.add(this.framing.focus)
    else camera.position.y+=this.data.elevation
    camera.lookAt(this.framing?.focus??this.focus)
    const fog=this.scene.fog as T.Fog
    fog.near=Math.max(340,radius+95)
    fog.far=fog.near+490
    const elapsed=performance.now()*.001
    for(const block of this.blocks)block.cityStand?.update(camera.position,elapsed)
    const view=[radius,pitch,theta,camera.aspect].join('/')
    if(view!==this.lastView){
      this.lastView=view
      this.positionLabels(camera,this.layout)
    }
    if(this.day==='night')this.sky.intensity=1.6
  }

  /** 在相机平面上错开站名和出入口，引线始终指向有坐标的原位置。 */
  private positionLabels(camera:T.PerspectiveCamera,layout:ReturnType<typeof plazaLayout>){
    camera.updateMatrixWorld()
    const {width,height}=layout
    const project=(point:T.Vector3)=>{
      const base=point.clone().project(camera)
      return {x:(1+base.x)*width*.5,y:(1-base.y)*height*.5,z:base.z}
    }
    const obstacles=this.halls.map(corners=>{
      const pixels=corners.map(project)
      const x=pixels.map(p=>p.x),y=pixels.map(p=>p.y)
      return {left:Math.min(...x),right:Math.max(...x),top:Math.min(...y),bottom:Math.max(...y)}
    })
    if(this.halls.length && this.data.rail){
      // 把站棚分段投影。整座斜向站台的包围框会误占两侧本可用于站名的空白。
      for(const [x,y,z,at] of this.data.rail.rows){
        if(Math.abs(at)>64)continue
        const roof=project(new T.Vector3(x,y+6.6,z))
        const r=Math.max(6,Math.min(width,height)*.052)
        obstacles.push({left:roof.x-r,top:roof.y-r,right:roof.x+r,bottom:roof.y+r})
      }
    }
    const pins=this.tags.map(({anchor},index)=>{
      const w=index===0?T.MathUtils.clamp(Math.min(.27*height,.32*width),91,156):T.MathUtils.clamp(.094*height,41,58)
      const pos=project(anchor)
      if(pos.z>1 || pos.z< -1)pos.x=-1
      return {...pos,width:w,height:w*(index===0?.2344:.46)}
    })
    const positions=placePins(pins,layout,obstacles)
    for(const [i,{label,anchor,leader}] of this.tags.entries()){
      const target=positions[i]
      label.visible=leader.visible=!!target
      if(!target)continue
      const pin=pins[i]
      label.position.set(target.x*2/width-1,1-target.y*2/height,pin.z).unproject(camera)
      label.quaternion.copy(camera.quaternion)
      const depth=-anchor.clone().applyMatrix4(camera.matrixWorldInverse).z
      const scale=2*depth/(camera.projectionMatrix.elements[5]*height)
      label.scale.set(pin.width*scale,pin.height*scale,1)
      const points=leader.geometry.getAttribute('position')
      points.setXYZ(1,label.position.x,label.position.y,label.position.z)
      points.needsUpdate=true
    }
  }

  dispose() {
    this.resize.disconnect()
    this.lineMaterial.dispose()
    this.blocks.forEach(block=>block.dispose())
    this.atlas?.dispose()
    release(this.fixtures)
    this.materials.dispose()
    this.sun.dispose()
    this.scene.clear()
  }
}

class Street {
  scene=new T.Scene()
  private materials=new Materials()
  private sphere:T.Mesh<T.SphereGeometry,T.MeshBasicMaterial>
  private heading:number
  constructor(private pano:Panorama,ready:()=>void,failed:()=>void) {
    const geometry=new T.SphereGeometry(80,100,64)
    const uv=geometry.getAttribute('uv')
    // Three.js 经度从西向南增加。百度全景的水平采样从 NorthDir 顺时针增长。
    for(let i=0;i<uv.count;i++){
      const source=.75-uv.getX(i)+pano.north/360
      uv.setX(i,source)
    }
    const mat=streetMap(this.materials,pano.id,ready,failed)
    this.sphere=new T.Mesh(geometry,mat)
    this.scene.background=new T.Color(0x9bc7dd)
    this.scene.add(this.sphere)
    this.heading=-pano.facing*rad
  }
  view(camera:T.PerspectiveCamera,look:ViewControl) {
    camera.position.set(0,0,0)
    const yaw=this.heading+look.yaw
    const pitch=T.MathUtils.clamp(look.pitch+.063,-.34,.83)
    const tilt=(this.pano.roll*Math.sin(-yaw+this.pano.north*rad)+this.pano.pitch*Math.cos(-yaw+this.pano.north*rad))*rad
    camera.rotation.set(pitch+tilt,yaw,0,'YXZ')
  }
  dispose(){
    this.sphere.geometry.dispose()
    this.materials.dispose()
    this.scene.clear()
  }
}

/** 单张照片按原比例放在镜头前。只有真实的全景使用环视球面投影。 */
class StationPhoto {
  scene=new T.Scene()
  private plane:T.Mesh<T.PlaneGeometry,T.MeshBasicMaterial>
  private ratio=1.5
  constructor(url:string,ready:()=>void,failed:()=>void) {
    this.scene.background=new T.Color(0x10273b)
    const image=new T.TextureLoader().load(url,texture=>{
      this.ratio=texture.image.width/texture.image.height
      ready()
    },undefined,failed)
    image.colorSpace=T.SRGBColorSpace
    this.plane=new T.Mesh(new T.PlaneGeometry(),new T.MeshBasicMaterial({map:image,toneMapped:false}))
    this.scene.add(this.plane)
  }
  view(camera:T.PerspectiveCamera,look:ViewControl) {
    camera.position.set(0,0,0)
    camera.rotation.set(0,0,0)
    const height=2*Math.tan(camera.fov*rad*.5)
    const width=height*camera.aspect
    const scale=Math.min(height,width/this.ratio)/Math.min(1,look.zoom)
    const dx=Math.max(0,(scale*this.ratio-width)*.5)
    const dy=Math.max(0,(scale-height)*.5)
    this.plane.scale.set(this.ratio*scale,scale,1)
    this.plane.position.set(dx*Math.tanh(look.yaw*1.6),-dy*Math.tanh(look.pitch*3),-1)
  }
  dispose(){
    this.plane.geometry.dispose()
    this.plane.material.map?.dispose()
    this.plane.material.dispose()
    this.scene.clear()
  }
}

export class Neighborhood {
  private scene?:Plaza|Street|StationPhoto
  private key=''
  private mode:Mode='street'
  private offset?:number
  private photo=0
  private pinned=false
  private stop=0
  private active?:Train
  private line?:Line
  private fallback=new T.Scene()
  private viewer=document.getElementById('neighborhood')!
  private loading=document.getElementById('street-status')!
  private caption=document.getElementById('street-info')!
  private title=document.getElementById('street-station')!
  private modeButton=document.getElementById('street-mode') as HTMLButtonElement
  private trackButton=document.getElementById('street-follow') as HTMLButtonElement
  private alongButton=document.getElementById('street-along') as HTMLButtonElement

  constructor(private recenter:()=>void) {
    this.fallback.background=new T.Color(0x9bc7dd)
  }
  change(action:string) {
    if (!this.line)return
    if(action==='street-along'){
      this.mode=this.mode==='along'?'street':'along'
      this.pinned=false
      this.key=''
    }
    else if(action==='street-mode') {
      const current=areaOf(this.line,this.line.stations[this.stop])
      this.mode=this.viewer.dataset.mode==='aerial'
        ? current.still?.kind==='interior'?'inside':'street'
        : 'aerial'
    }
    else if(action==='street-follow') {
      this.offset=undefined
      this.pinned=false
      this.line=this.active?.line
      if(this.mode==='along' && !alongViews(this.line?.id??'').length)this.mode='street'
      this.key=''
    }
    else if(this.mode==='along'){
      const length=alongViews(this.line.id).length
      if(!length)return
      const reverse=this.active?.line===this.line && this.active.state.trip.to<this.active.state.trip.from
      const direction=(action==='street-next'?1:-1)*(reverse?-1:1)
      this.photo=(this.photo+length+direction)%length
      this.pinned=true
    }
    else {
      const n=this.line.stations.length
      this.offset=(this.stop+n+(action==='street-next'?1:-1))%n
      if(this.mode==='inside')this.mode='street'
    }
    this.trackButton.hidden=this.offset===undefined && !this.pinned
    this.recenter()
  }

  preview(train:Train,line:Line,index:number,aerial=false) {
    this.active=train
    this.pinned=false
    this.line=line
    this.stop=index
    this.offset=index
    this.mode=aerial?'aerial':'street'
    this.key=''
    this.trackButton.hidden=false
  }

  reset() {
    this.key=''
    this.offset=undefined
    this.pinned=false
    this.line=this.active?.line
    this.trackButton.hidden=true
    this.mode='street'
  }

  private navigation(line:Line,along:boolean){
    const count=alongViews(line.id).length
    this.alongButton.hidden=!count
    this.alongButton.textContent=along?'回车站':'沿线'
    this.alongButton.title=along?'返回车站周边':'查看沿途实景'
    this.alongButton.setAttribute('aria-pressed',String(along))
    for(const action of ['prev','next']){
      const button=this.viewer.querySelector<HTMLButtonElement>(`[data-action="street-${action}"]`)!
      const step=action==='prev'?'上一':'下一'
      button.title=step+(along?'处沿线实景':'站')
      button.setAttribute('aria-label',button.title)
      button.hidden=along && count<2
    }
  }

  private panorama(pano:Panorama,key:string){
    this.loading.hidden=false
    this.loading.textContent='正在载入实拍全景'
    this.scene=new Street(pano,()=>{
      if(this.key===key)this.loading.hidden=true
    },()=>{
      if(this.key!==key)return
      this.mode='aerial'
      this.pinned=false
      this.key=''
    })
  }

  private showPhoto(url:string,key:string){
    this.loading.hidden=false
    this.loading.textContent='正在载入实拍照片'
    this.scene=new StationPhoto(url,()=>{
      if(this.key===key)this.loading.hidden=true
    },()=>{
      if(this.key!==key)return
      this.mode='aerial'
      this.pinned=false
      this.key=''
    })
  }

  private alongLine(line:Line,train:Train){
    const photos=alongViews(line.id)
    const {from,to}=train.state.trip
    const direction=Math.sign(to-from)
    const at=this.offset===undefined && line===train.line?
      train.stops[0].at+direction*train.state.position:line.stations[this.stop].at
    if(!this.pinned){
      this.photo=photos.reduce((index,shot,i)=>Math.abs(shot.at-at)<Math.abs(photos[index].at-at)?i:index,0)
    }
    const shot=photos[this.photo]
    const key='along-'+line.id+'-'+shot.id
    if(this.key===key)return
    this.key=key
    this.scene?.dispose()
    this.recenter()
    this.navigation(line,true)
    this.modeButton.hidden=true
    const nearest=line.stations.reduce((a,b)=>Math.abs(a.at-shot.at)<Math.abs(b.at-shot.at)?a:b)
    if('seconds' in shot){
      this.viewer.dataset.mode='along-photo'
      const segment=shortName(line.stations[shot.from].name)+' → '+shortName(line.stations[shot.from+1].name)
      const source=rides[line.id+'+']
      this.title.textContent=segment
      this.caption.textContent=`侧窗实拍 · ${shot.subject} · ${source.author} · ${this.photo+1} / ${photos.length}`
      this.caption.title=`${segment}，原片 ${source.video} 第 ${shot.seconds} 秒`
      this.showPhoto(railImage(shot),key)
      return
    }
    this.viewer.dataset.mode='along'
    const road=shot.road?.normalize('NFKC')||shortName(nearest.name)+'附近'
    this.title.textContent=road
    const place=shortName(nearest.name)
    const mileage=(shot.at/1000).toFixed(2)+' km'
    this.caption.textContent=[place+'附近',photoPeriod(shot.date),(this.photo+1)+' / '+photos.length].join(' · ')
    this.caption.title=cities[line.city]+line.name+' · 距'+shortName(line.stations[0].name)+'站约 '+mileage
    // 路旁向轨道方向转，路正好在桥下时沿线路前看。照片只用于环视。
    const facing=shot.facing??(shot.track+(Math.abs(shot.side)>6?-Math.sign(shot.side)*71:0))
    this.panorama({...shot,meters:Math.round(Math.abs(shot.side)),facing},key)
  }

  private show(line:Line,i:number,day:Day) {
    const station=line.stations[i]
    const area=areaOf(line,station)
    const pano=this.mode!=='aerial'?area.pano:undefined
    const inside=area.still?.kind==='interior'
    const still=this.mode!=='aerial' && (!inside || this.mode==='inside')?area.still:undefined
    const key=[line.id,area.point,pano?.id??still?.kind??'aerial',day].join('-')
    if(key===this.key)return
    this.key=key
    this.scene?.dispose()
    this.scene=undefined
    this.recenter()
    this.navigation(line,false)
    this.title.textContent=shortName(station.name)+'站'
    if(station.name.endsWith('站')) this.title.textContent=station.name
    if(this.active?.line!==line) this.title.textContent=cities[line.city]+' · '+this.title.textContent
    this.modeButton.textContent=pano||still?'三维鸟瞰':area.pano?'实拍街景':inside?'站内实拍':'站外实拍'
    this.modeButton.hidden=!area.pano && !area.still
    this.loading.hidden=true
    const nearest=area.roads[0]??''
    const base=area.exits?`${area.exits} 个已定位出入口`:'车站中心'
    const note='站外鸟瞰'
    this.caption.textContent=pano ?
      [pano.road||nearest,photoPeriod(pano.date),`距站约 ${pano.meters} 米`].filter(Boolean).join(' · ') :
      [note,nearest,base].filter(Boolean).join(' · ')
    this.viewer.dataset.mode=pano?'street':still?'photo':'aerial'
    this.caption.title=[...area.roads,...area.marks.map(([name,d])=>`${name} ${d}米`)].join('、')
    if(still) {
      this.caption.textContent=`${inside?'站内实拍':'站外实拍'} · ${still.date} · ${still.credit} · ${still.license}`
      this.caption.title=still.source
      this.showPhoto(`/world/station-photos/${area.point}.webp`,key)
    } else if(pano){
      this.panorama(pano,key)
    } else {
      this.loading.hidden=false
      this.loading.textContent='正在载入站外地形'
      void getArea(area.point,line.city==='cq').then(async data=>{
        if(this.key!==key)return
        const atlas=await StationAtlas.load(data.tiles).catch(error=>{
          console.warn('站区影像拼合失败，分块读取原始影像',error)
          return undefined
        })
        if(this.key!==key || this.scene){
          atlas?.dispose()
          return
        }
        this.scene=new Plaza(stationForLine(data,line.id),line,station,day,atlas)
        this.loading.hidden=true
      }).catch(()=>{
        if(this.key===key)this.loading.textContent='站外地形暂未载入，切换站点即可重试'
      })
    }
  }

  render(renderer:T.WebGLRenderer,camera:T.PerspectiveCamera,train:Train,options:Options,look:ViewControl) {
    if (this.active!==train || !this.line){
      this.active=train
      this.line=train.line
      this.reset()
    }
    const dist=train.state.position
    const closest=train.stops.reduce((a,b)=>Math.abs(a.distance-dist)<Math.abs(b.distance-dist)?a:b)
    this.stop=this.offset??closest.index
    const line=this.line??train.line
    if(this.mode==='along' && alongViews(line.id).length)this.alongLine(line,train)
    else this.show(line,this.stop,options.day)
    const fov=this.scene instanceof Street ? Math.min(93,67*look.zoom+Math.max(0,1.35-camera.aspect)*23) : 53
    if(camera.fov!==fov){
      camera.fov=fov
      camera.updateProjectionMatrix()
    }
    this.scene?.view(camera,look)
    renderer.render(this.scene?.scene??this.fallback,camera)
  }

  dispose() {
    this.key=''
    this.scene?.dispose()
    this.scene=undefined
  }
}
