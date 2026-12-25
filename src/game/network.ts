import { dataset } from '../data/service.ts'

export type City = 'dl' | 'sy' | 'qd' | 'cq'
export type Environment = 'tunnel' | 'elevated' | 'ground'
export type Point = [number, number]
export interface Station {
  name: string
  en: string
  geo: Point
  point: Point
  label: number
  at: number
  type: Environment
  enclosedHall?: boolean
  right: boolean
  estimated?: boolean
}
export interface Line {
  id: string
  city: City
  number: string
  name: string
  color: string
  speed: number
  cars: number
  kind?: 'monorail'|'tram'
  carLength?: number
  loop?: boolean
  trace: Point[]
  stations: Station[]
}
export interface Trip {
  lineId: string
  from: number
  to: number
  skip: number[]
}
export interface Stop extends Station {
  index: number
  distance: number
  pass: boolean
}

export const cities: Record<City, string> = { dl:'大连', sy:'沈阳', qd:'青岛', cq:'重庆' }
export const lines = (await dataset<Line[]>('network')).sort((a,b) => {
  if (a.city !== b.city) return Object.keys(cities).indexOf(a.city)-Object.keys(cities).indexOf(b.city)
  const first=parseInt(a.number),second=parseInt(b.number)
  if(!Number.isFinite(first))return Number.isFinite(second)?1:0
  if(!Number.isFinite(second))return -1
  return first-second || a.number.length-b.number.length
})
export const byId = Object.fromEntries(lines.map(line => [line.id, line]))
export const featured = {dl:'dl3', sy:'sy2', qd:'qd11', cq:'cq2'}

export function fullTrip(lineId: string): Trip {
  return {lineId, from:0, to:byId[lineId].stations.length-1, skip:[]}
}

export function validTrip(trip: Trip): boolean {
  if (!trip || !Object.hasOwn(byId, trip.lineId)) return false
  const {from, to, skip} = trip
  const valid = (i: number) => Number.isInteger(i) && i>=0 && i < byId[trip.lineId].stations.length
  return valid(from) && valid(to) && from !== to && Array.isArray(skip) &&
    skip.every(i => valid(i) && (i-from)*(i-to)<0)
}

export function itinerary(trip: Trip): Stop[] {
  if (!validTrip(trip)) throw new Error('区间起终点或停靠站无效')
  const {from, to, skip, lineId} = trip
  const stops: Stop[] = []
  const stations = byId[lineId].stations
  for (let i=from; ; i+= Math.sign(to-from)) {
    const station = stations[i]
    stops.push({
      ...station,
      index:i,
      distance:Math.abs(station.at-stations[from].at),
      pass:skip.includes(i),
    })
    if (i===to) break
  }
  return stops
}

export function limitFor(line: Line, index: number) {
  if (line.id==='qd1') return index<14 ? 90 : index<26 ? 80 : 100
  if (line.id==='qd13') return index<18 ? 100 : index<21 ? 105 : 115
  return line.speed
}

export function lineTitle(line: Line) {
  if (line.id === 'qd11' || line.id === 'qd13') return `${line.name}（${line.number}号线）`
  if (line.kind==='tram')return `${line.name}有轨电车`
  return line.name
}

/** 重庆图书馆往天星桥为内环，往凤鸣山为外环，与始发录音的方向一致。 */
export function loopDirection(trip:Trip) {
  if(!byId[trip.lineId].loop)return ''
  return trip.to>trip.from?'内环':'外环'
}

export function cityLines(city: City) {
  return lines.filter(line => line.city===city)
}

export function placeKey(line:Line,name:string) {
  return (line.kind==='tram'?'dltram':line.city)+'-'+name
}

export function transfers(line: Line, name: string) {
  return lines.filter(l => l.city===line.city && l.id!==line.id && l.stations.some(s=>s.name===name))
}

export function shortName(name: string) {
  return name.replace(/\(.+?\)/g,'')
}

export function formatDistance(m: number) {
  return m >= 1000 ? `${(m/1000).toFixed(2)} km` : `${Math.max(0, Math.round(m))} m`
}

