const $=id=>document.getElementById(id)
const canvas=$('profile')
const ctx=canvas.getContext('2d')
const params=new URLSearchParams(location.search)
const cities={dl:'大连',sy:'沈阳',qd:'青岛',cq:'重庆'}
const cache=new Map()
let lines=[],line,rows=[],sample,columns,measurements=[]
let direction=params.get('dir')==='back'?-1:1
let radius=params.get('span')==='200'?200:100
let cursor=params.has('side') && Number.isFinite(+params.get('side'))?+params.get('side'):-40
let plotBox
let version=0

function labelPosition(distance){
  if(distance===0)return '站中心'
  return (distance<0?'进站前 ':'出站后 ')+Math.abs(distance)+' 米'
}

function gradeText(n){
  return (n>=.05?'+':'')+(Math.abs(n)<.05?0:n).toFixed(1)+' 米'
}

function report(point){
  const shift=Math.round((point.y-point.old)*10)/10
  const side=point.x===0?'双线中点':(point.x<0?'左侧 ':'右侧 ')+Math.abs(point.x)+' 米'
  $('lateral').textContent=side
  $('was').textContent=gradeText(point.old)
  $('now').textContent=gradeText(point.y)
  $('delta').textContent=shift===0?'保持原高':(shift>0?'升高 ':'降低 ')+Math.abs(shift).toFixed(1)+' 米'
  canvas.setAttribute('aria-valuenow',String(point.x))
  canvas.setAttribute('aria-valuetext',side+'，当前地面'+gradeText(point.y)+'，修复前'+gradeText(point.old))
}

