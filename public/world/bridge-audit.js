const get=id=>document.getElementById(id)
const search=get('search')
const near=get('near')
const options=[...document.querySelectorAll('[data-filter]')]
const address=new URL(location.href)
const number=new Intl.NumberFormat('zh-CN')
const format=n=>number.format(n)
const normal=value=>value.normalize('NFKC').toLowerCase().replace(/\s/g,'')
const actions=new Map()
let city='all'
let mode='all'
let lines=[]

function element(tag,className,content){
  const item=document.createElement(tag)
  if(className)item.className=className
  if(content!==undefined)item.textContent=content
  return item
}

function link(title,href,kind){
  const anchor=element('a',kind,title)
  anchor.href=href
  return anchor
}

// 方向差通常只有几米。按两股轨道的分界切开，在局部放大图里用相同比例对照。
function differences(s){
  if(!s.returnTrip)return []
  const back=s.returnTrip
  const ends=new Set([s.start,s.end])
  for(const trip of [s,back]){
    for(const [a,b] of [...trip.portions,...trip.tunnels]){
      ends.add(a)
      ends.add(b)
    }
  }
  const kind=(trip,at)=>{
    if(trip.portions.some(([a,b])=>at>=a && at<b))return '高架'
    if(trip.tunnels.some(([a,b])=>at>=a && at<b))return '隧道'
    return '地面'
  }
  const marks=[...ends].sort((a,b)=>a-b)
  const changes=[]
  for(let i=1;i<marks.length;i++){
    const a=marks[i-1],b=marks[i]
    const first=kind(s,a),second=kind(back,a)
    if(first!==second)changes.push({a,b,first,second})
  }
  return changes
}

function prepare(line){
  const title=normal(line.title)
  const number=title.match(/\d+(?:号线|路)/)?.[0]
  const titleKey=[line.city,title,line.id,number].filter(Boolean).join('|')
  const rows=line.sections.map((s,index)=>{
    const observations=s.observations??[]
    const spans=observations.filter(p=>p.review)
    const extras=line.supplemental?.filter(p=>p.from>=s.start && p.from<s.end)??[]
    const names=[...new Set([...(s.sights??[]).map(p=>p.name),...s.under.map(p=>p.name),
      ...extras.map(p=>p.road),...observations.map(p=>p.name)])]
    const haystack=normal([s.from,s.to,s.from+s.to,s.to+s.from,...names].join('|'))
    const deck=!!(s.elevated || s.returnTrip?.elevated)
    return {s,index,spans,names,haystack,deck,changes:differences(s)}
  })
  return {...line,titleKey,number,rows,withBridge:rows.filter(r=>r.deck).length,
    changed:rows.filter(r=>r.s.returnTrip).length,length:line.sections.at(-1).end}
}

function focusRows(line,term){
  // 3 号线不能误中 13 号线。支持在城市、线路之后继续输入车站，如“大连 202 路 学苑广场”。
  const route=term.match(/^(大连|沈阳|青岛|重庆)?(?:地铁|轨道交通)?(\d+)(号线|路|$)/)
  if(route){
    if(route[1] && route[1]!==line.city)return []
    if(!line.number || (route[3]?line.number!==route[2]+route[3]:parseInt(line.number,10)!==Number(route[2])))return []
    term=term.slice(route[0].length)
  }
  const full=!term || line.titleKey.includes(term) || normal(line.city+line.title).includes(term)
  return line.rows.filter(({haystack,s,spans,deck})=>{
    if(mode==='deck' && !deck)return false
    if(mode==='diff' && !s.returnTrip)return false
    if(mode==='heads' && !s.heads?.length)return false
    if(mode==='review' && !spans.length)return false
    return full || haystack.includes(term)
  })
}

