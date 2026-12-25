import { version as appVersion } from '../../package.json'
import { cities, shortName, lineTitle, lines, trivia, formatDistance } from '../game/network'
import { operatorName, operatorMark } from '../game/operators'
import { practiceLink,practiceMode } from '../game/practice'
import type { Train } from '../game/train'
import { MAX_TRAINS, type Fleet, type Options } from '../game/fleet'
import { weatherNames, seasonNames, seasonalWeather, type Season, type WeatherChoice } from '../game/weather'
import { catalog } from '../audio/catalog'
import { placeInfo } from '../world/street-data'
import { el } from './console'
import { icon, type Icon } from './icons'
import { routeTag, RoutePlanner, type PreviewArea } from './routes'

type Page = 'routes'|'fleet'|'pause'|'settings'|'help'|'credits'
const titles:Record<Page,[Icon,string]>={
  routes:['Map','线路图'],fleet:['Fleet','列车调度'],pause:['Pause','已暂停'],
  settings:['Settings','驾驶设置'],help:['BookOpen','驾驶指南'],credits:['Info','资料与鸣谢'],
}

function header(page:Page) {
  const [glyph,title]=titles[page]
  const brand=page==='pause'||page==='credits'
    ? '<span class="game-logo" role="img" aria-label="地铁出发！ MetroGo!"></span>'
    : ''
  return `<header class="dialog-header"><h2 id="modal-title">${icon(glyph,23)} ${title}</h2>${brand}
    <button class="close" data-close title="关闭（Esc）" aria-label="关闭">${icon('X',22)}</button></header>`
}
function flag(name:string,tip:string,key:string,on:boolean) {
  return `<button type="button" class="option" data-switch="${key}" role="switch" aria-checked="${on}">
    <span><strong>${name}</strong><small>${tip}</small></span><i></i></button>`
}

function choices(name:string, key:string, value:string, list:[string,string,Icon?][]) {
  return `<div class="setting-row"><strong>${name}</strong><div class="segments">${list.map(([id,label,sym])=>
    `<button data-option="${key}" data-value="${id}" aria-pressed="${id===value}">${sym?icon(sym,16):''}${label}</button>`
  ).join('')}</div></div>`
}

function weatherOptions(o:Options) {
  const values=(Object.keys(weatherNames) as WeatherChoice[]).filter(key=>seasonalWeather(key,o.season)===key)
  return choices('天气','weather',o.weather,values.map(key=>[key,weatherNames[key]]))
}

function settings(o:Options,lineId:string) {
  const recorderLink = import.meta.env.HAS_RECORDER
    ? `<a class="record-link" href="/recorder.html?line=${lineId}" target="_blank" rel="noopener">${icon('Volume2',17)} 车门录音室 <small>试听和更换本机实录 ↗</small></a>`
    : ''
  return `<div class="dialog-body settings-body">
    ${flag('辅助停车','接近站台时自动刹车，开关门和发车由你控制。','assist',o.assist)}
    ${flag('自动报站','发车和到站时播报。关闭后仍可使用报站键。','announcements',o.announcements)}
    ${flag('大连经典多语报站','1、3 号线播放历史长版实录。1 号线部分车站有五种语言。','classic',o.classic)}
    ${flag('列车声音','播放广播、车门提示音和列车运行声。','sound',o.sound)}
    <div class="setting-row volume"><label for="volume">音量</label>
      <input id="volume" type="range" min="0" max="100" step="1" value="${Math.round(o.volume*100)}">
      <output for="volume" id="volume-value">${Math.round(o.volume*100)}%</output>
    </div>
    ${recorderLink}
    ${choices('时间','day',o.day,[['sun','白天','Sun'],['dusk','傍晚','Sunset'],['night','夜晚','Moon']])}
    ${choices('季节','season',o.season,Object.entries(seasonNames) as [string,string][])}
    <div id="weather-options">${weatherOptions(o)}</div>
    <p class="weather-hint">${practiceMode?'练习进度不会保存。':'所选季节会随进度保存。'}随机天气只在本季变化，实拍保留拍摄时的天气。</p>
    ${choices('画质','quality',o.quality,[['auto','自动'],['high','精细'],['low','流畅']])}
    ${flag('车身晃动','行驶时轻微摇晃，车厢内会随开门动作转头。','motion',o.motion)}
    <div class="setting-links">
      <button data-nav="help">${icon('CircleQuestionMark',18)}驾驶指南</button>
      <button data-nav="credits">${icon('Info',18)}资料与鸣谢</button>
    </div>
  </div>`
}

