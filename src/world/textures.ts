import * as T from 'three'
import { Materials, paint, randomSeed, text } from './primitives'
import { scenePhoto } from './photo-loader'

export function gravel(m:Materials) {
  return m.surface('gravel',()=>paint(512,512,c=>{
    const random=randomSeed(788)
    c.fillStyle='#504f53'
    c.fillRect(0,0,512,512)
    for (let i=0;i<8000;i++) {
      const x=random()*512, y=random()*512, size=1+random()*6
      const tone=Math.floor(68+random()*112)
      c.fillStyle='rgba(12,21,24,0.65)'
      c.fillRect(x+1,y+1,size*1.6,size)
      c.fillStyle=`rgb(${tone+6},${tone+2},${tone})`
      c.beginPath()
      c.moveTo(x,y)
      c.lineTo(x+size*1.5,y-2)
      c.lineTo(x+size*1.8,y+size*.7)
      c.lineTo(x+size*.6,y+size)
      c.closePath()
      c.fill()
    }
    const ao=c.createLinearGradient(0,0,512,0)
    for(const [x,a] of [[0,.5],[.12,.06],[.32,.37],[.5,.1],[.68,.37],[.88,.06],[1,.5]]){
      ao.addColorStop(x,`rgba(20,19,23,${a})`)
    }
    c.fillStyle=ao
    c.fillRect(0,0,512,512)
  }))
}

export function tiles(m:Materials) {
  return m.surface('tiles',()=>paint(512,512,c=>{
    const r=randomSeed(712)
    c.fillStyle='#989f9d'
    c.fillRect(0,0,512,512)
    for(let i=0;i<8;i++) for(let j=0;j<8;j++){
      const n = Math.floor(r()*15+201)
      c.fillStyle=`rgb(${n+6},${n+7},${n+5})`
      c.fillRect(i*64+1,j*64+1,63,63)
      c.fillStyle='#eff2eb'
      c.fillRect(i*64+1,j*64+1,63,1)
    }
    for(let i=0;i<8500;i++){
      c.fillStyle=r()>.5 ? '#23334224' : '#ffffff62'
      c.fillRect(r()*512,r()*512,1,1)
    }
  }))
}

export function tactile(m:Materials) {
  return m.surface('tactile',()=>paint(96,512,c=>{
    c.fillStyle='#ffbb16'
    c.fillRect(0,0,96,512)
    for(let i=8;i<96;i+=16) for(let j=8;j<512;j+=16){
      c.fillStyle='#ad700b'
      c.beginPath()
      c.arc(i+1,j+1,4,0,Math.PI*2)
      c.fill()
      c.fillStyle='#ffe45f'
      c.beginPath()
      c.arc(i,j,4,0,Math.PI*2)
      c.fill()
    }
    c.fillStyle='#c08724'
    for(let y=0;y<512;y+=128) c.fillRect(0,y,96,1.5)
  }))
}

export function concrete(m:Materials) {
  return m.surface('slab',()=>paint(384,384,c=>{
    c.fillStyle='#c1c3c4'
    c.fillRect(0,0,384,384)
    const random=randomSeed(43)
    for(let i=0;i<4500;i++) {
      c.fillStyle=random()>.5 ? '#efefef50' : '#5c635e23'
      c.fillRect(random()*384,random()*384,random()*4,random()*3)
    }
    for(let i=0;i<6;i++) {
      c.fillStyle='#90969c'
      c.fillRect(0,i*64,384,1)
      for (let j=0;j<4;j++) c.fillRect(j*96,i*64,1,64)
    }
  }))
}


/** 窗户按楼层和开间排列。墙面纹理只包含建筑构件，街景照片只在全景视角中出现。 */
export function facade(m:Materials,variant:number,night:boolean) {
  const name='tower-'+variant+'-'+night
  const url=variant===13?'/world/materials/xincheng-windows.webp':
    variant===12?'/world/materials/tahewan-apartments-hd.webp':
    `/world/facades/${night?'night':'day'}-${variant}.webp`
  return m.surface(name,()=>{
    const tex=scenePhoto(url)
    tex.colorSpace=T.SRGBColorSpace
    tex.wrapS=tex.wrapT=T.RepeatWrapping
    tex.anisotropy=4
    return tex
  },night)
}