function draw(){
  if(!sample)return
  const width=canvas.clientWidth,height=canvas.clientHeight
  const ratio=Math.min(2,window.devicePixelRatio || 1)
  if(canvas.width!==Math.round(width*ratio)||canvas.height!==Math.round(height*ratio)){
    canvas.width=Math.round(width*ratio)
    canvas.height=Math.round(height*ratio)
  }
  ctx.setTransform(ratio,0,0,ratio,0,0)
  ctx.clearRect(0,0,width,height)
  const narrow=width<620
  const start=narrow?31:47,stop=width-(narrow?13:24),top=45,bottom=height-35
  plotBox={start,stop}
  const land=measurements.filter(p=>Math.abs(p.x)<=radius)
  const point=land.reduce((best,p)=>Math.abs(p.x-cursor)<Math.abs(best.x-cursor)?p:best)
  cursor=point.x
  report(point)
  const buildings=$('blocks').checked ? sample.roofs.map(([a,b,y,h,kind,...pillars])=>({
    left:(direction>0?a:-b)/10,right:(direction>0?b:-a)/10,y:y/10,h:h/10,
    kind,pillars:pillars.map(x=>direction*x/10),
  })).filter(b=>b.left<=radius && b.right>=-radius) : []
  const underCursor=buildings.filter(b=>cursor>=b.left && cursor<=b.right)
  // 两层重叠时读上层住宅。只有车库或通道的地方分别量到其首层或顶板下缘。
  const selected=underCursor.find(b=>b.kind===2||b.kind===5)??underCursor.sort((a,b)=>a.y-b.y || b.h-a.h)[0]
  const detail=$('foundation')
  detail.toggleAttribute('data-building',!!selected)
  if(selected){
    const amount=(selected.y-point.y).toFixed(1)
    const name=['首层','架空站房底部','台上住宅首层','平台底部','下层车库首层','裙楼屋面'][selected.kind??0]
    const difference=selected.kind?'距地面':'高出地面'
    const column=selected.pillars.some(x=>Math.abs(x-cursor)<=1)
    detail.textContent=name+' '+gradeText(selected.y)+'　'+difference+' '+amount+' 米'+(column?'（柱位）':'')
  }else if(!buildings.length){
    detail.textContent=$('blocks').checked?'当前范围内没有切到建筑。':'建筑已隐藏'
  }else{
    detail.textContent='点选楼房，查看首层和地面的高差。'
  }
  const low=Math.min(-2,...land.flatMap(p=>[p.old,p.y]))
  const high=Math.max(2,...land.flatMap(p=>[p.old,p.y]))
  const tops=Math.max(high+6,...buildings.map(b=>b.y+b.h))
  const limit=Math.max(10,radius===200?tops:Math.min(tops,high+Math.max(24,(high-low)*.35)))
  const increment=[2,5,10,20,25,50,100].find(n=>(limit-low)/n<=(narrow?5.8:7))??150
  const floor=Math.floor((low-.1)/increment)*increment
  const ceiling=Math.ceil((limit+1)/increment)*increment
  const X=x=>start+(x+radius)*(stop-start)/(radius*2)
  const Y=y=>bottom-(y-floor)*(bottom-top)/(ceiling-floor)
  const text=(s,x,y,color,weight=500,align='center',size=narrow?11:12)=>{
    ctx.textAlign=align
    ctx.textBaseline='middle'
    ctx.font=weight+' '+size+'px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif'
    ctx.fillStyle=color
    ctx.fillText(s,x,y)
  }
  function lineTo(a,b,c,d,stroke,w=1){
    ctx.strokeStyle=stroke
    ctx.lineWidth=w
    ctx.beginPath()
    ctx.moveTo(a,b)
    ctx.lineTo(c,d)
    ctx.stroke()
  }
  const sky=ctx.createLinearGradient(0,0,0,bottom)
  sky.addColorStop(0,'#e4f4fb')
  sky.addColorStop(1,'#fffcf0')
  ctx.fillStyle=sky
  ctx.fillRect(0,0,width,bottom)
  ctx.fillStyle='#f1f8f6'
  ctx.fillRect(0,bottom,width,height-bottom)
  const vertical=(Y(0)-Y(1))/(X(0)-X(-1))
  text(narrow?'相对轨面 (米)':'相对轨面高度（米）',narrow?12:18,16,'#385d72',630,'left')
  text('纵向 ×'+vertical.toFixed(2),width-(narrow?12:24),16,'#385d72',560,'right')
  for(let n=floor;n<=ceiling;n+=increment){
    lineTo(start,Y(n),stop,Y(n),'#bdd8de')
    text(n>0?'+'+n:String(n),start-8,Y(n),'#416477',n===0?740:530,'right')
  }
  const spacing=radius/(narrow?2:4)
  for(let x=-radius;x<=radius;x+=spacing){
    lineTo(X(x),top,X(x),bottom,'#c9e0e3')
    // 窄屏保留网格，省略紧挨两端米数的中间标注。
    if(stop-start<282 && x!==0 && Math.abs(x)<radius)continue
    const align=x===-radius?'left':x===radius?'right':'center'
    const side=x<0?'左':'右'
    const caption=x===0?'轨道':side+Math.abs(x)+(Math.abs(x)===radius?'米':'')
    text(caption,X(x),height-17,'#30596a',x===0?730:560,align)
  }
  ctx.save()
  ctx.beginPath()
  ctx.rect(start,top-6,stop-start,bottom-top+6)
  ctx.clip()
  const mark=X(cursor)
  // 只画断面穿过的楼。立面与勒脚以首层标高为界，随后用地面遮住埋入土里的部分。
  for(const plot of buildings){
    const l=X(plot.left),r=X(plot.right),base=Y(plot.y),roof=Y(plot.y+plot.h)
    const w=r-l
    ctx.fillStyle='#8c9fa1'
    if(plot.kind===3){
      ctx.fillStyle=plot===selected?'#925117':'#377762'
      ctx.fillRect(l,roof,w,Math.max(1.7,base-roof))
      continue
    }
    if(plot.kind===1){
      const size=Math.max(2,X(1)-X(-1))
      for(const post of plot.pillars)ctx.fillRect(X(post)-size/2,base,size,bottom-base)
    }else if(plot.kind!==2&&plot.kind!==5){
      ctx.fillRect(l,base,w,bottom-base)
    }
    ctx.fillStyle='#607f89'
    ctx.fillRect(l,base,w,2)
    ctx.fillStyle=plot===selected?'#ffdda0':plot.kind?'#c2e0e0':'#f4eddd'
    ctx.fillRect(l,roof,w,base-roof)
    ctx.strokeStyle=plot===selected?'#925117':'#516e7b'
    ctx.lineWidth=plot===selected?1.8:1.2
    ctx.strokeRect(l,roof,w,base-roof)
    const columns=Math.max(1,Math.floor(w/11))
    const floors=plot.kind===1?2:Math.max(1,Math.round(plot.h/3.2))
    const sx=w/columns,sy=(base-roof)/floors
    if(sx>3 && sy>2){
      ctx.fillStyle='#87aab7'
      for(let j=0;j<floors;j++)for(let i=0;i<columns;i++){
        ctx.fillRect(l+sx*(i+.22),roof+sy*(j+.26),sx*.52,sy*.46)
      }
    }
    ctx.fillStyle=plot.kind===1?'#19834d':plot===selected?'#925117':'#587784'
    ctx.fillRect(l-1,roof-2,w+2,3)
  }
  const surface=key=>{
    ctx.beginPath()
    for(const p of land)ctx.lineTo(X(p.x),Y(p[key]))
  }
  const earth=ctx.createLinearGradient(0,Y(high),0,bottom)
  earth.addColorStop(0,'#72b893')
  earth.addColorStop(1,'#c1dba8')
  surface('y')
  ctx.lineTo(stop,bottom)
  ctx.lineTo(start,bottom)
  ctx.closePath()
  ctx.fillStyle=earth
  ctx.fill()
  ctx.save()
  ctx.clip()
  for(let i=start-height;i<stop;i+=14)lineTo(i,bottom,i+height,0,'#326d6020')
  ctx.restore()
  ctx.setLineDash([4,5])
  lineTo(start,Y(0),stop,Y(0),'#356077aa',1.3)
  ctx.setLineDash([])
  ctx.lineJoin='round'
  surface('y')
  ctx.strokeStyle='#08735f'
  ctx.lineWidth=3.1
  ctx.stroke()
  if($('original').checked){
    surface('old')
    ctx.setLineDash([7,5])
    ctx.lineWidth=2.3
    ctx.strokeStyle='#b45617'
    ctx.stroke()
    ctx.setLineDash([])
  }
  // 测量线在楼面前方，到地面测点为止。楼房较高时仍能对齐上方读数。
  ctx.setLineDash([3,3])
  lineTo(mark,top-6,mark,Y(point.y),'#f8fffcba',3.3)
  lineTo(mark,top-6,mark,Y(point.y),'#145977dd',1.35)
  ctx.setLineDash([])
  const rail=sample.gap/20
  // 近景能分辨两股道时在右侧标出驾驶方向。远景仅用一个列车符号指示轨道中心。
  const w=narrow?16:21,h=w*1.13
  const split=X(rail)-X(-rail)>w*.89
  const x=X(split?rail:0),y=Y(0)
  ctx.fillStyle='#1f4058'
  for(const offset of split?[-rail,rail]:[0]){
    ctx.fillRect(X(offset)-w*.55,y,w*1.1,2.5)
    for(const sign of [-1,1])ctx.fillRect(X(offset)+sign*w*.29-1,y-2,2.5,2)
  }
  {
    ctx.fillStyle=line.color
    ctx.lineWidth=1.6
    ctx.strokeStyle='#183f59'
    ctx.beginPath()
    ctx.roundRect(x-w/2,y-h,w,h-2,4.5)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle='#f8fcff'
    ctx.fillRect(x-w*.35,y-h*.80,w*.70,h*.37)
    ctx.fillRect(x-w*.33,y-h*.31,w*.16,h*.11)
    ctx.fillRect(x+w*.17,y-h*.31,w*.16,h*.11)
  }
  if($('original').checked){
    lineTo(mark,Y(point.old),mark,Y(point.y),'#153e53',1.7)
  }
  for(const [key,color] of [['old','#b45617'],['y','#08735f']]){
    if(key==='old'&&!$('original').checked)continue
    ctx.beginPath()
    ctx.arc(mark,Y(point[key]),key==='y'?5.4:4,0,Math.PI*2)
    ctx.fillStyle=color
    ctx.fill()
    ctx.strokeStyle='white'
    ctx.lineWidth=2
    ctx.stroke()
  }
  ctx.restore()
  const label=(narrow?'地面 ':'当前地面 ')+gradeText(point.y)
  const size=narrow?101:135
  const anchor=Math.max((narrow?87:144)+size/2,Math.min(width-(narrow?83:135)-size/2,mark))
  const altitude=16
  lineTo(anchor,altitude+11,mark,top-6,'#145977',1.3)
  ctx.fillStyle='#153e53'
  ctx.beginPath()
  ctx.roundRect(anchor-size/2,altitude-12,size,24,6)
  ctx.fill()
  text(label,anchor,altitude,'white',680,'center',narrow?12:14)
}

