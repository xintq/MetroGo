const get=id=>document.getElementById(id)
const lineInput=get('line')
const station=get('station')
const bridges=get('bridges')
const under=get('under')
const picks={dl:'dl202',sy:'sy3',qd:'qd11',cq:'cq2'}
const url=new URL(location.href)

function element(tag,className,content){
  const node=document.createElement(tag)
  if(className)node.className=className
  if(content)node.textContent=content
  return node
}

function drive(line,from,to,bridge,kind='bridge'){
  const preview=bridge!==undefined
  const below=kind==='under'
  let title=preview?(to>from?'正向看桥 →':'← 反向看桥'):(to>from?'正向试驾 →':'← 反向试驾')
  if(below)title=to>from?'正向穿行 →':'← 反向穿行'
  if(kind==='over')title=to>from?'正向跨线 →':'← 反向跨线'
  const link=element('a',preview?'preview':'drive',title)
  const params=new URLSearchParams({practice:'section',line:line.id,from,to})
  if(preview)params.set(kind,bridge)
  link.href='/?'+params
  const segment=line.sections[Math.min(from,to)]
  const names=to>from?[segment.from,segment.to]:[segment.to,segment.from]
  const prefix=preview?((below?'桥下穿行 ':kind==='over'?'跨过铁路 ':'看桥 ')+bridge+' 米 · '):''
  link.setAttribute('aria-label',prefix+names.join(' 往 '))
  return link
}

function trackBar(start,end,{portions,tunnels}){
  const bar=element('div','track')
  bar.setAttribute('aria-hidden','true')
  for(const [kind,segments] of [['deck',portions],['tunnel',tunnels]]){
    for(const [a,b] of segments){
      const segment=element('i',kind)
      segment.style.left=(a-start)/(end-start)*100+'%'
      segment.style.width=(b-a)/(end-start)*100+'%'
      bar.append(segment)
    }
  }
  return bar
}

function sectionRow(line,index){
  const section=line.sections[index]
  const {from,to,portions,start,end,tunnel,elevated,returnTrip,sights=[],under:crossings=[]}=section
  const row=element('li')
  row.id='section-'+index
  const description=element('div','description')
  const names=element('div','pair')
  names.append(element('b','',from),element('span','','→'),element('b','',to))
  description.append(names)
  const stat=element('div','distance')
  const length=end-start
  stat.append(element('span','',length.toLocaleString('zh-CN')+' 米'))
  if(returnTrip){
    for(const [label,trip] of [['正向 →',section],['← 返程',returnTrip]]){
      const strip=element('div','direction')
      strip.append(element('span','',label),trackBar(start,end,trip),
        element('b','',trip.portions.length+' 段高架 · '+trip.elevated.toLocaleString('zh-CN')+' 米'))
      description.append(strip)
    }
    stat.append(element('span','',returnTrip.changes+' 米的路段两侧结构不同'))
  }else{
    description.append(trackBar(start,end,section))
    if(elevated)stat.append(element('strong','',portions.length+' 段高架 · '+elevated.toLocaleString('zh-CN')+' 米'))
    else stat.append(element('span','',tunnel===length?'全程隧道':tunnel?'地面与隧道':'全程地面'))
  }
  description.append(stat)
  if(elevated || returnTrip?.elevated){
    const detail=element('details','chainage')
    const query=station.value.trim()
    const named=sights.map(stop=>stop.name)
    detail.open=!!query && named.some(name=>name.includes(query))
    detail.append(element('summary','',named.length?named.join('、')+' · 看桥':'查看高架位置和试驾'))
    for(const {at,kind,name} of sights){
      const stop=element('div','bridge-stop')
      const label=element('p')
      label.append(element('strong','',kind+' · '+name),document.createTextNode(' · '+at.toLocaleString('zh-CN')+' 米'))
      const views=element('div','lookout-views')
      const key=kind==='跨铁路'?'over':'bridge'
      views.append(drive(line,index+1,index,at,key),drive(line,index,index+1,at,key))
      stop.append(label,views)
      detail.append(stop)
    }
    // 同一桥位合并显示。桥头错开或一侧分成两段时，每个入口都使用对应行车方向的里程。
    const records=portions.map(([a,b])=>({a,b,forward:true,back:!returnTrip}))
    for(const [a,b] of returnTrip?.portions??[]){
      const record=records.find(item=>item.a===a && item.b===b)
      if(record)record.back=true
      else records.push({a,b,back:true,forward:false})
    }
    for(const {a,b,forward,back} of records){
      const crossing=line.supplemental?.find(item=>item.from===a && item.to===b)
      const stop=element('div','bridge-stop')
      const position=element('p','','距线路起点 '+a+' 至 '+b+' 米 · 长 '+(b-a)+' 米')
      if(!forward || !back)position.prepend(element('strong','',forward?'正向 · ':'返程 · '))
      if(crossing)position.prepend(element('strong','',crossing.road+'短桥 · '))
      stop.append(position)
      const views=element('div','bridge-views')
      if(back)views.append(drive(line,index+1,index,b-1))
      if(forward)views.append(drive(line,index,index+1,a))
      stop.append(views)
      detail.append(stop)
    }
    description.append(detail)
  }
  if(crossings.length){
    const detail=element('details','chainage beneath')
    detail.open=under.checked || !!station.value.trim() && crossings.some(item=>item.name.includes(station.value.trim()))
    detail.append(element('summary','','桥下穿行 · '+crossings.length+' 处'))
    for(const crossing of crossings){
      const stop=element('div','bridge-stop')
      const position=element('p')
      const label=crossing.name.endsWith('桥') || crossing.name==='公路立交'?crossing.name:crossing.kind+' · '+crossing.name
      const first=crossing.from.toLocaleString('zh-CN')
      const last=crossing.to.toLocaleString('zh-CN')
      const meters=first===last?first:first+' 至 '+last
      position.append(element('strong','',label),document.createTextNode(' · 距线路起点 '+meters+' 米'))
      const views=element('div','crossing-views')
      views.append(drive(line,index+1,index,crossing.to,'under'),drive(line,index,index+1,crossing.from,'under'))
      stop.append(position,views)
      detail.append(stop)
    }
    description.append(detail)
  }
  const actions=element('div','actions')
  actions.append(drive(line,index+1,index),drive(line,index,index+1))
  row.append(description,actions)
  return row
}

