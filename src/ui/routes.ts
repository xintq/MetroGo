import { byId, cities, cityLines, featured, fullTrip, itinerary, lineTitle, loopDirection, shortName, transfers, validTrip, type City, type Line, type Trip } from '../game/network'
import { operatorMark } from '../game/operators'
import { MAX_TRAINS, type Fleet } from '../game/fleet'
import { el } from './console'
import { icon } from './icons'
import { Diagram } from './diagram'
import { areaOf } from '../world/street-data'

export type PreviewArea=(line:Line,stationIndex:number)=>void

const selected=(value:boolean)=>value?'selected':''
const isChecked=(value:boolean)=>value?'checked':''
const numberKm=(d:number)=>(d/1000).toFixed(2)

export function routeTag(line:Line) {
  const dark = ['#FCD600','#EB81B9'].includes(line.color)
  return `<span class="route-tag" style="background:${line.color};color:${dark?'#122941':'#fff'}">${line.name}</span>`
}

function options(line:Line,from:number,other:number) {
  return line.stations.map((station,i)=>
    `<option value="${i}" ${selected(i===from)} ${i===other?'disabled':''}>${station.name}</option>`
  ).join('')
}

export class RoutePlanner {
  private trip:Trip
  private chart: Diagram
  private abort=new AbortController()
  private lineMode=false
  private panel=el<HTMLDialogElement>('panel')
  private pendingConfirm=false

  constructor(private fleet:Fleet, private create:boolean, private done:(message:string)=>void,private preview:PreviewArea) {
    this.trip=structuredClone(fleet.active.state.trip)
    const city=byId[this.trip.lineId].city
    if (create) {
      const unused=cityLines(city).find(l=>!fleet.trains.some(t=>t.line===l))
      if (unused) this.trip=fullTrip(unused.id)
    }
    this.panel.innerHTML=`
      <div class="planner-heading">
        <h2 id="modal-title">${icon('Map',24)} 线路图</h2>
        <div class="segments city-picker" aria-label="城市">${Object.entries(cities).map(([id,name])=>
          `<button data-city="${id}" aria-pressed="${city===id}"><img width="23" height="23" src="${operatorMark(id as City)}" alt="">${name}</button>`).join('')}</div>
        <button data-close class="close" aria-label="关闭">${icon('X',22)}</button>
      </div>
      <div class="line-rail">
        <button data-plan="previous-lines" title="前面的线路" aria-label="前面的线路" hidden>${icon('ChevronLeft',18)}</button>
        <div class="line-options" id="line-options" aria-label="选择线路"></div>
        <button data-plan="next-lines" title="后面的线路" aria-label="后面的线路" hidden>${icon('ChevronRight',18)}</button>
      </div>
      <div class="planner">
        <div class="chart">
          <canvas id="diagram" tabindex="0" aria-label="线网图，拖动平移、滚轮或双指缩放，点击车站可设置行程"></canvas>
          <div class="map-mode segments">
            <button data-plan="city-fit" aria-pressed="true">全网</button><button data-plan="line-fit" aria-pressed="false">本线</button>
          </div>
          <div class="zoom-tools">
            <button aria-label="放大" data-plan="in">${icon('Plus')}</button>
            <button aria-label="缩小" data-plan="out">${icon('Minus')}</button>
            <button aria-label="还原地图" data-plan="fit">${icon('LocateFixed')}</button>
          </div>
          <div id="map-station" hidden></div>
          <div class="chart-legend">${icon('TramFront',15)} 运营列车 <i></i> 换乘站<span> · 点击车站安排行程</span></div>
        </div>
        <div class="plan-side">
          <div id="plan-details"></div>
          <div class="stop-list" id="stop-list"></div>
          <div class="plan-actions">
            <label class="create-check"><input type="checkbox" id="create-train" ${isChecked(this.create)} ${fleet.trains.length>=MAX_TRAINS?'disabled':''}> 保留当前列车，新增一列</label>
            <span class="plan-warn" id="plan-warn" hidden></span>
            <button class="primary" data-plan="apply">${icon('Play',18)}<span id="apply-copy">开始驾驶</span></button>
          </div>
        </div>
      </div>`
    this.chart=new Diagram(el('diagram'),this.trip,fleet,this.pickStation)
    this.refresh(true)
    this.bind()
  }

  private lineArrows=()=>{
    const list=el('line-options')
    const rail=list.parentElement!
    const back=rail.firstElementChild as HTMLButtonElement
    const next=rail.lastElementChild as HTMLButtonElement
    const overflow=list.scrollWidth>rail.clientWidth+1
    back.hidden=next.hidden=!overflow
    back.disabled=list.scrollLeft<=1
    next.disabled=list.scrollLeft+list.clientWidth>=list.scrollWidth-1
  }

