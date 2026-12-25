import { byId, cityLines, shortName, type Line, type Point, type Trip } from '../game/network'
import type { Fleet } from '../game/fleet'
import type { Train } from '../game/train'

const distance = (a:Point,b:Point) => Math.hypot(a[0]-b[0],a[1]-b[1])
const nearestVertex=(trace:Point[],p:Point) => {
  let index=0, best=Infinity
  for (const [i,q] of trace.entries()) {
    const d=distance(p,q)
    if(d<best) { best=d; index=i }
  }
  return index
}

function portion(line:Line,i:number,j:number):Point[] {
  const vertex=(k:number)=>line.loop && k===line.stations.length-1 ? line.trace.length-1 :
    nearestVertex(line.trace,line.stations[k].point)
  const a=vertex(i),b=vertex(j)
  return a>b ? line.trace.slice(b,a+1).reverse() : line.trace.slice(a,b+1)
}

/** 沿原图折线按区间进度放置车标，避免在拐角处切过其它线路。 */
export function trainPoint(train: Train):Point {
  const {stops,line,state}=train
  if (train.atPlatform) return train.current.point
  const i=stops.findIndex(s=>s.distance>state.position)
  if (i<1) return train.next.point
  const prev=stops[i-1],next=stops[i]
  const vertices=portion(line,prev.index,next.index)
  const lengths=vertices.slice(1).map((b,j)=>distance(vertices[j],b))
  const ratio=(state.position-prev.distance)/(next.distance-prev.distance)
  let remain=lengths.reduce((sum,n)=>sum+n,0)*ratio
  for(let j=0;j<lengths.length;j++) {
    if (remain<lengths[j] && lengths[j]>0){
      const a=vertices[j],b=vertices[j+1]
      return [a[0]+(b[0]-a[0])*remain/lengths[j],a[1]+(b[1]-a[1])*remain/lengths[j]]
    }
    remain-=lengths[j]
  }
  return next.point
}

interface Marker { line:Line; index:number; pt:Point }
type Box = [number,number,number,number]
const overlaps=(a:Box,b:Box) => a[0]<b[2] && a[2]>b[0] && a[1]<b[3] && a[3]>b[1]

export class Diagram {
  private ctx:CanvasRenderingContext2D
  private width=0
  private height=0
  private scale=1
  private minScale=0
  private x=0
  private y=0
  private active:Line
  private lines:Line[]
  private abort=new AbortController()
  private observer:ResizeObserver
  private pointers=new Map<number,Point>()
  private drag=0
  private markers:Marker[]=[]
  private focusIndex=-1
  private lineMode=false
  private paintQueued=false

  constructor(private canvas:HTMLCanvasElement,private trip:Trip,private fleet:Fleet,
              private pick:(line:Line,index:number)=>void) {
    this.ctx=canvas.getContext('2d')!
    this.active=byId[trip.lineId]
    this.lines=cityLines(this.active.city)
    this.observer=new ResizeObserver(()=>this.resize())
    this.observer.observe(canvas)
    this.bind()
    this.resize()
  }
  private resize() {
    this.width=this.canvas.clientWidth
    this.height=this.canvas.clientHeight
    if(!this.width || !this.height) return
    const ratio=Math.min(2.5,Math.max(1.5,devicePixelRatio))
    this.canvas.width=Math.round(this.width*ratio)
    this.canvas.height=Math.round(this.height*ratio)
    this.ctx.setTransform(ratio,0,0,ratio,0,0)
    this.fit(this.lineMode)
  }

  update(trip:Trip,focus=false) {
    this.trip=trip
    this.focusIndex=-1
    this.active=byId[trip.lineId]
    this.lines=cityLines(this.active.city)
    if(focus) this.fit(this.lineMode)
    else this.draw()
  }