function updateQuery(){
  if(!sample)return
  const data=new URLSearchParams({line:line.id,station:$('station').value,offset:String(sample.d),
    dir:direction>0?'forward':'back',side:String(cursor),span:String(radius)})
  history.replaceState(null,'','?'+data)
}

function chooseOffset(index){
  sample=rows[index]
  // 仍保留原有刻度。在远景内，外墙和架空站房的柱位之间也有独立的地面取样。
  measurements=columns.map((x,i)=>({x:x*direction,y:sample.after[i]/10,old:sample.before[i]/10}))
  for(const [x,now,was] of sample.edges??[]){
    measurements.push({x:x*direction/10,y:now/10,old:was/10})
  }
  measurements.sort((a,b)=>a.x-b.x)
  $('offset').value=index
  const label=labelPosition(sample.d*direction)
  $('offset').setAttribute('aria-valuetext',label)
  $('where').textContent=label
  draw()
  updateQuery()
}

function directionView(at){
  const from=Number($('station').value)
  if(from===0)direction=1
  if(from===line.stations.length-1)direction=-1
  const terminal=line.stations[direction>0?line.stations.length-1:0].name
  const to=from+direction
  $('reverse').textContent='往 '+terminal
  $('reverse').disabled=from===0 || from===line.stations.length-1
  $('drive').href='/?practice=section&line='+line.id+'&from='+from+'&to='+to
  $('drive').title='从'+line.stations[from].name+'到'+line.stations[to].name
  rows.sort((a,b)=>(a.d-b.d)*direction)
  $('offset').max=rows.length-1
  $('begin').textContent=labelPosition(rows[0].d*direction)
  $('end').textContent=labelPosition(rows.at(-1).d*direction)
  const chosen=rows.reduce((best,r,i)=>Math.abs(r.d-at)<Math.abs(rows[best].d-at)?i:best,0)
  chooseOffset(chosen)
}