function stripe(line,back){
  const bar=element('span','strip')
  bar.setAttribute('aria-hidden','true')
  for(const s of line.sections){
    fillTrack(bar,back && s.returnTrip?s.returnTrip:s,0,line.length)
  }
  const stations=[...line.sections.map(s=>s.start),line.length]
  for(const [index,at] of stations.entries()){
    const gap=Math.min(at-(stations[index-1]??-Infinity),(stations[index+1]??Infinity)-at)
    const dot=element('i',at===0 || at===line.length?'station terminus':'station')
    dot.style.setProperty('--room',55*gap/line.length+'%')
    dot.style.left=100*at/line.length+'%'
    bar.append(dot)
  }
  let marker=-Infinity
  for(const {s,changes,spans} of line.rows){
    let points=changes.map(({a,b})=>(a+b)*.5)
    if(mode==='review')points=spans.map(p=>back && p.end!==undefined?p.end-1:p.at)
    if(mode==='heads'){
      const heads=s.heads??[]
      points=heads.filter(p=>!line.changed || p.back===back).map(p=>p.marked).sort((a,b)=>a-b)
    }
    for(const center of points){
      if(center-marker<line.length*.015)continue
      marker=center
      const ring=element('i','ring')
      ring.style.left=100*center/line.length+'%'
      bar.append(ring)
    }
  }
  return bar
}

function fillTrack(bar,trip,from,to){
  for(const [items,kind] of [[trip.tunnels,'tunnel'],[trip.portions,'deck']]){
    for(const [a,b] of items){
      const start=Math.max(a,from),end=Math.min(b,to)
      if(start>=end)continue
      const segment=element('i',kind)
      segment.style.left=100*(start-from)/(to-from)+'%'
      segment.style.width=100*(end-start)/(to-from)+'%'
      bar.append(segment)
    }
  }
}

function comparison(s,{a,b,first,second}){
  const detail=element('div','zoom')
  const extension=Math.max(9,Math.min(50,(b-a)*1.5))
  const left=Math.max(s.start,a-extension),right=Math.min(s.end,b+extension)
  detail.append(element('b','',format(a)+'–'+format(b)+' 米　相差 '+format(b-a)+' 米'))
  for(const [trip,station,kind] of [[s,s.to,first],[s.returnTrip,s.from,second]]){
    const row=element('div','direction')
    const bar=element('span','strip')
    bar.setAttribute('aria-hidden','true')
    fillTrack(bar,trip,left,right)
    const mark=element('i','highlight')
    mark.style.left=100*(a-left)/(right-left)+'%'
    mark.style.width=100*(b-a)/(right-left)+'%'
    bar.append(mark)
    row.append(element('span','','往'+station),bar,element('strong','',kind))
    detail.append(row)
  }
  return detail
}

function sectionSummary(s){
  if(!s.elevated)return s.tunnel===s.end-s.start?'全程隧道':s.tunnel?'地面与隧道':'全程地面'
  return s.portions.length+' 段高架，共 '+format(s.elevated)+' 米'
}

function ranges(label,s){
  const row=element('p','range')
  row.append(element('span','',label))
  if(!s.portions.length)row.append('没有高架')
  for(const [a,b] of s.portions)row.append(element('span','',format(a)+'–'+format(b)+' 米'))
  return row
}

function bridgeHead(s,{back,marked,modeled}){
  const entry=back?marked>modeled:marked<modeled
  const row=element('p','head-row')
  row.append(
    element('b','','往'+(back?s.from:s.to)+(entry?' · 上桥':' · 下桥')),
    element('span','','地图 '+format(marked)+' 米'),
    element('span','','模拟 '+format(modeled)+' 米'),
    element('strong','','短 '+format(Math.abs(marked-modeled))+' 米'),
  )
  return row
}