  fit(line=false) {
    this.lineMode=line
    const points=this.lines.flatMap(l=>l.trace)
    const coords=(points:Point[],i:number)=>points.map(p=>p[i])
    const extent=(points:Point[])=>{
      const xs=coords(points,0),ys=coords(points,1)
      const minX=Math.min(...xs),minY=Math.min(...ys)
      const w=Math.max(...xs)-minX,h=Math.max(...ys)-minY
      const scale=Math.max(.01,Math.min((this.width-104)/Math.max(w,1),(this.height-87)/Math.max(h,1)))
      return {x:minX+w/2,y:minY+h/2,scale}
    }
    const all=extent(points)
    this.minScale=all.scale
    const target=line?extent(this.active.trace):all
    this.scale=target.scale
    this.x=this.width/2-target.x*this.scale
    this.y=this.height/2-target.y*this.scale
    this.draw()
  }

  zoom(factor:number,center:Point=[this.width/2,this.height/2]) {
    const size=Math.max(this.minScale*.82,Math.min(this.minScale*18,this.scale*factor))
    const ratio=size/this.scale
    this.x=center[0]-(center[0]-this.x)*ratio
    this.y=center[1]-(center[1]-this.y)*ratio
    this.scale=size
    this.queue()
  }

  center(index:number,popupHeight=0) {
    this.focusIndex=index
    const [x,y]=this.active.stations[index].point
    this.scale=Math.max(this.minScale*2.7,this.scale)
    this.x=this.width/2-x*this.scale
    const remaining=Math.max(66,this.height-popupHeight-(this.width<690?12:38))
    this.y=(remaining+35)*.5-y*this.scale
    this.draw()
  }

  clearSelection() {
    this.focusIndex=-1
    this.draw()
  }

  private project([x,y]:Point):Point {return [x*this.scale+this.x,y*this.scale+this.y]}
  private coord(e:MouseEvent):Point {
    const rect=this.canvas.getBoundingClientRect()
    return [e.clientX-rect.left,e.clientY-rect.top]
  }
  private nearest(p:Point) {
    let best:Marker|undefined, radius=18
    for(const m of this.markers) {
      const d=distance(m.pt,p)
      if (d<radius) {best=m;radius=d}
    }
    return best
  }

  private bind() {
    const opts={signal:this.abort.signal}
    const canvas=this.canvas
    canvas.addEventListener('wheel',e=>{
      e.preventDefault()
      this.zoom(Math.exp(-e.deltaY*.0025),this.coord(e))
    },{...opts,passive:false})
    canvas.addEventListener('pointerdown',e=>{
      this.pointers.set(e.pointerId,this.coord(e))
      this.drag=this.pointers.size>1?10:0
      canvas.setPointerCapture(e.pointerId)
    },opts)
    canvas.addEventListener('pointermove',e=>{
      const p=this.coord(e)
      const prev=this.pointers.get(e.pointerId)
      if(!prev){
        const m=this.nearest(p)
        canvas.style.cursor=m?'pointer':'grab'
        canvas.title=m?m.line.stations[m.index].name:''
        return
      }
      this.drag+=distance(p,prev)
      const other=[...this.pointers].find(([id])=>id!==e.pointerId)?.[1]
      if(other) this.zoom(distance(p,other)/Math.max(1,distance(prev,other)),other)
      else {
        this.x+=p[0]-prev[0]
        this.y+=p[1]-prev[1]
        canvas.style.cursor='grabbing'
        this.queue()
      }
      this.pointers.set(e.pointerId,p)
    },opts)
    canvas.addEventListener('pointerup',e=>{
      canvas.style.cursor='grab'
      this.pointers.delete(e.pointerId)
      if (this.drag>6 || this.pointers.size) return
      const station=this.nearest(this.coord(e))
      if (station) this.pick(station.line,station.index)
    },opts)
    canvas.addEventListener('pointercancel',e=>this.pointers.delete(e.pointerId),opts)
    canvas.addEventListener('keydown',e=>{
      const shifts:Record<string,Point>={ArrowLeft:[42,0],ArrowRight:[-42,0],ArrowUp:[0,42],ArrowDown:[0,-42]}
      if (shifts[e.key]){
        const [dx,dy]=shifts[e.key]
        this.x+=dx
        this.y+=dy
        e.preventDefault()
        this.queue()
      }
      if(e.key==='+' || e.key==='=') this.zoom(1.32)
      if(e.key==='-') this.zoom(1/1.32)
    },opts)
  }

