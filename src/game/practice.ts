import { Fleet, type Options } from './fleet'
import { byId, fullTrip, validTrip } from './network'
import { Track, surveyAt } from '../world/track'
import {Train} from './train'

export const practiceTitles={
  rain:'夏雨练习',snow:'冬雪练习',
  liziba:'李子坝穿楼 · 往鱼洞','liziba-return':'李子坝穿楼 · 往较场口',
  tram201:'大连 201 路 · 民主广场进站',
  tram202:'大连 202 路 · 解放广场至功成街',
  shengli:'大连 201 路 · 胜利桥进站',
  xinghai:'大连 202 路 · 星海广场弯道',
  heishijiao:'大连 202 路 · 黑石礁往学苑广场',
  'heishijiao-return':'大连 202 路 · 学苑广场往黑石礁',
  xueyuan:'大连 202 路 · 学苑广场往海事大学',
  'xueyuan-return':'大连 202 路 · 海事大学往学苑广场',
  beijiushui:'青岛 11 号线 · 北九水进站',
  'beijiushui-map':'青岛 11 号线 · 北九水站区',
  zaoshanlu:'青岛 2 号线 · 枣山路站区',
  tianlilu:'重庆 9 号线 · 天梨路站区',
  shapingba:'重庆 9 号线 · 沙坪坝站区',
  section:'站间试驾',
  sy9:'沈阳 9 号线 · 开往建筑大学',
}
export type PracticeMode=keyof typeof practiceTitles
export function selectedSection(params:URLSearchParams){
  const lineId=params.get('line')??''
  const start=params.get('from'),end=params.get('to')
  if(!start || !end || !/^\d+$/.test(start) || !/^\d+$/.test(end))return
  const from=Number(start),to=Number(end)
  const trip={lineId,from,to,skip:[]}
  if(Math.abs(from-to)===1 && validTrip(trip))return trip
}

const params=new URLSearchParams(typeof window==='undefined'?'':window.location.search)
const requested=params.get('practice')
const segment=requested==='section'?selectedSection(params):undefined
function selectedPoint(key:'bridge'|'under'|'over'|'inspect'){
  const raw=params.get(key)
  if(!segment || !raw || !/^\d{1,6}$/.test(raw))return
  const {lineId,from,to}=segment
  const at=Number(raw)
  const start=surveyAt(lineId,Math.min(from,to))
  const end=surveyAt(lineId,Math.max(from,to))
  return at>=start && at<end?at:undefined
}
const bridge=selectedPoint('bridge')
const under=bridge===undefined?selectedPoint('under'):undefined
const over=bridge===undefined && under===undefined?selectedPoint('over'):undefined
const inspection=(bridge??under??over)===undefined?selectedPoint('inspect'):undefined
function markerQuery(){
  if(bridge!==undefined)return '&bridge='+bridge
  if(under!==undefined)return '&under='+under
  if(over!==undefined)return '&over='+over
  if(inspection!==undefined)return '&inspect='+inspection
  return ''
}
const eligible=requested && Object.hasOwn(practiceTitles,requested) && (requested!=='section' || segment)
export const practiceMode=eligible?requested as PracticeMode:undefined
export const railOverlook=segment && (over!==undefined || bridge!==undefined)
  ?{lineId:segment.lineId,at:over??bridge!,bridge:bridge!==undefined}:undefined
export const practiceLink=segment
  ? `/?practice=section&line=${segment.lineId}&from=${segment.from}&to=${segment.to}`+markerQuery()
  : `/?practice=${practiceMode}`

interface Observation {
  line:string
  station:string
  meters:number
  speed:number
  reverse?:boolean
  camera?:'front'|'outside'
}
const observations:Partial<Record<PracticeMode,Observation>>={
  tram201:{line:'dl201',station:'民生街',meters:192,speed:32},
  tram202:{line:'dl202',station:'解放广场',meters:122,speed:36},
  shengli:{line:'dl201',station:'民生街',meters:256,speed:32,reverse:true,camera:'front'},
  xinghai:{line:'dl202',station:'星海广场',meters:18,speed:30,camera:'front'},
  heishijiao:{line:'dl202',station:'黑石礁',meters:24,speed:24,camera:'front'},
  'heishijiao-return':{line:'dl202',station:'学苑广场地铁站',meters:446,speed:32,reverse:true,camera:'front'},
  xueyuan:{line:'dl202',station:'学苑广场地铁站',meters:340,speed:24,camera:'front'},
  'xueyuan-return':{line:'dl202',station:'海事大学',meters:82,speed:30,reverse:true,camera:'front'},
  beijiushui:{line:'qd11',station:'北宅',meters:3158,speed:60,camera:'front'},
  sy9:{line:'sy9',station:'怒江公园',meters:540,speed:50},
}