/** 模拟线路导览。 */
export const trivia: Record<string, string> = {
  dl201:'大连电车已有百年历史。留意这辆老式电车的木质窗框，车顶的受电弓负责取电。',
  dl202:'202 路经过星海广场、星海公园和黑石礁，铰接处可以让三段车身一起转弯。',
  cq1:'列车从朝天门出发，经过沙坪坝和大学城，向西抵达璧山。',
  cq2:'2 号线的列车跨坐在一根轨道梁上。经过李子坝时，列车将从楼房中穿过。',
  cq3:'单轨列车有走行轮、导向轮和稳定轮，轮胎分别接触轨道梁的顶部和两侧。',
  cq3b:'空港线在碧津衔接 3 号线正线，向北开往举人坝。',
  cq4:'4 号线途经重庆北站北广场和复盛，连接中心城区和龙兴。',
  cq5:'在大石坝和红岩村之间，列车经红岩村大桥跨过嘉陵江。',
  cq6:'6 号线穿越两江。东水门大桥跨长江，千厮门大桥跨嘉陵江。',
  cq6b:'东站段从刘家坪经过百乐园、桃花桥，前往重庆东站。',
  cq9:'9 号线经过沙坪坝、观音桥和江北城。留意列车车窗下的紫红色腰带。',
  cq10:'10 号线既停靠重庆北站，也连接江北机场的 T2 和 T3 航站楼。',
  cq15:'15 号线是一条快速线路。速度越高，停车前需要预留的制动距离越长。',
  cq18:'经过四川美术学院和黄桷坪之后，可以沿着长江一侧寻找南岸的建筑。',
  cqgb:'国博线在礼嘉衔接 6 号线，沿途可前往重庆国际博览中心。',
  cqloop:'从重庆图书馆出发，沿环线开一圈便会回到同一座车站。试一试反向行驶。',
  cqjt:'江跳线连接跳磴和圣泉寺。双流制列车能在不同的供电制式间切换。',
  cqbt:'璧铜线从璧山开往铜梁西，沿途经过大路、庆隆和科创新城。',
  dl1:'在西安路可以换乘 2 号线。星海广场和黑石礁都是沿线车站。',
  dl2:'2 号线把大连北站、周水子机场和海之韵连接起来。',
  dl3:'这条线曾叫“大连快轨”。四节车厢组成一列车，车顶的受电弓从接触网取电。',
  dl3b:'列车从开发区经通世泰开往九里，九里连接 13 号线。',
  dl5:'大连站与梭鱼湾南之间要穿过海底隧道。海水上方的船和下方的列车可以同时通过。',
  dl12:'河口是 1 号线和 12 号线的换乘站。从这里向西可以前往旅顺。',
  dl13:'13 号线的高架区间穿过城市和田野，设计速度可达每小时 120 公里。',
  sy1:'青年大街是 1 号线和 2 号线的换乘站。两条线在这里十字交会。',
  sy2:'2 号线全线都在地下。乘客可以从沈阳北站乘地铁直达桃仙机场。',
  sy3:'数一数李达到余良之间的高架车站。越过余良后，列车会逐渐驶入地下。',
  sy4:'4 号线可以带乘客到沈阳北站和沈阳南站，接驳不同的铁路列车。',
  sy9:'两条线路在车站交会时，乘客可以沿换乘通道换车，不必走到地面。',
  sy10:'10 号线和 9 号线在淮河街沈医二院、长青南街两次相遇。',
  qd1:'团岛与凤凰岛之间的地铁隧道从胶州湾海底穿过。',
  qd2:'在五四广场可以换乘 3 号线和 8 号线。留意地图上不同颜色的线路。',
  qd3:'3 号线是青岛最早开通的地铁线路，连接青岛站和青岛北站。',
  qd4:'4 号线向东开到大河东，那里靠近崂山景区。',
  qd6:'青岛 6 号线应用了列车自主运行系统，列车之间可以交换行车信息。',
  qd8:'8 号线连接胶东机场与市区。快车跳过一些小站，能缩短旅途时间。',
  qd11:'蓝谷快线也叫 11 号线。列车经过青岛科大后驶向高架，沿途能看到崂山的山海风光。',
  qd13:'西海岸快线也叫 13 号线。相比市区线路，郊区车站的间距一般更大。',
}