const keys = [
  ['W / ↑','加速'],['S / ↓','制动'],['X','惰行'],['空格','紧急制动'],
  ['D','开关门'],['B','报站'],['H','鸣笛'],['A','自动驾驶'],
  ['1 / 2 / 3','驾驶室、前方、车外'],['4 / 5 / 6','车厢、站台、站外'],['C','轮换视角'],['7','区间实拍（有素材时）'],['T','时间倍速'],['M','线路图'],['G','列车调度'],
  ['R','切换双雨刮模式'],['L','折叠或展开全程路线'],['V','声音开关'],['F','全屏'],['P / Esc','暂停或继续'],['?','驾驶指南'],
]

function help(train:Train) {
  const {trip,position}=train.state
  const openStops=train.stops.filter(stop=>stop.type!=='tunnel')
  const closest=openStops.sort((a,b)=>Math.abs(a.distance-position)-Math.abs(b.distance-position))[0]
  let terrain='/world/station-relief.html'
  if(closest){
    const direction=Math.sign(trip.to-trip.from)
    const distance=position-closest.distance
    const query=new URLSearchParams({
      line:train.line.id,station:String(closest.index),dir:direction>0?'forward':'back',
      offset:String(Math.abs(distance)<=450?Math.round(distance*direction):0),
    })
    terrain+='?'+query.toString()
  }
  return `<div class="dialog-body guide-body">
    <h3>第一趟车怎么开？</h3>
    <ol class="lessons">
      <li><b>发车</b><span>把右边手柄向自己拉到 P1，列车就会起步。再拉向 P4 可以加快提速。把手柄推回中间的 N 档，列车就会靠惯性前进。也可以点旁边的「加速」或「惰行」。</span></li>
      <li><b>停车</b><span>默认开启辅助停车，快到站时会自动刹车。练习手动驾驶时，在设置中关闭辅助停车。看到「现在减速」点惰行，看到「现在刹车」向前推手柄，或点提示里的制动档，随后按提示调整。</span></li>
      <li><b>上下车</b><span>在停车标前后 1.5 米内停稳，点「开门」。等乘客上下车后点「关门」，关好后才能再次发车。停偏了可先点「自动对位」。</span></li>
      <li><b>换个视角</b><span>点速度表上方的扇形按键切换视角，拖动环视，双指捏合或用滚轮缩放，双击回正。点「站外」再点「沿线」浏览沿途全景和侧窗照片。有行车视频的方向还能切换到「实拍」。</span></li>
    </ol>
    <section class="practice-links" aria-label="驾驶练习">
      <strong>雨刮练习</strong>
      <a href="/?practice=rain">${icon('CloudRain',17)}夏雨</a>
      <a href="/?practice=snow">${icon('Snowflake',17)}冬雪</a>
      <p>大连 12 号线从塔河湾附近开始自动驾驶。按 R 或点黄色提示开启雨刮。</p>
      <div class="practice-line">
        <strong><span>2</span>重庆单轨 · 李子坝穿楼</strong>
        <a href="/?practice=liziba-return">${icon('ChevronLeft',15)}往较场口</a>
        <a href="/?practice=liziba">往鱼洞${icon('ChevronRight',15)}</a>
      </div>
      <p>往较场口从佛图关出发，往鱼洞从牛角沱出发。按 3 看穿楼，按 1 回驾驶室。</p>
      <div class="practice-line street-views">
        <strong>车外观察</strong>
        <a href="/?practice=tram201">大连 201 路</a>
        <a href="/?practice=tram202">大连 202 路</a>
        <a href="/?practice=sy9">沈阳 9 号线</a>
      </div>
      <div class="practice-line curve-views">
        <strong>大连电车 · 弯道驾驶</strong>
        <a href="/?practice=shengli">201 路胜利桥</a>
        <a href="/?practice=xinghai">202 路星海广场</a>
      </div>
      <div class="practice-line">
        <strong>202 路 · 黑石礁与学苑广场</strong>
        <a href="/?practice=heishijiao-return">往黑石礁</a>
        <a href="/?practice=heishijiao">往学苑广场</a>
      </div>
      <div class="practice-line">
        <strong>202 路 · 学苑广场与海事大学</strong>
        <a href="/?practice=xueyuan-return">往学苑广场</a>
        <a href="/?practice=xueyuan">往海事大学</a>
      </div>
      <p>从桥前开始自动驾驶。按 3 看桥下车流，按 7 对照行车实拍。</p>
      <div class="practice-line">
        <strong>大连 13 号线 · 跨公路短桥</strong>
        <a href="/?practice=section&amp;line=dl13&amp;from=7&amp;to=8&amp;bridge=22310">钓五线</a>
        <a href="/?practice=section&amp;line=dl13&amp;from=7&amp;to=8&amp;bridge=25159">连鑫路</a>
      </div>
      <p>按 3 从路边看列车过桥，按 6 再点「沿线」查看钓五线桥下实拍。</p>
      <div class="practice-line">
        <strong>四城全线 · 站间试驾</strong>
        <a href="/world/bridges.html">查找高架${icon('ChevronRight',15)}</a>
        <a href="${terrain}" target="_blank" rel="noopener">站旁地形${icon('ChevronRight',15)}</a>
      </div>
      <div class="practice-line bay-views">
        <strong>青岛 11 号线 · 北九水</strong>
        <a href="/?practice=beijiushui">高架进站</a>
        <a href="/?practice=beijiushui-map">站外鸟瞰</a>
      </div>
      <div class="practice-line city-views">
        <strong>站外路网</strong>
        <a href="/?practice=zaoshanlu">青岛枣山路</a>
        <a href="/?practice=tianlilu">重庆天梨路</a>
        <a href="/?practice=shapingba">重庆沙坪坝</a>
      </div>
      <p>在鸟瞰图上拖动、缩放，点「实拍街景」与现场照片对照。按 1 回驾驶室。</p>
      <p>练习不覆盖存档。暂停后可返回原行程。</p>
    </section>
    <div class="fact"><strong>${icon('Lightbulb',18)} ${operatorName(train.line)} · ${lineTitle(train.line)}</strong>
      <p>${trivia[train.line.id]}</p></div>
    <h3>看懂驾驶台</h3>
    <p>中间小屏会显示下一站、停车距离、减速提示和车门状态。点天气图标可以选定季节和天气，点时钟旁的倍速键快进。右上角的小图跟随本次行程，绿色标记是列车，箭头指示前进方向。点收起按钮可让出视野。</p>
    <p>在驾驶室，雨雪天前挡会有水膜或积雪，雨刮默认自动开启。视线模糊时，可以点行车屏上的雨刮提示。点「雨刮」或按 R 可以在自动、常开和关闭之间切换。遇到危险时按红色紧急制动按钮或空格键。</p>
    <h3>驾驶与调度</h3>
    <p>手柄的 P 档提供动力，N 档让列车靠惯性滑行，B 档用来刹车。数字越大，力度越大。想先看看示范，可以打开「自动驾驶」，它会负责全程驾驶、开关门和终点折返。</p>
    <p>在线路图中选择城市、线路和起终点，还可以让列车越过部分车站。勾选「保留当前列车，新增一列」就能同时运营多趟车。在调度面板里可让其他列车自动运行，再选一列亲自驾驶。</p>
    <p>每站停准并完成上下车，最高得 100 分。手动对位后得 60 分。${practiceMode?'练习进度不会保存。按暂停可以回到原行程。':'行程自动保存在这台设备的当前浏览器里。'}</p>
    <h3>键盘操作</h3>
    <div class="shortcut-grid">${keys.map(([key,label])=>`<div><kbd>${key}</kbd> ${label}</div>`).join('')}</div>
    <div class="setting-links">
      <button data-nav="settings">${icon('Settings',18)}驾驶设置</button>
      <button data-nav="credits">${icon('Info',18)}资料与鸣谢</button>
    </div>
  </div>`
}