async function start(){
  const response=await fetch('/api/bridge-guide.json')
  if(!response.ok)throw Error('地图资料暂时无法读取')
  const {lines,total,source}=await response.json()
  const byId=new Map(lines.map(line=>[line.id,line]))
  const initial=byId.get(url.searchParams.get('line'))??byId.get(picks.dl)
  const buttons=new Map()
  station.value=url.searchParams.get('station')??''
  bridges.checked=url.searchParams.get('only')==='1'
  under.checked=url.searchParams.get('under')==='1' && !bridges.checked
  function render(){
    const line=byId.get(lineInput.value)
    const query=station.value.trim()
    const rows=document.createDocumentFragment()
    let count=0
    for(const [index,entry] of line.sections.entries()){
      if(bridges.checked && !entry.elevated && !entry.returnTrip?.elevated)continue
      const crossings=entry.under??[]
      if(under.checked && !crossings.length)continue
      if(query && !entry.from.includes(query) && !entry.to.includes(query) &&
         !entry.sights?.some(item=>item.name.includes(query)) &&
         !crossings.some(item=>item.name.includes(query)) &&
         !line.supplemental?.some(item=>item.from>=entry.start && item.from<entry.end && item.road.includes(query)))continue
      rows.append(sectionRow(line,index))
      count++
    }
    document.querySelector('.chooser').style.setProperty('--line',line.color)
    get('rows').replaceChildren(rows)
    get('summary').textContent=count===line.sections.length?'全部 '+count+' 个区间':'找到 '+count+' 个区间'
    document.querySelector('.empty').hidden=count>0
    url.searchParams.set('line',line.id)
    if(query)url.searchParams.set('station',query)
    else url.searchParams.delete('station')
    if(bridges.checked)url.searchParams.set('only','1')
    else url.searchParams.delete('only')
    if(under.checked)url.searchParams.set('under','1')
    else url.searchParams.delete('under')
    history.replaceState(null,'',url)
  }

  function select(line){
    for(const [city,tab] of buttons)tab.setAttribute('aria-pressed',String(city===line.code))
    lineInput.replaceChildren()
    for(const item of lines.filter(l=>l.code===line.code)){
      const opt=element('option','',item.title)
      opt.value=item.id
      lineInput.append(opt)
    }
    lineInput.value=line.id
    render()
  }

  for(const [city,id] of Object.entries(picks)){
    const line=byId.get(id)
    const tab=element('button')
    const mark=element('img')
    mark.src='/world/operators/'+city+'.png'
    mark.alt=''
    mark.width=34
    mark.height=30
    tab.append(mark,document.createTextNode(line.city))
    tab.onclick=()=>{station.value='';select(line)}
    get('cities').append(tab)
    buttons.set(city,tab)
  }
  lineInput.onchange=()=>{station.value='';render()}
  station.oninput=render
  bridges.onchange=()=>{if(bridges.checked)under.checked=false;render()}
  under.onchange=()=>{if(under.checked)bridges.checked=false;render()}
  get('reset').onclick=()=>{station.value='';bridges.checked=false;under.checked=false;render()}
  get('method').textContent='共核对 '+total.lines+' 条线路及支段、'+total.sections+' 个站间区间，其中 '+total.sectionsWithBridge+' 个经过高架。跨站相连的高架合并计算，正向 '+total.gameSpans+' 段，返程 '+total.returnSpans+' 段。'+total.differentSections+' 个区间的上下行桥头或洞口错开，图中两行按同一组车站位置对齐。地图明确标桥的区段均有对应桥面，个别桥头的模拟桥面短了 1 到 4 米。'
  get('source').textContent=source
  select(initial)
  // 直接链接只定位到首次选中的区间。改线、搜索或切换筛选时不再沿用原来的序号。
  url.hash=''
  document.querySelector('.chooser').hidden=false
  get('loading').hidden=true
  if(/^#section-\d+$/.test(location.hash)){
    const chosen=get(location.hash.slice(1))
    if(chosen){
      for(const detail of chosen.querySelectorAll('details'))detail.open=true
      chosen.scrollIntoView({block:'start'})
    }
  }
}
start().catch(error=>{
  get('loading').textContent='无法读取本地线路。请刷新页面重试。'
  console.error(error)
})
