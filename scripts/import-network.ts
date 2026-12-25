/**
 * 导入高德首批三城线网。传入本地目录时从 dl.json、sy.json、qd.json 读取。
 * 第三个参数可指定首批资料的输出目录。直接更新游戏时保留后续合入的线路。
 * 站间距单位为米，按公开车站表的方向排列。没有站间数据时按坐标估算。
 */
import { join } from 'node:path'

const sources = {
  dl: '2102_drw_dalian',
  sy: '2101_drw_shenyang',
  qd: '3702_drw_qingdao',
}
type CityId = keyof typeof sources
interface RawLine {
  ln: string
  cl: string
  c: string[]
  st: {n:string, sl:string, p:string, lg:string, multilang:{ n:{ en:string }}}[]
}

type RouteData = {
  distances?: number[]
  length?: number
  reversed?: boolean
  speed?: number
  cars?: number
  openAir?: number[]
  ground?: number[]
  right?: number[]
}

const range = (from: number, to: number) => Array.from({length: to-from+1}, (_,i) => i+from)

// 车站索引从 0 开始，方向均为上游数据的站序。reversed 只影响站间距的读取方向。
const routes: Record<string, RouteData> = {
  dl1: { distances:[1600,1400,1300,1100,1250,1100,1500,2700,700,1000,850,800,1250,850,790,1160,1370,1260,1460,1110,1910] },
  dl2: { distances:[1190,1260,1330,1400,1500,600,700,1000,1050,1350,1150,2050,750,1000,1250,800,2400,950,900,3120,1090,1800,1300,1440,1350,1190,1560,2490], reversed:true, right:[25,26,27] },
  dl3: { distances:[2500,4400,4280,3380,6560,3580,2800,2630,6080,2790,9700], cars:4, speed:100, openAir:range(0,11), ground:[3,8,9,10,11], right:range(0,11) },
  dl3b: { distances:[2230,2100,1700,2100,2560,2370], reversed:true, cars:4, speed:100, openAir:range(0,6), right:range(0,6) },
  dl5: { distances:[1120,1320,850,860,910,1170,1100,560,3580,1090,1600,720,1790,1140,1180,940,3550], reversed:true, right:[8] },
  dl12: { distances:[2050,4250,5500,7200,8670,8980,3730], speed:100, cars:4, openAir:range(1,7), right:[0,1,2,3,4,6,7] },
  dl13: { distances:[3460,1530,1760,3550,3940,2070,4500,8190,8260,2780,3140], cars:4, speed:120, openAir:range(0,11), ground:[7,8,9], right:range(1,11) },
  sy1: { distances:[1014,1380,1510,1599,1388,1471,1065,1900,954,1135,1395,1042,1539,978,1189,1116,1329,1339,800,1677,1327,1456,1235,1614,1289,1336,1234,2885,1913,1172,1786], reversed:true, right:[10,28,29,30,31] },
  sy2: { length:45580, right:[16,32] },
  sy3: { distances:[2177,2371,1583,2668,1931,2438,1530,785,2134,1672,1051,1240,1342,1937,1357,1060,1027,562,1047,760,611,690,935,757,1211,1255], openAir:range(0,8), right:range(0,8) },
  sy4: { length:34112 },
  sy9: { length:28996, right:[6] },
  sy10: { length:27210 },
  qd1: { distances:[983,875,813,1334,1667,903,942,1092,1986,2461,1622,6729,700,859,1208,728,1214,1311,1565,1225,1279,1538,1563,989,1521,1129,1444,1243,1415,1161,1465,1461,1383,3242,1962,1279,1068,1083,1613,1363], reversed:true, speed:100, right:[29] },
  qd2: { distances:[1895,952,626,1229,762,1096,878,1555,928,1038,802,1160,1156,1005,1225,1547,1043,1496,815,1483,2255,906,1071,937], reversed:true, right:[16,19] },
  qd3: { distances:[1410,1278,875,1021,1496,755,1551,917,778,801,1389,1251,851,1469,1153,1376,1316,1055,966,1227,1537], reversed:true },
  qd4: { distances:[665,805,1335,1350,1090,1131,842,1301,804,711,1340,746,1219,1541,1481,1204,1859,1534,1620,1622,1176,1615,1620,1600] },
  qd6: { length:30760, speed:100 },
  qd8: { distances:[5967,5553,8625,4230,2327,1449,4929,3099,1734,8679,0,0,0,0,0,0], speed:112, openAir:[2], right:[0,1,2,8] },
  qd11: { distances:[819,1152,1648,1842,786,2062,2746,3797,3558,6790,3173,5599,2865,1800,2214,3114,2707,2906,1998,2795], speed:120, cars:4, openAir:range(4,20), right:[0,...range(4,15),...range(17,20)] },
  qd13: { distances:[0,0,3949,2489,1888,1997,1605,2000,2980,1128,2440,2761,2478,2281,6250,5935,7670,3879,3513,3766,2779,4924], speed:115, cars:4, openAir:range(9,22), right:[0,10,11,12,22] },
}