  private pickStation=(line:Line,index:number)=>{
    if (line.id!==this.trip.lineId) this.openRoute(line.id)
    const station=line.stations[index]
    const popup=el('map-station')
    popup.hidden=false
    const area=areaOf(line,station)
    const inside=(index-this.trip.from)*(index-this.trip.to)<0
    const type=station.enclosedHall?'下沉式车站':{tunnel:'地下站',ground:'地面站',elevated:'高架站'}[station.type]
    popup.innerHTML=`
      <div class="station-heading">${routeTag(line)} <strong>${station.name}</strong> <small>${type}</small>
        <button data-plan="dismiss" aria-label="关闭站点">${icon('X',17)}</button>
      </div>
      <div class="station-brief">
        <span>${station.right?'右':'左'}侧开门${area.roads[0]?' · '+area.roads[0]:''}</span>
        <button data-explore="${index}">${icon('MapPinned',15)} ${area.pano?'看街景':area.still?.kind==='exterior'?'看实拍':'看站外'}</button>
      </div>
      <div class="station-picks">
        <button data-pick="from" data-index="${index}" ${index===this.trip.to?'disabled':''}>设为起点</button>
        <button data-pick="to" data-index="${index}" ${index===this.trip.from?'disabled':''}>设为终点</button>
        ${inside?`<button data-pick="skip" data-index="${index}">${this.trip.skip.includes(index)?'恢复停靠':'越站通过'}</button>`:''}
      </div>`
    this.chart.center(index,popup.getBoundingClientRect().height)
    this.panel.querySelectorAll<HTMLButtonElement>('[data-find]').forEach(item=>{
      item.classList.toggle('picked',item.dataset.find===String(index))
    })
  }

  private openRoute(id:string) {
    this.trip=fullTrip(id)
    this.refresh(true)
  }