const aerialStarts:Partial<Record<PracticeMode,{line:string;station:string}>>={
  'beijiushui-map':{line:'qd11',station:'北九水'},
  zaoshanlu:{line:'qd2',station:'枣山路'},
  tianlilu:{line:'cq9',station:'天梨路'},
  shapingba:{line:'cq9',station:'沙坪坝'},
}

/** 练习继承声音和显示偏好，使用独立车队，退出后恢复原行程。 */
export function practiceFleet(mode:PracticeMode,settings:Options,section=segment,bridgeAt=bridge,underAt=under,overAt=over,inspectAt=inspection) {
  const fleet=new Fleet()
  const {quality,motion,sound,volume,announcements}=settings
  Object.assign(fleet.options,{quality,motion,sound,volume,announcements})
  if(mode==='section'){
    if(!section)throw new Error('需要指定相邻两站')
    let trip=section
    const crossingPoint=underAt??overAt
    if(crossingPoint!==undefined && bridgeAt===undefined){
      // 桥在始发站的车身上方时，前窗已越过桥位。把起点向后移一站，仍正常停靠原站。
      const {from,to}=section
      const previous={...section,from:from-Math.sign(to-from)}
      if(validTrip(previous)){
        const start=new Track(new Train('T01',section))
        if(start.distanceAt(crossingPoint+.5)<28)trip=previous
      }
    }
    fleet.assign(trip)
    fleet.trains=[fleet.active]
    fleet.active.setAuto(true)
    fleet.options.camera='front'
    fleet.options.mapFolded=true
    fleet.setWeather(settings.season,'clear')
    const marker=bridgeAt??crossingPoint??inspectAt
    if(marker!==undefined){
      const train=fleet.active
      const track=new Track(train)
      const entry=track.distanceAt(marker+.5)
      const crossing=underAt!==undefined && bridgeAt===undefined
      // 待核实点可以在路基或洞口，不能先假定此处已经有高架。
      const inspecting=inspectAt!==undefined && bridgeAt===undefined && crossingPoint===undefined
      const visible=inspecting || (crossing?track.environment(entry)!=='tunnel':track.environment(entry)==='elevated')
      if(entry>=-track.trainLength*.5 && entry<track.length && visible){
        fleet.options.camera=crossing || inspecting?'front':'outside'
        const tram=train.line.kind==='tram'
        // 临近到站时，预留足够距离让自动驾驶正常减速。
        const position=entry-(tram?(crossing?86:62):overAt!==undefined?85:137)
        if(position>20){
          const speed=Math.min(train.limit/3.6,tram?7.2:10)
          Object.assign(train.state,{position,phase:'driving',speed})
        }
      }
    }
    return fleet
  }
  const start=aerialStarts[mode]
  if(start){
    // 把练习车停在观察站。退出鸟瞰后可直接从该站开车，不会错过站台。
    const route=fullTrip(start.line)
    route.from=byId[start.line].stations.findIndex(stop=>stop.name===start.station)
    if(route.from===route.to)route.to=0
    fleet.assign(route)
    fleet.trains=[fleet.active]
    fleet.options.camera='street'
    fleet.options.mapFolded=true
    fleet.setWeather(settings.season,'clear')
    return fleet
  }
  const monorail=mode==='liziba' || mode==='liziba-return'
  const scene=observations[mode]
  const route=fullTrip(scene?.line??(monorail?'cq2':'dl12'))
  if(mode==='liziba-return' || scene?.reverse)[route.from,route.to]=[route.to,route.from]
  fleet.assign(route)
  const train=fleet.active
  fleet.trains=[train]
  const origin=scene?.station??'塔河湾'
  const current=monorail?train.stops.findIndex(stop=>stop.name==='李子坝')-1:
    train.stops.findIndex(stop=>stop.name===origin)
  const position=train.stops[current].distance+(scene?.meters??(monorail?140:2440))
  const speed=(scene?.speed??50)/3.6
  Object.assign(train.state,{current,position,phase:'driving',speed,auto:true})
  if(mode==='rain' || mode==='snow'){
    fleet.options.wipers='off'
    fleet.setWeather(mode==='rain'?'summer':'winter',mode)
  }else{
    Object.assign(fleet.options,{camera:scene?.camera??'outside',mapFolded:true})
    fleet.setWeather(settings.season,'clear')
  }
  return fleet
}