function credits() {
  const recorderHelp = import.meta.env.HAS_RECORDER
    ? '设置里的「车门录音室」可以试听、查看所用原片的分集和时间，以及换用自己的录音。'
    : ''
  return `<div class="dialog-body sources">
    <p>游戏版本 v${appVersion}</p>
    <h3>线网与场景</h3>
    <p>轨道线网图、站序、站名与车站坐标由高德地图地铁线网数据转换。大连两条有轨电车按实录站序和 OpenStreetMap 轨道测算，线网位置为示意。查到的区间里程来自公开车站表，缺失部分按站点坐标估算。沿线轨道取自 OpenStreetMap，地形使用 Copernicus DEM，建筑轮廓和楼高参考 GlobalBuildingAtlas。车身结合列车实拍照片，站台、班次和轨面坡度为模拟值。</p>
    <p>天空来自 Poly Haven 的 Kloofendal 48d Partly Cloudy (Pure Sky)，由 Greg Zaal 拍摄，Jarod Guest 编辑。使用 Three.js、Lucide 和 Barlow。</p>
    <h3>实拍和站外街景</h3>
    <p>遇到有行车视频的方向，速度表上方会出现「实拍」。画面按所在区间和速度同步，停稳时画面也会停下。实拍日期和拍摄速度各不相同。</p>
    <p>点击速度表上方「站外」，可查看 ${placeInfo.available} 站的百度街景、${placeInfo.exterior} 站的站外照片和 ${placeInfo.interior} 站的站内照片。所有 ${placeInfo.count} 站均可切换至三维鸟瞰。用两指或滚轮缩放，双击回正。箭头可逐站浏览，点击「跟车」回到列车所在站。不同年份的街景与卫星图可能与现状有差异。</p>
    <p>在「站外」选择「沿线」，可查看 ${placeInfo.localStreet} 处沿途全景和 5 张沈阳 3 号线高架段的车窗实拍。植被分区来自 ESA WorldCover，松树形态参考 Poly Haven Pine Tree 01。树种比例、坡地错层及外墙细节为模拟效果。</p>
    <h3>车厢广播和列车声音</h3>
    <p>实录节选自下列哔哩哔哩视频。站名、车门、鸣笛及列车运行声均为真实录音。历史版本可能与今天不同。仅供本机非商业体验。</p>
    <div class="credit-list">${lines.map(line=>{
      const credit=catalog[line.id]
      if (!credit) return ''
      return `<div><span>${cities[line.city]} ${line.name}</span><b>${credit.author}</b><small>${credit.video}</small></div>`
    }).join('')}</div>
    <p>车门声按线路切换，实录来自とある科学の01037、车迷弟06C03-06048、Metro-牢张114 等拍摄的车门合集和区间视频。${recorderHelp}始发介绍、牵引和制动采用对应方向或车型的实录节选，部分线路共用同系列列车的声音。</p>
    <p>大连 1 号线经典版取自辽东陆贰公的 2023 年 1 月录音，与抖音《地铁报站广播音频合集》首集为同一版本。补充录音来自天使之梦o、shuiwan1979、GDFZの小车迷等。</p>
    <p>乘客使用 Microsoft Rocketbox 的模型和动作。轨道采用 © OpenStreetMap 贡献者数据。建筑采用 GlobalBuildingAtlas，地形采用 Copernicus DEM。</p>
    <p>地表影像使用 EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)，按 CC BY 4.0 许可使用。</p>
  </div>`
}