  private queue() {
    if(this.paintQueued) return
    this.paintQueued=true
    requestAnimationFrame(()=>{
      if(!this.abort.signal.aborted) this.draw()
      this.paintQueued=false
    })
  }
  private stroke(points:Point[],color:string,width:number,alpha=1) {
    if (!points.length) return
    const c=this.ctx
    c.lineJoin='round'
    c.lineCap='round'
    c.beginPath()
    c.moveTo(...this.project(points[0]))
    for(const p of points.slice(1)) c.lineTo(...this.project(p))
    c.lineWidth=width
    c.strokeStyle=color
    c.globalAlpha=alpha
    c.stroke()
    c.globalAlpha=1
  }

  private dot(x:number,y:number,r:number,fill:string,stroke:string,width:number) {
    const c=this.ctx
    c.beginPath()
    c.arc(x,y,r,0,Math.PI*2)
    c.fillStyle=fill
    c.fill()
    c.lineWidth=width
    c.strokeStyle=stroke
    c.stroke()
  }

  draw() {
    if(!this.width || !this.height) return
    const c=this.ctx
    c.clearRect(0,0,this.width,this.height)
    const current=this.active
    const {from,to,skip}=this.trip
    const ratio=this.scale/Math.max(.0001,this.minScale)
    const others=this.lines.filter(l=>l.id!==current.id)
    const weight=Math.min(7,3.8+ratio*.52)
    for(const line of others) this.stroke(line.trace,line.color,weight*.8,.58)
    this.stroke(current.trace,current.color,weight,.31)
    const portionPoints=portion(current,from,to)
    this.stroke(portionPoints,'#fff',weight+4)
    this.stroke(portionPoints,current.color,weight+1.6)
    const markers:Marker[]=[]
    const nameCounts=new Map<string,number>()
    for(const line of [current,...others]) {
      for(const [index,station] of line.stations.entries()){
        if(line.loop && index===line.stations.length-1)continue
        const count=nameCounts.get(station.name)??0
        nameCounts.set(station.name,count+1)
        if(count>0) continue
        const pt=this.project(station.point)
        markers.push({line,index,pt})
      }
    }
    this.markers=markers
    const labels:Box[]=[]
    // 车标靠近起终点时向旁边让开，用短引线指出真实位置。
    const terminals=[from,to].map(index=>this.project(current.stations[index].point))
    const vehicles:{actual:Point,shown:Point,held:boolean}[]=[]
    for(const train of this.fleet.trains) {
      if(train.line.city!==current.city)continue
      const actual=this.project(trainPoint(train))
      const [x,y]=actual
      const taken=(pt:Point)=>terminals.some(t=>distance(pt,t)<24) || vehicles.some(t=>distance(pt,t.shown)<23)
      let chosen=actual
      if(taken(actual)){
        for(let ring=1;ring<=3;ring++){
          const radius=26*ring
          const candidates=Array.from({length:8},(_,j):Point=>{
            const angle=(j-2)*Math.PI/4
            return [x+radius*Math.cos(angle),y+radius*Math.sin(angle)]
          })
          const fit=candidates.find(p=>p[0]>=13 && p[0]<=this.width-13 && p[1]>=13 && p[1]<=this.height-13 &&
            !taken(p) && !markers.some(m=>distance(m.pt,p)<15))
          if(fit){chosen=fit;break}
        }
      }
      const [u,v]=chosen
      labels.push([u-13,v-13,u+13,v+13])
      if(chosen!==actual){
        c.beginPath()
        c.moveTo(x,y)
        c.lineTo(u,v)
        c.lineWidth=1.6
        c.strokeStyle='#436585'
        c.stroke()
      }
      vehicles.push({actual,shown:chosen,held:train.state.held})
    }
    for (const marker of markers) {
      const {pt:[x,y],line,index}=marker
      if(x<-15 || y<-15 || x>this.width+15 || y>this.height+15) continue
      const selected=line===current
      const terminal=selected && (index===from || index===to)
      const interchange=(nameCounts.get(line.stations[index].name)??0)>1
      const inTrip=selected && (index-from)*(index-to)<=0
      const radius=terminal?10:inTrip?5.3:interchange?4.7:Math.min(3.55,2.1+ratio*.32)
      const edge=interchange ? '#29465e' : line.color
      const color=index===from?'#078477':'#156be4'
      if(selected && index===this.focusIndex) {
        this.dot(x,y,radius+8,'#258afd44','#156be4',2)
      }
      if(!inTrip && !interchange) c.globalAlpha=.72
      this.dot(x,y,radius,terminal ? color:'#fff',terminal ? '#fff':edge,selected || interchange ? 2.45 : 1.15)
      c.globalAlpha=1
      if(terminal){
        c.fillStyle='#fff'
        c.font='700 11px "PingFang SC",sans-serif'
        c.textBaseline='middle'
        c.textAlign='center'
        const roundTrip=current.loop && current.stations[from].name===current.stations[to].name
        c.fillText(roundTrip?'环':index===from?'起':'终',x,y+.2)
      } else if (selected && skip.includes(index)) {
        this.dot(x,y,5,'#e1e6ec','#8393a4',1.8)
        c.beginPath()
        c.moveTo(x-3,y+3)
        c.lineTo(x+3,y-3)
        c.lineWidth=1.8
        c.strokeStyle='#5e7086'
        c.stroke()
      }
      if (inTrip || interchange) labels.push([x-radius-1,y-radius-2,x+radius+1,y+radius+2])
    }
    const priority = (a:Marker)=> {
      if(a.line===current && a.index===this.focusIndex)return -1
      if(a.line===current) return a.index===from || a.index===to ? 0 : 1
      if ((nameCounts.get(a.line.stations[a.index].name)??0)>1) return 2
      return (a.index===0 || a.index===a.line.stations.length-1) ? 3 : 4
    }
    for (const marker of markers.slice().sort((a,b)=>priority(a)-priority(b))) {
      const {line,index,pt:[x,y]}=marker
      if(x<0 || y<0 || x>this.width || y>this.height) continue
      const s=line.stations[index]
      const level=priority(marker)
      const chosen=line===current
      if(level===4 && ratio<1.24) continue
      const size=(chosen?12.5:10.4)+Math.min(2,ratio*.54)
      const text=shortName(s.name)
      c.font=`${chosen?650:500} ${size}px "PingFang SC","Microsoft YaHei",sans-serif`
      const w=c.measureText(text).width+2
      const pad=level===-1?20:level===0?13:chosen?8:6
      const dirs=[s.label,0,4,2,6,1,7,3,5]
      for(const dir of new Set(dirs)){
        const theta=(dir-2)*Math.PI/4
        const dx=Math.round(Math.cos(theta)),dy=Math.round(Math.sin(theta))
        const cx=x+dx*(pad+w/2)
        const cy=y+dy*(pad+size/2)
        const box:Box=[cx-w/2-1,cy-size/2-1,cx+w/2+1,cy+size/2+1]
        if(box[0]<1 || box[1]<1 || box[2]>this.width-1 || box[3]>this.height-1) continue
        if(labels.some(other=>overlaps(box,other))) continue
        labels.push(box)
        c.textAlign='center'
        c.textBaseline='middle'
        c.lineWidth=3.5
        c.strokeStyle='#f6fafc'
        c.strokeText(text,cx,cy)
        c.fillStyle=chosen?'#0c2840':level===2?'#42586d':'#586f82'
        c.fillText(text,cx,cy)
        break
      }
    }
    for(const {shown:[x,y],held} of vehicles) {
      this.dot(x,y,10.6,held?'#7c8c9b':'#163b60','#fff',1.9)
      c.fillStyle='#fff'
      c.beginPath()
      c.roundRect(x-5,y-6,10,10,2)
      c.fill()
      c.fillStyle='#2e6085'
      c.fillRect(x-3.5,y-4.5,7,4.2)
      c.fillStyle='#fff'
      c.fillRect(x-3.9,y+4,2,1.9)
      c.fillRect(x+1.9,y+4,2,1.9)
    }
  }

  dispose() {
    this.abort.abort()
    this.observer.disconnect()
  }
}