async function load(id){
  const response=await fetch('/api/ground-sections/'+id+'.gz')
  if(!response.ok)throw Error('地形数据不可用')
  if(response.headers.get('content-encoding')?.includes('gzip'))return response.json()
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json()
}

async function selectStation(at=0){
  const request=++version
  const id=line.id
  $('status').hidden=false
  $('status').textContent='正在读取线路地形…'
  $('foundation').textContent=''
  $('reverse').disabled=true
  $('drive').removeAttribute('href')
  $('center').disabled=$('offset').disabled=true
  sample=null
  try{
    if(!cache.has(id))cache.set(id,load(id))
    const data=await cache.get(id)
    if(request!==version)return
    columns=data.x
    rows=data.stationRows[$('station').value]
    directionView(at)
    $('status').hidden=true
    $('center').disabled=$('offset').disabled=false
  }catch(error){
    cache.delete(id)
    if(request===version)$('status').textContent='未能读取线路地形，请重新选择线路。'
    console.error(error)
  }
}

function selectLine(id,station,at){
  line=lines.find(item=>item.id===id)
  $('line').value=id
  document.documentElement.style.setProperty('--rail',line.color)
  const stops=line.stations.flatMap((s,i)=>s.type==='tunnel'?[]:[new Option(s.name,String(i))])
  $('station').replaceChildren(...stops)
  if(stops.some(option=>option.value===String(station)))$('station').value=station
  return selectStation(at)
}

