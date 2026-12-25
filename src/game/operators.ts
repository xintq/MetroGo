import type { City, Line } from './network'

const operators={
  dl:'大连地铁',sy:'沈阳地铁',qd:'青岛地铁',cq:'重庆轨道交通',
}

export function operatorName(service:City|Line) {
  if(typeof service==='string')return operators[service]
  return service.kind==='tram'?'大连有轨电车':operators[service.city]
}

export function operatorMark(city:City) {
  return `/world/operators/${city}.png`
}

/** 车辆显示屏、站名牌上的线路简写。市郊和环线使用原称。 */
export function lineSymbol(line:Line) {
  if(line.loop)return '环'
  return line.number.match(/^\d+/)?.[0] ?? line.name.replace(/线$/,'')
}