  private refresh(refit=false) {
    const {from,to,lineId,skip}=this.trip
    const line=byId[lineId]
    const city=line.city
    this.pendingConfirm=false
    el('plan-warn').hidden=true
    el('map-station').hidden=true
    this.panel.querySelectorAll<HTMLButtonElement>('[data-city]').forEach(node=>{
      node.setAttribute('aria-pressed',String(node.dataset.city===city))
    })
    if(refit){
      el('line-options').innerHTML=cityLines(city).map(l=>
        `<button data-line="${l.id}" aria-pressed="${lineId===l.id}" style="--track:${l.color}">
          <i></i>${lineTitle(l)}</button>`
      ).join('')
      this.lineArrows()
      el('line-options').querySelector('[aria-pressed="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'})
    }
    const stops=itinerary(this.trip)
    const estimated = line.stations.slice(Math.min(from,to)+1,Math.max(from,to)+1).some(s=>s.estimated)
    el('plan-details').innerHTML=`
      <div class="plan-summary">${routeTag(line)}
        <strong>${stops.length-skip.length} 站</strong>
        <span>${estimated?'约 ':''}${numberKm(stops.at(-1)!.distance)} km</span>
        <button class="reset-trip" data-plan="restore" title="恢复全程和各站停靠">全程全停</button>
      </div>
      <div class="range-form">
        <label><span>起点</span><select id="from" aria-label="起点站">${options(line,from,to)}</select></label>
        <button data-plan="reverse" title="交换起终点" aria-label="交换起终点">${icon('ArrowRightLeft',20)}</button>
        <label><span>终点</span><select id="to" aria-label="终点站">${options(line,to,from)}</select></label>
      </div>
      <div class="list-head"><strong>${line.loop?loopDirection(this.trip)+' · 经'+stops[1].name:'沿途停靠'}</strong><small>${skip.length?`越过 ${skip.length} 站`:'取消勾选可越站'}</small></div>`
    const list=el('stop-list')
    const scroll=refit?0:list.scrollTop
    list.style.setProperty('--track',line.color)
    list.innerHTML=stops.map((s,i)=>{
      const fixed=s.index===from || s.index===to
      const transfer=transfers(line,s.name)
      const km=i?numberKm(s.distance-stops[i-1].distance):''
      const prevEst=line.stations[s.index+(to>from?0:1)]?.estimated
      const note=`${s.right?'右':'左'}侧开门${i?`，距前一站${prevEst?'约':''}${km} 公里`:''}`
      return `<div class="stop ${s.pass?'pass':''}">
        <button class="find-stop" title="${note}" data-find="${s.index}"><i></i><span>${s.name}</span>
          ${transfer.map(l=>`<b style="background:${l.color};color:${l.color==='#FCD600'?'#102b3e':'#fff'}">${l.number.replace('b','支')}</b>`).join('')}
        </button>
        ${fixed ? `<small>${s.index===from?'起点':'终点'}</small>` :
          `<label><span>${s.pass?'越站':`${prevEst?'约 ':''}${km} km`}</span>
            <input data-stop="${s.index}" aria-label="停靠${s.name}" type="checkbox" ${isChecked(!s.pass)}>
          </label>`}
        </div>`
    }).join('')
    list.scrollTop=scroll
    this.chart.update(this.trip,refit)
    this.updateAction()
  }

  private sameTrip(){
    const a=this.fleet.active.state.trip
    const b=this.trip
    return a.lineId===b.lineId && a.from===b.from && a.to===b.to &&
      a.skip.length===b.skip.length && a.skip.every(i=>b.skip.includes(i))
  }

  private updateAction() {
    el('apply-copy').textContent=this.create?'新增并驾驶':this.sameTrip()?'返回驾驶室':'按此线路出发'
  }

  private choose(field:string,index:number) {
    const t=this.trip
    if (field==='skip') {
      if((index-t.from)*(index-t.to)>=0) return
      t.skip = t.skip.includes(index)?t.skip.filter(i=>i!==index):[...t.skip,index]
    } else {
      if (field==='from' && index!==t.to) t.from=index
      if (field==='to' && index!==t.from) t.to=index
      t.skip=t.skip.filter(i=>(i-t.from)*(i-t.to)<0)
    }
    this.refresh()
  }

  private apply() {
    if (!validTrip(this.trip)) return
    if(!this.create && this.sameTrip()) {
      this.done('')
      return
    }
    const train=this.fleet.active
    if(!this.create && !this.pendingConfirm && (train.state.position>0 || train.doorLocked)) {
      this.pendingConfirm=true
      el('plan-warn').hidden=false
      el('plan-warn').textContent=`${train.state.id} 将结束当前行程，累计成绩保留。`
      el('apply-copy').textContent='确认换线出发'
      return
    }
    if(!this.fleet.command({type:'assign',trip:this.trip,create:this.create})){
      this.done(`${this.fleet.active.state.id} 已在${shortName(this.fleet.active.current.name)}就位`)
    }
  }

  private fit(line:boolean) {
    this.lineMode=line
    for(const mode of ['city','line']){
      this.panel.querySelector(`[data-plan="${mode}-fit"]`)?.setAttribute('aria-pressed',String(line===(mode==='line')))
    }
    this.chart.fit(line)
  }

  private bind() {
    const opts={signal:this.abort.signal}
    const list=el('line-options')
    list.addEventListener('scroll',this.lineArrows,opts)
    const observer=new ResizeObserver(this.lineArrows)
    observer.observe(list.parentElement!)
    opts.signal.addEventListener('abort',()=>observer.disconnect())
    this.panel.addEventListener('change',ev=>{
      const target=ev.target as HTMLInputElement
      if(target.id==='create-train') {
        this.create=target.checked
        this.pendingConfirm=false
        el('plan-warn').hidden=true
        this.updateAction()
      } else if(target.id==='from' || target.id==='to') {
        this.choose(target.id,Number(target.value))
        el(target.id).focus()
      } else if (target.dataset.stop) {
        this.choose('skip',Number(target.dataset.stop))
        this.panel.querySelector<HTMLInputElement>(`[data-stop="${target.dataset.stop}"]`)?.focus({preventScroll:true})
      }
    },opts)
    this.panel.addEventListener('click',ev=>{
      const btn=(ev.target as HTMLElement).closest('button')
      if (!btn) return
      const {city,line,plan,pick,index,find,explore}=btn.dataset
      if(plan==='previous-lines' || plan==='next-lines'){
        const step=plan==='next-lines'?1:-1
        list.scrollBy({left:step*list.clientWidth*.8,behavior:'smooth'})
        return
      }
      if(explore!==undefined) {
        this.preview(byId[this.trip.lineId],Number(explore))
        return
      }
      if(city && city!==byId[this.trip.lineId].city) this.openRoute(featured[city as City])
      if(line && line!==this.trip.lineId) this.openRoute(line)
      if(pick && index) this.choose(pick,Number(index))
      if(find){
        this.pickStation(byId[this.trip.lineId],Number(find))
      }
      switch(plan){
        case 'line-fit': this.fit(true);break
        case 'city-fit': this.fit(false);break
        case 'restore': this.openRoute(this.trip.lineId);break
        case 'fit': this.chart.fit(this.lineMode);break
        case 'in': this.chart.zoom(1.38);break
        case 'out': this.chart.zoom(1/1.38);break
        case 'reverse':
          this.trip={...this.trip,from:this.trip.to,to:this.trip.from}
          this.refresh()
          el('stop-list').scrollTop=0
          break
        case 'dismiss':
          el('map-station').hidden=true
          this.panel.querySelector('.find-stop.picked')?.classList.remove('picked')
          this.chart.clearSelection()
          break
        case 'apply': this.apply();break
      }
    },opts)
  }
  dispose(){
    this.abort.abort()
    this.chart.dispose()
  }
}