/** 离线烘焙入口，生产构建只加载本地无损纹理。 */
export function bakeFacadeSource(m:Materials,variant:number,night:boolean) {
  const name='tower-'+variant+'-'+night
  return m.surface(name,()=>paint(576,768,c=>{
    const rand=randomSeed(3511+variant*234)
    const glass=variant<3, industrial=variant===11
    const frames=['#c2d7de','#a5c1d9','#c9dcdf','#f2e7d5','#e3edf2','#e1d3c4',
      '#f4ecd8','#e3e1d8','#e4c4a4','#f3eee1','#ddb7ac','#bdced5']
    const frame=frames[variant]
    c.fillStyle=frame
    c.fillRect(0,0,576,768)
    const strip=variant===4 || variant===6 || variant===10
    const panes=['#5f859a','#80999e','#608498','#90adb9','#819ab3','#83a2ac','#486878']
    for(let row=0;row<16;row++){
      const y=row*48
      c.fillStyle=glass?'#557284':'#abaaa538'
      c.fillRect(0,y+44,576,4)
      c.fillStyle='#ffffffac'
      c.fillRect(0,y,576,2)
      for(let j=0;j<12;j++){
        const x=j*48
        if(industrial){
          c.fillStyle='#d4e4ea'
          c.fillRect(x,y,1,48)
          c.fillRect(x+24,y,1,48)
          if(row%2)continue
        }
        const bay=(j%4===0)
        if(bay && !glass && strip) {
          c.fillStyle=variant===4?'#8f9ea8':variant===6?'#af9178':'#bb887a'
          c.fillRect(x,y,47,48)
        }
        const pad=glass?1:industrial?2:variant%3===0?10:variant%3===1?8:6
        const ww=48-pad*2,hh=glass?42:industrial?18:variant%3===0?31:26
        const top=y+(glass?2:industrial?15:9)
        const height=glass?hh:hh+2
        c.fillStyle='#433b3244'
        c.fillRect(x+pad-2,top-2,ww+5,height+4)
        c.fillStyle=glass?'#c3d6e0':'#faf9f2'
        c.fillRect(x+pad-1,top-2,ww+3,height+2)
        c.fillStyle='#405263'
        c.fillRect(x+pad,top,ww,hh)
        const lit=night && rand()>.64
        const sky=panes[Math.floor(rand()*panes.length)]
        const glassColor=night?(lit?(rand()<.52?'#ffe9b7':'#ffc17b'):'#26425b'):sky
        const gradient=c.createLinearGradient(0,top,0,top+hh)
        gradient.addColorStop(0,night?glassColor:glass?'#a1c7d7':'#a2b8c2')
        gradient.addColorStop(1,glassColor)
        c.fillStyle=gradient
        c.fillRect(x+pad+1,top+1,ww-2,hh-2)
        if(!glass && rand()>.62){
          c.fillStyle=rand()<.63?'#e4e6d9ac':'#f3d9b786'
          c.fillRect(x+pad+2,top+2,(ww-4)*(.19+rand()*.28),hh-4)
        }
        c.fillStyle='#d8e1e4'
        c.fillRect(x+23,top,1.8,hh)
        if(variant%3!==2)c.fillRect(x+pad,top+hh*.33,ww,1.35)
        c.fillStyle='#21394760'
        c.fillRect(x+pad,top,ww,2)
        if(!glass && !industrial){
          c.fillStyle='#f9f6ec'
          c.fillRect(x+pad-3,top+hh,ww+6,2)
          c.fillStyle='#62584d49'
          c.fillRect(x+pad-2,top+hh+2,ww+5,2)
        }
        if(!glass && strip && bay){
          c.fillStyle='#5e6b77'
          c.fillRect(x+4,y+41,40,1.7)
          for(let bar=0;bar<7;bar++)c.fillRect(x+5+bar*6,y+31,1,11)
          c.fillRect(x+4,y+30,40,1.52)
          c.fillStyle='#fff9ed'
          c.fillRect(x+1,y+43,46,3)
        }
        if(!glass && !industrial && rand()>.72 && !strip) {
          c.fillStyle='#61728962'
          c.fillRect(x+1,y+31,13,10)
          c.fillStyle='#eeeee5'
          c.fillRect(x+1,y+30,12,8)
          c.fillStyle='#84949f'
          c.fillRect(x+3,y+32,7,4)
        }
      }
    }
  }),night)
}

export function tunnel(m:Materials) {
  return m.surface('vault',()=>paint(512,512,c=>{
    const r=randomSeed(400)
    c.fillStyle='#929da9'
    c.fillRect(0,0,512,512)
    for(let i=0;i<5000;i++){
      c.fillStyle=r()>.5 ? '#413c3a1c' : '#eef3fd22'
      c.fillRect(r()*512,r()*512,r()*7,r()*6)
    }
    for(let i=0;i<4;i++){
      c.fillStyle='#37424a'
      c.fillRect(0,i*128,512,4)
      c.fillStyle='#d2d7d9'
      c.fillRect(0,i*128+4,512,2)
      for(let j=0;j<4;j++){
        c.fillStyle='#5e6876'
        c.fillRect(128*j,i*128,2,128)
        c.fillStyle='#454c5a'
        c.fillRect(128*j+12,i*128+14,11,7)
        c.fillRect(128*j+12,i*128+112,11,7)
      }
    }
  }))
}

export function billboard(m:Materials,city:string,variant:number) {
  return m.surface('poster'+city+variant,()=>paint(768,320,c=>{
    const sky=c.createLinearGradient(0,0,0,320)
    sky.addColorStop(0,variant ? '#f29e73':'#2b8fce')
    sky.addColorStop(.75,variant ? '#ffe4aa':'#a2ebed')
    c.fillStyle=sky
    c.fillRect(0,0,768,320)
    c.fillStyle='#fff4bc'
    c.beginPath()
    c.arc(603,120,68,0,Math.PI*2)
    c.fill()
    for(let i=0;i<4;i++){
      c.beginPath()
      c.moveTo(0,320)
      for(let x=0;x<=768;x+=4) c.lineTo(x,202+26*i+Math.sin(x*.014+i*4)*34+Math.sin(x*.034)*9)
      c.lineTo(768,320)
      c.fillStyle=['#86c6c6','#499ba4','#0e8e91','#086477'][i]
      c.fill()
    }
    text(c,city,36,82,72,'#fff','left',300,800)
    text(c,variant ? '先下后上，文明乘车' : '绿意随行，低碳出发',41,149,32,'#fff','left')
  }),true)
}
