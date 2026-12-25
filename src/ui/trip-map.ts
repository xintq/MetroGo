import { shortName } from '../game/network'
import type { Train } from '../game/train'
import { Track } from '../world/track'
import { icon } from './icons'

interface Sample {x:number;y:number;at:number;along:number}
interface Label {x:number;y:number;width:number}
const width=312,height=136
const digits=(x:number)=>x.toFixed(2)

/** 从驾驶轨迹取样，按本次行程的起点和行车方向投影。中途越站也保留地理位置。 */
export function routeTrace(train:Train) {
  const track=new Track(train,true)
  const meters=new Set(train.stops.map(stop=>stop.distance))
  for(let d=0;d<track.length;d+=86)meters.add(d)
  const points=[...meters].sort((a,b)=>a-b).map(at=>{
    const f=track.frame(at-track.trainLength*.5)
    return {at,x:f.x,y:f.z,along:0}
  })
  const east=points.map(p=>p.x),south=points.map(p=>p.y)
  const left=Math.min(...east),right=Math.max(...east)
  const top=Math.min(...south),bottom=Math.max(...south)
  const scale=Math.min((width-39)/Math.max(1,right-left),(height-34)/Math.max(1,bottom-top))
  const centerX=(left+right)*.5,centerY=(top+bottom)*.5
  const indices=new Map<number,number>()
  for(const [i,p] of points.entries()){
    p.x=width*.5+(p.x-centerX)*scale
    p.y=height*.5+(p.y-centerY)*scale
    if(i>0){
      const last=points[i-1]
      p.along=last.along+Math.hypot(p.x-last.x,p.y-last.y)
    }
    indices.set(p.at,i)
  }
  return {points,stops:train.stops.map(stop=>points[indices.get(stop.distance)!])}
}

function names(train:Train,stops:Sample[]){
  const occupied:Label[]=[]
  const order=new Set([train.nextIndex,train.state.current,0,stops.length-1])
  for(let i=1;i<6;i++)order.add(Math.round(i*(stops.length-1)/6))
  for(let i=0;i<stops.length;i++)order.add(i)
  let result=''
  for(const index of order){
    const p=stops[index],stop=train.stops[index]
    const name=shortName(stop.name)
    const w=Array.from(name).length*12.6+7
    const focus=index===train.nextIndex || index===train.state.current
    for(const [u,v] of [[0,-15],[0,16],[1,1],[-1,1],[1,-14],[-1,15],[0,-30],[0,31]]){
      const x=Math.max(w*.5+3,Math.min(width-w*.5-3,p.x+u*(8+w*.5)))
      const y=p.y+v
      if(y<8 || y>height-8)continue
      if(occupied.some(t=>Math.abs(t.x-x)<(w+t.width)*.5+3 && Math.abs(t.y-y)<16))continue
      if(stops.some(q=>Math.abs(q.x-x)<w*.5+2 && Math.abs(q.y-y)<10))continue
      occupied.push({x,y,width:w})
      result+=`<text x="${digits(x)}" y="${digits(y+4)}" class="${focus?'focus':''}">${name}</text>`
      break
    }
    if(occupied.length>=9)break
  }
  return result
}

export class TripMap {
  private host=document.getElementById('trip-map')!
  private content=document.getElementById('map-drawing')!
  private toggle=this.host.querySelector<HTMLButtonElement>('[data-action="fold-map"]')!
  private train?:Train
  private trip=''
  private station=-1
  private folded?:boolean
  private samples?:ReturnType<typeof routeTrace>
  private progress?:SVGPathElement
  private marker?:SVGGElement
  private index=0
  private last=-1

  private rebuild(t:Train){
    if(!this.samples)return
    const {points,stops}=this.samples
    const line=points.map((p,i)=>`${i?'L':'M'}${digits(p.x)} ${digits(p.y)}`).join(' ')
    const dots=stops.map((p,i)=>{
      const s=t.stops[i]
      const style=s.pass?'pass':i===t.nextIndex?'next':i<=t.state.current?'passed':''
      const radius=i===t.nextIndex?4.7:stops.length>28?2.45:3.3
      return `<circle class="stop ${style}" cx="${digits(p.x)}" cy="${digits(p.y)}" r="${radius}"><title>${s.name}${s.pass?' · 越站':''}</title></circle>`
    }).join('')
    document.getElementById('map-title')!.innerHTML=`<i></i><strong>${t.originLabel}</strong>${icon('ArrowRight',15)}<strong>${shortName(t.end.name)}</strong>`
    this.content.innerHTML=`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${t.line.name} 全程 ${stops.length} 站">
      <path class="trace-border" d="${line}"/><path class="trace" d="${line}"/>
      <path class="travel" pathLength="1" d="${line}"/>${dots}
      <g class="map-names">${names(t,stops)}</g>
      <g class="marker"><polygon points="7,-4.6 16,0 7,4.6" fill="#6fffdc" stroke="#092636" stroke-width="1.5"/><circle r="9" fill="#63ffda55"/><circle r="5.6" fill="#32efc4" stroke="#fff" stroke-width="1.75"/></g>
    </svg>`
    this.progress=this.content.querySelector('.travel')!
    this.marker=this.content.querySelector('.marker')!
    this.station=t.state.current
    this.last=-1
  }

  update(t:Train,folded:boolean){
    if(this.folded!==folded){
      this.folded=folded
      this.host.classList.toggle('folded',folded)
      this.content.hidden=folded
      this.toggle.title=(folded?'展开':'折叠')+'全程路线图（L）'
      this.toggle.setAttribute('aria-label',this.toggle.title)
      this.toggle.setAttribute('aria-expanded',String(!folded))
      this.toggle.innerHTML=folded?icon('Route',21):icon('ChevronUp',18)
    }
    if(folded)return
    const {from,to,skip}=t.state.trip
    const trip=`${t.line.id}-${from}-${to}-${skip.join(',')}`
    if(t!==this.train || this.trip!==trip){
      this.train=t
      this.trip=trip
      this.samples=routeTrace(t)
      this.station=-1
      this.index=0
    }
    if(this.station!==t.state.current)this.rebuild(t)
    const d=t.state.position
    if(!this.samples || (Math.abs(d-this.last)<.85 && d!==t.end.distance) || d===this.last)return
    this.last=d
    const {points}=this.samples
    while(this.index+2<points.length && points[this.index+1].at<d)this.index++
    while(this.index>0 && points[this.index].at>d)this.index--
    const p=points[this.index],q=points[this.index+1]
    const ratio=Math.max(0,Math.min(1,(d-p.at)/(q.at-p.at)))
    const x=p.x+(q.x-p.x)*ratio,y=p.y+(q.y-p.y)*ratio
    const fraction=(p.along+(q.along-p.along)*ratio)/Math.max(.00001,points.at(-1)!.along)
    const angle=Math.atan2(q.y-p.y,q.x-p.x)*180/Math.PI
    this.marker!.setAttribute('transform',`translate(${digits(x)} ${digits(y)}) rotate(${digits(angle)})`)
    this.progress!.setAttribute('stroke-dasharray',`${fraction.toFixed(6)} 1`)
  }
}