function geographicMeters(a: number[], b: number[]) {
  const rad = Math.PI / 180
  const dx = (a[0]-b[0]) * Math.cos((a[1]+b[1])*rad/2)
  return Math.hypot(dx, a[1]-b[1]) * 111195
}

function convert(city: CityId, raw: RawLine) {
  const lineNumber = raw.ln === '蓝谷快线' ? '11'
    : raw.ln === '西海岸快线' ? '13'
    : raw.ln.includes('支线') ? '3b' : raw.ln.replace(/\D/g, '')
  const id = city + lineNumber
  const route = routes[id]
  if (!route || (route.distances && route.distances.length !== raw.st.length-1)) {
    throw new Error(`请核对 ${id} 的站表，地图提供 ${raw.st.length} 站`)
  }
  const geo = raw.st.map(s=>s.sl.split(',').map(Number))
  const straight = geo.slice(1).map((b,i) => geographicMeters(geo[i],b))
  const factor = route.length ? route.length / straight.reduce((sum,d)=>sum+d,0) : 1.08
  const spacing = route.reversed ? route.distances?.slice().reverse() : route.distances
  const coordinates = (pair: string) => pair.split(' ').map(Number)
  let mileage = 0
  const stations = raw.st.map((s, i) => {
    const interval = spacing?.[i-1]
    if (i) mileage += interval || Math.round(straight[i-1] * factor)
    const type = route.ground?.includes(i) ? 'ground' : route.openAir?.includes(i) ? 'elevated' : 'tunnel'
    return {
      name:s.n, en:s.multilang.n.en, geo:geo[i], point:coordinates(s.p), label:Number(s.lg),
      at:mileage, type, right: route.right?.includes(i) ?? false,
      ...(i>0 && !interval ? { estimated:true } : {}),
    }
  })
  return {
    id, city, number:lineNumber, name:raw.ln.replace(/^地铁/,''),
    color:'#'+raw.cl, speed:route.speed ?? 80, cars:route.cars ?? 6,
    trace:raw.c.map(coordinates), stations,
  }
}

const result = []
for(const [city, source] of Object.entries(sources)){
  const directory = process.argv[2]
  const raw = directory ? await Bun.file(join(directory, city+'.json')).json()
    : await (await fetch(`https://map.amap.com/service/subway?srhdata=${source}.json`)).json()
  const lines = raw.l.map((line: RawLine) => convert(city as CityId, line))
  result.push(...lines)
}
const clipFile=Bun.file('public/api/tracks.json')
if (await clipFile.exists()) {
  const geo=await clipFile.json()
  for (const line of result) {
    if (geo[line.id]?.at.length!==line.stations.length) throw new Error('线网已更新，需要重新标定实际路径')
    for (const [i,s] of line.stations.entries()) if (s.estimated) s.at=geo[line.id].at[i]
  }
}
if (result.length !== Object.keys(routes).length) throw new Error('线网变化，请核对新线路')
const target=process.argv[3]?join(process.argv[3],'api/network.json'):'public/api/network.json'
const current=Bun.file(target)
if(!process.argv[3] && await current.exists()){
  const live=await current.json()
  result.push(...live.filter((line:{id:string})=>!Object.hasOwn(routes,line.id)))
}
await Bun.write(target, JSON.stringify(result) + '\n')
console.log(`已导入 ${result.length} 条线路`)
