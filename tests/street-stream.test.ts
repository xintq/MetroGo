import {describe,expect,test} from 'bun:test'
import {ON_BRIDGE} from '../src/world/road-plan'
import type {Road} from '../src/world/roads'
import type {GeoTile} from '../src/world/street-projection'
import {bridgeNeighbors,outerStreets,StreetStream,WHOLE_STREET_BLOCK} from '../src/world/street-stream'
import {RAISED_DECK} from '../src/world/viaduct'

function street(count:number,bridge=false):Road{
  const points=[]
  for(let i=0;i<=count;i++)points.push(i*30000,650,0,i*30000,0)
  return {
    points,bridge,name:'沿河路',ref:'',rank:3,one:true,lanes:2,width:7.2,speed:40,dirt:false,
    street:{flags:new Uint8Array(count+1)},
  }
}

function tile(n:number,ways:[number,number,number][]):GeoTile{
  const a=n*900,b=a+900
  return {c:[a,0,b,0,a,900,b,900],e:[0,0,0,0],t:[],b:[],r:[],ways}
}

function avenue(count:number){
  const blocks:Record<string,GeoTile>={}
  for(let n=0;n<count;n++)blocks[n+'-0']=tile(n,[[0,n*3,n*3+3]])
  return blocks
}

function settle(stream:StreetStream,x:number,low:boolean){
  for(let frame=0;frame<24;frame++){
    stream.update(x,450,low)
    if(stream.ready)return
  }
  throw Error('地块队列不能结束')
}

describe('普通街道、引桥和远景共用的显示时序',()=>{
  test('同一条地面路的两处架空段分开接桥',()=>{
    const road=street(12)
    road.street!.flags[2]=road.street!.flags[3]=ON_BRIDGE
    road.points[9*5+4]|=RAISED_DECK
    const peers=bridgeNeighbors(avenue(4),[road])
    expect(peers.get('0-0')).toEqual(new Set(['1-0']))
    expect(peers.get('1-0')).toEqual(new Set(['0-0']))
    expect(peers.get('2-0')).toEqual(new Set(['3-0']))
    expect(peers.get('3-0')).toEqual(new Set(['2-0']))
  })

  test('在地块边缘落地的一跨仍然连接对岸，原图退役的支路不触发跨区加载',()=>{
    const road=street(9)
    road.street!.flags[2]=ON_BRIDGE
    const blocks=avenue(3)
    const peers=bridgeNeighbors(blocks,[road])
    expect(peers.get('0-0')?.has('1-0')).toBe(true)
    expect(peers.has('2-0')).toBe(false)
    road.retired=true
    expect(bridgeNeighbors(blocks,[road]).size).toBe(0)
  })

  test('分成多个编号的桥按车流顺序延续，中间真正落地后解除关联',()=>{
    const roads=[street(3,true),street(3,true),street(3),street(3,true)]
    roads[0].street!.continuation=[1,2,3]
    roads[2].street!.flags[0]=ON_BRIDGE
    const blocks=Object.fromEntries(roads.map((_,n)=>[n+'-0',tile(n,[[n,0,3]])]))
    const groups=bridgeNeighbors(blocks,roads)
    expect(groups.get('0-0')).toEqual(new Set(['1-0','2-0']))
    expect(groups.get('2-0')).toEqual(new Set(['0-0','1-0']))
    expect(groups.has('3-0')).toBe(false)
  })

  test('远景高桩码头要接回岸上的一段普通公路',()=>{
    const blocks=avenue(3)
    blocks['1-0'].berths=[{kind:'pier',level:10,points:[],way:100}]
    const masks=outerStreets(blocks,new Set(['0-0']),new Map())
    expect(masks.get('1-0')).toBe(WHOLE_STREET_BLOCK)
    expect(masks.get('2-0')).toBe(1)
    expect(masks.has('0-0')).toBe(false)
  })

  test('第一帧以前不露出半座长桥，准备完毕后只有一层桥面和接地坡',()=>{
    const blocks=avenue(6)
    const stream=new StreetStream(blocks,bridgeNeighbors(blocks,[street(18,true)]))
    expect(stream.ready).toBe(false)
    const first=stream.update(450,450,true)!
    expect(first.prepare).toBe('0-0')
    expect(first.show).toEqual([])
    expect([...stream.background.values()].every(mask=>mask===0)).toBe(true)
    expect(stream.needsBackdrop('0-0')).toBe(false)
    expect(stream.needsBackdrop('2-0')).toBe(true)
    expect(stream.needsBackdrop('5-0')).toBe(false)
    settle(stream,450,true)
    expect([...stream.visible]).toEqual(['0-0','1-0'])
    expect(stream.background.size).toBe(4)
    for(const [key,mask] of stream.background){
      expect(mask).toBe(WHOLE_STREET_BLOCK)
      expect(stream.visible.has(key)).toBe(false)
      expect(stream.needsBackdrop(key)).toBe(true)
    }
    expect(stream.update(451,450,true)).toBeUndefined()
  })

  test('沿街来回行驶并换画质，装卸中的每条完整道路都能接到下一块',()=>{
    const blocks=avenue(9)
    const stream=new StreetStream(blocks,bridgeNeighbors(blocks,[street(27)]))
    const staged=new Set<string>(),visible=new Set<string>()
    const update=(x:number,low:boolean)=>{
      const step=stream.update(x,450,low)
      if(step){
        for(const key of step.retire)expect(staged.delete(key)||visible.delete(key)).toBe(true)
        if(step.prepare){
          expect(visible.has(step.prepare)||staged.has(step.prepare)).toBe(false)
          staged.add(step.prepare)
        }
        for(const key of step.show){
          expect(staged.delete(key)).toBe(true)
          visible.add(key)
        }
      }
      expect(visible).toEqual(stream.visible)
      for(const key of visible){
        expect(stream.background.has(key)).toBe(false)
        const n=Number(key.split('-')[0])
        for(const i of [n-1,n+1]){
          const other=i+'-0'
          if(!blocks[other] || visible.has(other))continue
          expect(stream.background.get(other)).toBeGreaterThan(0)
        }
      }
    }
    update(450,false)
    update(4920,true)
    for(let i=0;i<220;i++)update(3970+Math.sin(i/67)*3390,i%20<10)
    for(let frame=0;frame<12;frame++)update(540,true)
    expect(stream.ready).toBe(true)
    expect(staged.size).toBe(0)
  })
})