function sectionItem(line,row){
  const {s,index,spans,names,changes}=row
  const reviewing=mode==='review'
  const item=element('li')
  item.dataset.index=index
  const content=element('div','section-info')
  const pair=element('h3')
  pair.append(element('span','',s.from),element('span','arrow','→'),element('span','',s.to))
  content.append(pair)
  const heads=mode==='heads'
  if(heads){
    for(const point of s.heads)content.append(bridgeHead(s,point))
  }else{
    for(const point of s.observations??[])content.append(element('p',point.review?'note':'observation',point.note))
  }
  if(s.returnTrip){
    const entire=element('details','complete')
    const collapsed=reviewing || heads
    entire.append(element('summary','',collapsed?'查看上下行差异和区间桥位':'查看整个区间的桥位'))
    const comparisonArea=collapsed?entire:content
    comparisonArea.append(element('p','change','差异处放大图，橙框内共 '+format(s.returnTrip.changes)+' 米'))
    for(const change of changes)comparisonArea.append(comparison(s,change))
    entire.append(ranges('往'+s.to,s),ranges('往'+s.from,s.returnTrip))
    content.append(entire)
  }else if(!heads){
    content.append(element('p','length',format(s.end-s.start)+' 米　'+sectionSummary(s)))
    if(s.elevated)content.append(ranges('桥位',s))
  }
  if(names.length && !heads)content.append(element('p','names',names.join('、')))
  const buttons=element('div',reviewing?'actions review-actions':'actions')
  for(const [from,to,label] of [[index,index+1,s.to],[index+1,index,s.from]]){
    const params=new URLSearchParams({practice:'section',line:line.id,from,to})
    const point=reviewing && near.checked?spans[0]:undefined
    const at=from>to && point?.end!==undefined?point.end-1:point?.at
    if(point)params.set('inspect',at)
    const button=link('开往'+label,'/?'+params,'drive')
    if(point)button.append(element('small','','观察 '+format(at)+' 米处'))
    const prefix=point?'从'+point.name+'前 137 米试驾，观察 '+format(at)+' 米处，':'试驾　'
    button.setAttribute('aria-label',prefix+(from<to?s.from+'往'+s.to:s.to+'往'+s.from))
    buttons.append(button)
  }
  if(row.deck || s.under.length){
    buttons.append(link(reviewing?'另选桥位':'选一座桥','/world/bridges.html?line='+line.id+'#section-'+index,'positions'))
  }
  item.append(content,buttons)
  return item
}

function lineEntry(line,rows,expand){
  const panel=element('details','route')
  panel.dataset.line=line.id
  const summary=element('summary')
  const identity=element('span','identity')
  identity.style.setProperty('--route',line.color)
  identity.append(element('b','',line.title))
  const names=line.sections[0].from+' → '+line.sections.at(-1).to
  const circular=line.id==='cqloop'
  identity.append(element('span','ends',circular?'重庆图书馆，经天星桥环行':names))
  const profile=element('span','profile')
  if(line.changed){
    const destinations=circular?['经天星桥','经凤鸣山']:['往'+line.sections.at(-1).to,'往'+line.sections[0].from]
    for(const back of [false,true]){
      const row=element('span','parallel')
      row.append(element('span','',destinations[Number(back)]),stripe(line,back))
      profile.append(row)
    }
  }else profile.append(stripe(line,false))
  const stat=element('span','stat')
  let first=line.rows.every(r=>r.s.tunnel===r.s.end-r.s.start)?'全程隧道':'全程地面'
  if(line.withBridge)first=line.withBridge+' 个区间经过高架'
  if(line.withBridge===line.rows.length)first='各区间都经过高架'
  if(line.sections.every(s=>s.elevated===s.end-s.start && (!s.returnTrip || s.returnTrip.elevated===s.elevated)))first='全程高架'
  if(mode==='diff')first=rows.length+' 个区间有别'
  else if(mode==='heads')first=rows.reduce((sum,row)=>sum+row.s.heads.length,0)+' 处桥头差值'
  else if(mode==='review')first=rows.length+' 个区间待核实'
  else if(search.value.trim())first='匹配 '+rows.length+' 个区间'
  stat.append(element('b','',first))
  stat.append(element('span','','全线 '+line.rows.length+' 个区间'))
  const toggle=element('span','toggle')
  toggle.append(element('span','open-label','展开'),element('span','close-label','收起'),element('i','caret'))
  summary.append(identity,profile,stat,toggle)
  panel.append(summary)
  function show(){
    if(!panel.open || panel.childElementCount>1)return
    const list=element('ol','segments')
    list.setAttribute('aria-label',line.city+line.title+'区间')
    for(const row of rows)list.append(sectionItem(line,row))
    panel.append(list)
  }
  panel.addEventListener('toggle',show)
  if(expand){
    panel.open=true
    show()
  }
  return panel
}