function summary(train:Train) {
  const s=train.state
  return `<div class="record">
    <span><b>${s.stopsServed}</b>服务站次</span><span><b>${s.totalRiders}</b>送达乘客</span>
    <span><b>${s.score}</b>驾驶得分</span></div>`
}

function pause(fleet:Fleet) {
  const t=fleet.active
  return `<div class="dialog-body pause-body">
    <div class="route-heading">${routeTag(t.line)}<img width="23" height="23" alt="" src="${operatorMark(t.line.city)}"><strong>${operatorName(t.line)}</strong><span>${t.state.id}</span></div>
    <h3>${t.originLabel} ${icon('ArrowRight',23)} ${shortName(t.end.name)}</h3>
    ${summary(t)}
    ${practiceMode?`<section class="practice-links">
      <strong>临时练习</strong>
      <a href="${practiceLink}">再练一次</a>
      ${practiceMode==='section'?`<a href="/world/bridges.html?line=${t.line.id}">换个区间</a>`:''}
      <a href="/">返回原行程</a>
      <p>练习进度不会保存，原来的车队和存档不受影响。</p>
    </section>`:''}
    <div class="fact"><strong>${icon('Lightbulb',18)}线路小知识</strong><p>${trivia[t.line.id]}</p></div>
    <button class="primary" data-close>${icon('Play',19)}继续驾驶</button>
    <div class="pause-links"><button data-nav="settings">${icon('Settings',17)}设置</button><button data-nav="help">${icon('BookOpen',17)}驾驶指南</button><button data-restart>${icon('RotateCcw',17)}重新出发</button></div>
  </div>`
}