function selectCity(city,requested,station,at){
  for(const button of $('cities').children)button.setAttribute('aria-pressed',String(button.dataset.city===city))
  const routes=lines.filter(item=>item.city===city)
  $('line').replaceChildren(...routes.map(item=>new Option(item.name,item.id)))
  const route=routes.find(item=>item.id===requested)??routes[0]
  return selectLine(route.id,station,at)
}

function scale(n){
  radius=n
  for(const b of document.querySelectorAll('[data-span]'))b.setAttribute('aria-pressed',String(Number(b.dataset.span)===radius))
  canvas.setAttribute('aria-valuemin',String(-radius))
  canvas.setAttribute('aria-valuemax',String(radius))
  draw()
  updateQuery()
}

function inspect(event){
  if(!sample || !plotBox)return
  const pixel=event.clientX-canvas.getBoundingClientRect().left
  const fraction=(pixel-plotBox.start)/(plotBox.stop-plotBox.start)
  cursor=(fraction*2-1)*radius
  draw()
}

canvas.addEventListener('pointerdown',event=>{
  canvas.setPointerCapture(event.pointerId)
  inspect(event)
})
canvas.addEventListener('pointermove',event=>{if(canvas.hasPointerCapture(event.pointerId))inspect(event)})
canvas.addEventListener('pointerup',updateQuery)
canvas.addEventListener('keydown',event=>{
  const step={ArrowLeft:-1,ArrowRight:1,ArrowDown:-1,ArrowUp:1}[event.key]
  if(!step||!sample)return
  event.preventDefault()
  const next=measurements[measurements.findIndex(p=>p.x===cursor)+step]
  if(!next||Math.abs(next.x)>radius)return
  cursor=next.x
  draw()
  updateQuery()
})
$('original').onchange=draw
$('blocks').onchange=draw
$('reverse').onclick=()=>{
  direction*=-1
  cursor*=-1
  directionView(sample.d)
}
$('line').onchange=()=>{direction=1;selectLine($('line').value)}
$('station').onchange=()=>selectStation()
$('offset').oninput=()=>chooseOffset(Number($('offset').value))
$('center').onclick=()=>directionView(0)
for(const button of document.querySelectorAll('[data-span]'))button.onclick=()=>scale(Number(button.dataset.span))
new ResizeObserver(draw).observe(canvas)
scale(radius)

try{
  const catalog=await (await fetch('/api/network.json',{cache:'no-cache'})).json()
  lines=catalog.filter(route=>route.stations.some(stop=>stop.type!=='tunnel'))
  for(const [city,name] of Object.entries(cities)){
    const button=document.createElement('button')
    button.type='button'
    button.dataset.city=city
    const logo=document.createElement('img')
    logo.src='/world/operators/'+city+'.png'
    logo.alt=''
    button.append(logo,name)
    button.onclick=()=>{
      if(line?.city===city)return
      direction=1
      selectCity(city)
    }
    $('cities').append(button)
  }
  const initial=lines.find(item=>item.id===params.get('line'))??lines.find(item=>item.id==='dl202')
  const example=initial.id==='dl202'&&!params.has('station')
  await selectCity(initial.city,initial.id,example?11:params.get('station'),
    params.has('offset')?Number(params.get('offset')):example?90:0)
}catch(error){
  $('status').textContent='未能读取线网，请刷新页面。'
  console.error(error)
}
