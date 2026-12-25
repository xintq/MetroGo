export const weatherNames={
  random:'随机',clear:'晴朗',clouds:'多云',overcast:'阴天',rain:'下雨',mist:'有雾',snow:'下雪',
} as const
export const seasonNames={spring:'春季',summer:'夏季',autumn:'秋季',winter:'冬季'} as const
export type Season=keyof typeof seasonNames
export type WeatherChoice=keyof typeof weatherNames
export type Weather=Exclude<WeatherChoice,'random'>
export type Forecast={from:Weather;to:Weather;blend:number;wind:number}

// 默认夏季与沿线郁郁葱葱的实拍植被一致。只有冬季可随机或手动选择雪天。
export const defaultSeason:Season='summer'
const initials:Record<Season,Weather[]>={
  spring:['clear','clouds','clouds','overcast','rain','clear','clouds','mist','clear','overcast','clouds'],
  summer:['clear','clouds','clouds','overcast','rain','clear','clouds','mist','rain','clear','clear','clouds'],
  autumn:['clear','clear','clouds','clear','mist','clouds','overcast','rain','clear','clear','clouds'],
  winter:['clear','clouds','overcast','clear','snow','clouds','mist','snow','clear','overcast','clouds'],
}
const transitions:Record<Weather,Weather[]>={
  clear:['clouds','clouds','mist','overcast'],
  clouds:['clear','overcast','rain','clear','snow'],
  overcast:['rain','snow','clouds','mist','rain'],
  rain:['overcast','mist','clouds'],
  mist:['clear','clouds','overcast','rain'],
  snow:['clouds','overcast','mist'],
}

export function seasonalWeather(setting:WeatherChoice,season:Season):WeatherChoice {
  if(!Object.hasOwn(weatherNames,setting))return 'random'
  if(setting==='snow' && season!=='winter')return 'random'
  return setting
}

function random(seed:number,n:number) {
  let a=(seed^Math.imul(n+73,0x9e3779b1))>>>0
  a=Math.imul(a^(a>>>16),0x7feb352d)
  a=Math.imul(a^(a>>>15),0x846ca68b)
  return ((a^(a>>>16))>>>0)/4294967296
}

export function newSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0]
}

/** 同一游戏中的车队共用天气。按服务端的行车时钟演进，存档后可从同一变化节点恢复。 */
export class WeatherSchedule {
  private now:Weather='clear'
  private next:Weather='clear'
  private season:Season=defaultSeason
  private round=0
  private start=0
  private length=0
  private change=0
  private wind=0

  constructor(private seed:number) {
    this.reset(0,defaultSeason)
  }

  private reset(seconds:number,season:Season) {
    this.season=season
    this.round=0
    this.start=Math.floor(seconds/86400)*86400
    const list=initials[season]
    this.now=list[this.seed%list.length]
    this.plan()
  }

  private plan(){
    const choices=transitions[this.now].filter(w=>seasonalWeather(w,this.season)===w)
    if(this.season==='summer' && this.now==='overcast')choices.push('rain')
    if(this.season==='autumn' && this.now==='clouds')choices.push('clear')
    if(this.season==='winter' && this.now==='overcast')choices.push('snow','snow')
    this.next=choices[Math.floor(random(this.seed,this.round*4)*choices.length)]
    this.length=(this.round?58:37)+random(this.seed,this.round*4+1)*36
    this.change=14+random(this.seed,this.round*4+2)*10
    this.wind=.4+random(this.seed,this.round*4+3)*1.8
  }

  at(seconds:number,setting:WeatherChoice,season:Season=defaultSeason):Forecast {
    const requested=seasonalWeather(setting,season)
    if(requested!=='random')return {from:requested,to:requested,blend:0,wind:1}
    if(season!==this.season || seconds<this.start || Math.floor(seconds/86400)!==Math.floor(this.start/86400)) {
      this.reset(seconds,season)
    }
    while(seconds>=this.start+this.length) {
      this.start+=this.length
      this.round++
      this.now=this.next
      this.plan()
    }
    const progress=Math.max(0,1-(this.start+this.length-seconds)/this.change)
    const blend=progress*progress*(3-2*progress)
    return {from:this.now,to:this.next,blend,wind:this.wind}
  }
}