function operation(train:Train){
  const s=train.state
  if (s.held) return '暂停运营'
  if (s.phase==='driving') return `${Math.round(train.speedKmh)} km/h · 距${shortName(train.next.name)} ${formatDistance(train.remaining)}`
  return `${shortName(train.current.name)} · ${train.controlStatus}`
}

function fleetRow(t:Train,fleet:Fleet,removeId:string) {
  const {state:s,line}=t
  const active=fleet.active===t
  return `<article class="fleet-row ${active?'active':''}" data-train="${s.id}" style="--track:${line.color}">
    <div class="fleet-info">
      <div class="route-heading">${routeTag(line)} <img width="23" height="23" alt="" src="${operatorMark(line.city)}"><strong>${operatorName(line)}</strong><span>${s.id}</span>
        ${active?'<b class="driving-badge">当前驾驶</b>':''}</div>
      <div class="fleet-path">
        <b>${t.originLabel}</b><span><i style="width:${s.position/t.end.distance*100}%"></i></span>
        <b>${shortName(t.end.name)}</b>
      </div>
      <div class="live"><span>${operation(t)}</span><b>${s.passengers} 人</b></div>
    </div>
    <div class="fleet-actions">
      ${removeId===s.id?`<span>撤下这列车？</span><button class="danger" data-fleet="remove-yes">确认撤下</button><button data-fleet="cancel">取消</button>`:
        `<button data-fleet="auto" aria-pressed="${s.auto}" ${s.held?'disabled':''}>${icon('Auto',16)}自动${s.auto?'开':'关'}</button>
        <button data-fleet="hold" class="hold">${icon(s.held?'Play':'Pause',15)}${s.held?'恢复':'暂停'}</button>
        ${active ? `<button class="go-drive" data-fleet="drive">返回驾驶</button><span class="reserve-remove"></span>` :
          `<button class="go-drive" data-fleet="drive">接管驾驶</button>
           <button class="withdraw" data-fleet="remove" title="撤下列车" aria-label="撤下${s.id}">${icon('Trash2',16)}</button>`}`}
    </div>
  </article>`
}

export class Panels {
  private panel=el<HTMLDialogElement>('panel')
  private planner?:RoutePlanner
  private removeId=''
  private lastUpdate=0
  private restartConfirm=false
  page?: Page