function render(){
  const term=normal(search.value.trim())
  const choices=[]
  let total=0
  for(const line of lines){
    if(city!=='all' && city!==line.code)continue
    const rows=focusRows(line,term)
    if(!rows.length)continue
    choices.push({line,rows})
    total+=rows.length
  }
  const fragment=document.createDocumentFragment()
  let group,previous=''
  for(const {line,rows} of choices){
    if(line.code!==previous){
      group=element('section','city-group')
      group.append(element('h2','',line.city))
      fragment.append(group)
      previous=line.code
    }
    const expand=choices.length===1 || mode==='diff' || mode==='review' || mode==='heads' || !!term && total<=15
    group.append(lineEntry(line,rows,expand))
  }
  get('results').replaceChildren(fragment)
  get('empty').hidden=!!total
  get('near-marker').hidden=mode!=='review' || !total
  get('head-guide').hidden=mode!=='heads' || !total
  get('marker').textContent=mode==='review'?'待核实':mode==='heads'?'桥头差值':'差异处'
  let count=choices.length+' 条线路，'+format(total)+' 个区间'
  if(mode==='heads'){
    const ends=choices.flatMap(choice=>choice.rows).reduce((sum,row)=>sum+row.s.heads.length,0)
    count+='，'+format(ends)+' 处桥头'
  }
  get('count').textContent=count
  for(const [id,button] of actions)button.setAttribute('aria-pressed',String(city===id))
  for(const button of options)button.setAttribute('aria-pressed',String(mode===button.dataset.filter))
  for(const [name,value] of [['city',city],['filter',mode],['q',search.value.trim()]]){
    if(value && value!=='all')address.searchParams.set(name,value)
    else address.searchParams.delete(name)
  }
  if(mode==='review' && !near.checked)address.searchParams.set('near','0')
  else address.searchParams.delete('near')
  history.replaceState(null,'',address)
}

async function start(){
  const response=await fetch('/api/bridge-guide.json')
  if(!response.ok)throw Error('HTTP '+response.status)
  const {lines:raw,total,source}=await response.json()
  lines=raw.map(prepare)
  const cities=new Map([['all','四城'],...lines.map(line=>[line.code,line.city])])
  for(const [code,name] of cities){
    const button=element('button')
    if(code!=='all'){
      const logo=element('img')
      logo.width=28
      logo.height=26
      logo.alt=''
      logo.src='/world/operators/'+code+'.png'
      button.append(logo)
    }
    button.append(document.createTextNode(name))
    button.onclick=()=>{city=code;render()}
    actions.set(code,button)
    get('cities').append(button)
  }
  for(const button of options)button.onclick=()=>{mode=button.dataset.filter;render()}
  near.onchange=render
  search.oninput=render
  get('reset').onclick=()=>{
    city=mode='all'
    near.checked=true
    search.value=''
    render()
    search.focus()
  }
  const params=address.searchParams
  near.checked=params.get('near')!=='0'
  if(cities.has(params.get('city')))city=params.get('city')
  if(options.some(b=>b.dataset.filter===params.get('filter')))mode=params.get('filter')
  search.value=params.get('q')??''
  get('coverage').textContent='四城 '+total.sections+' 个站间区间已双向核查，其中 '+total.sectionsWithBridge+' 个经过高架。地图上明确标出的桥段都有对应桥面。'
  get('method').textContent='里程从正向起点算起。地图明确标桥的轨道，正向合并为 '+total.mappedSpans+' 段，返程 '+total.returnMappedSpans+' 段。游戏里连续的高架，正向有 '+total.gameSpans+' 段，返程 '+total.returnSpans+' 段。'+total.differentSections+' 个区间的上下行结构有别。'
  const ends=total.forwardProjectedEdges+total.returnEdges
  const review=lines.reduce((n,line)=>n+line.rows.filter(row=>row.spans.length).length,0)
  get('edges').textContent='按地图两端的节点对照，'+ends+' 处桥头的模拟桥面比标注短 1 至 4 米。逐桥表列出两端的具体差值。缺少清晰照片或工程资料的 '+review+' 个区间可在「待核实」里查看。'
  get('basis').textContent=source
  render()
  get('catalog').hidden=false
}
start().catch(error=>{
  console.error(error)
  get('coverage').textContent='未能读取线路，请确认本地服务已启动。'
  const retry=element('button','retry','重新读取')
  retry.onclick=()=>location.reload()
  get('coverage').append(retry)
})