  constructor(private fleet:Fleet,private notice:(text:string)=>void,private onChange:()=>void,private preview:PreviewArea) {
    this.panel.addEventListener('cancel',e=>{ e.preventDefault();this.close() })
    this.panel.addEventListener('click',e=>{
      const btn=(e.target as HTMLElement).closest('button')
      if(e.target===this.panel && (e.clientX<this.panel.getBoundingClientRect().left ||
          e.clientX>this.panel.getBoundingClientRect().right || e.clientY<this.panel.getBoundingClientRect().top ||
          e.clientY>this.panel.getBoundingClientRect().bottom)) this.close()
      if(!btn) return
      if(btn.hasAttribute('data-close')) this.close()
      if(btn.dataset.nav) this.show(btn.dataset.nav as Page)
      if(btn.hasAttribute('data-restart')){
        if(this.restartConfirm) {
          this.fleet.command({type:'assign',trip:structuredClone(this.fleet.active.state.trip),create:false})
          this.close()
          this.notice('本次行程已重新开始')
        } else {
          this.restartConfirm=true
          btn.textContent='确认从起点重开'
        }
      }
      if(btn.dataset.fleet) this.fleetAction(btn)
      if(btn.dataset.switch) {
        const name=btn.dataset.switch as 'assist'|'sound'|'motion'|'announcements'|'classic'
        const options=this.fleet.options
        options[name]=!options[name]
        if (name==='sound' && options.sound && !options.volume) {
          options.volume=.5
          el<HTMLInputElement>('volume').value='50'
          el('volume-value').textContent='50%'
        }
        btn.setAttribute('aria-checked',String(options[name]))
        this.onChange()
      }
      if(btn.dataset.option && btn.dataset.value) {
        const field=btn.dataset.option
        const options=this.fleet.options
        if (field==='quality') options.quality=btn.dataset.value as Options['quality']
        if (field==='day') options.day=btn.dataset.value as Options['day']
        if(field==='season') {
          this.fleet.setWeather(btn.dataset.value as Season,options.weather)
          el('weather-options').innerHTML=weatherOptions(options)
        }
        if(field==='weather')this.fleet.setWeather(options.season,btn.dataset.value as WeatherChoice)
        btn.parentElement?.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===btn)))
        this.onChange()
      }
    })
    this.panel.addEventListener('input',e=>{
      const node=e.target as HTMLInputElement
      if(node.id==='volume') {
        this.fleet.options.volume=Number(node.value)/100
        this.fleet.options.sound=Number(node.value)>0
        el('volume-value').textContent=node.value+'%'
        this.panel.querySelector('[data-switch="sound"]')?.setAttribute('aria-checked',String(this.fleet.options.sound))
        this.onChange()
      }
    })
  }
  get paused() { return !!this.page && this.page!=='fleet' }

  show(page:Page,create=false) {
    this.planner?.dispose()
    this.planner=undefined
    this.page=page
    this.restartConfirm=false
    this.removeId=''
    this.panel.className='dialog-'+page
    this.panel.innerHTML=''
    if(!this.panel.open) this.panel.showModal()
    switch(page) {
      case 'routes':
        this.planner=new RoutePlanner(this.fleet,create,message=>{
          this.close()
          this.notice(message)
        },(line,index)=>{
          this.close()
          this.preview(line,index)
        })
        break
      case 'fleet': this.renderFleet();break
      case 'pause': this.panel.innerHTML=header(page)+pause(this.fleet);break
      case 'settings': this.panel.innerHTML=header(page)+settings(this.fleet.options,this.fleet.active.line.id);break
      case 'help': this.panel.innerHTML=header(page)+help(this.fleet.active);break
      case 'credits': this.panel.innerHTML=header(page)+credits();break
    }
    this.panel.scrollTop=0
    this.onChange()
  }

  private renderFleet() {
    const f=this.fleet
    const scroll=this.panel.querySelector('.fleet-list')?.scrollTop ?? 0
    this.panel.innerHTML=header('fleet')+`<div class="fleet-head">
      <span>${icon('TramFront',19)} <strong>${f.trains.length} 列车</strong></span>
      <span>${icon('MapPin',17)} 驾驶足迹 · ${f.visited.size} 站</span>
      <button class="primary" data-fleet="new" ${f.trains.length>=MAX_TRAINS?'disabled':''}>${icon('Plus',18)}${f.trains.length>=MAX_TRAINS?'车队已满':'新增列车'}</button>
    </div><div class="fleet-list">
      ${f.trains.map(t=>fleetRow(t,f,this.removeId)).join('')}
    </div><div class="fleet-footer">${icon('Clock3',17)}<time id="fleet-time">${f.time}</time> 调度时列车继续运行</div>`
    this.panel.querySelector('.fleet-list')!.scrollTop=scroll
  }

  private fleetAction(btn:HTMLButtonElement) {
    const command=btn.dataset.fleet
    if(command==='new') {this.show('routes',true);return}
    const id=btn.closest<HTMLElement>('[data-train]')!.dataset.train!
    const f=this.fleet
    const train=f.trains.find(t=>t.state.id===id)
    if(!train) return
    this.removeId=''
    switch(command) {
      case 'auto':f.command({type:'auto',id,value:!train.state.auto});break
      case 'hold':f.command({type:'hold',id,value:!train.state.held});break
      case 'remove':this.removeId=id;break
      case 'remove-yes':f.command({type:'remove',id});break
      case 'drive':
        const takeover=train!==f.active
        f.command({type:'drive',id})
        if(takeover) this.notice(`已接管 ${id}`)
        this.close()
        return
    }
    this.renderFleet()
    this.onChange()
  }

  update(now:number) {
    if(this.page!=='fleet' || now-this.lastUpdate<200) return
    this.lastUpdate=now
    const f=this.fleet
    el('fleet-time').textContent=f.time
    for(const t of f.trains){
      const row=this.panel.querySelector<HTMLElement>(`[data-train="${t.state.id}"]`)
      if(!row) continue
      const bar=row.querySelector<HTMLElement>('.fleet-path i')!
      bar.style.width=`${Math.min(100,t.state.position/t.end.distance*100)}%`
      const ends=row.querySelectorAll('.fleet-path b')
      ends[0].textContent=t.originLabel
      ends[1].textContent=shortName(t.end.name)
      row.querySelector('.live span')!.textContent=operation(t)
      row.querySelector('.live b')!.textContent=`${t.state.passengers} 人`
    }
  }

  close() {
    this.planner?.dispose()
    this.planner=undefined
    this.page=undefined
    this.panel.close()
    this.panel.innerHTML=''
    this.onChange()
  }
}
