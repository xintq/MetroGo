import { describe, expect, test } from 'bun:test'
import { Simulation } from '../scripts/simulation'
import { Fleet } from '../src/game/fleet'
import { placeKey } from '../src/game/network'
import type { UpdatePacket } from '../src/game/protocol'
import { DWELL_SECONDS } from '../src/game/train'

describe('驾驶足迹同步',()=>{
  test('新客户端只在接入、首次停站和指令回执中接收足迹',()=>{
    const packets:UpdatePacket[]=[]
    const sim=new Simulation(raw=>packets.push(JSON.parse(raw)))
    const fleet=new Fleet()
    const train=fleet.active
    const origin=placeKey(train.line,train.current.name)
    const next=placeKey(train.line,train.next.name)
    fleet.visited.add(origin)
    Object.assign(train.state,{
      current:1,position:train.next.distance,phase:'arrived',
      door:1,opening:true,dwell:DWELL_SECONDS-.1,
    })
    sim.receive(JSON.stringify({seq:1,type:'join',saved:fleet.serialize(),paused:false,visitedOnChange:true}),0)
    expect(packets[0].visited).toEqual([origin])
    sim.pump(40)
    expect(packets[1]).not.toHaveProperty('visited')
    sim.pump(140)
    expect(packets[2].visited).toEqual([origin,next])
    expect(packets[2].events).toContainEqual([train.state.id,'board'])
    sim.pump(180)
    expect(packets[3]).not.toHaveProperty('visited')

    // 新指令可能使浏览器跳过前一序号的停站快照。
    sim.receive(JSON.stringify({seq:2,type:'preferences',options:fleet.options,paused:true}),200)
    expect(packets[4].visited).toEqual([origin,next])
    expect(sim.running).toBeFalse()
    sim.pump(250)
    expect(packets).toHaveLength(5)
    sim.receive(JSON.stringify({seq:3,type:'join',saved:new Fleet().serialize(),paused:false,visitedOnChange:true}),300)
    expect(packets[5].visited).toEqual([])
    expect(sim.running).toBeTrue()
  })

  test('旧客户端的每个快照都带有完整足迹',()=>{
    const fleet=new Fleet()
    fleet.visited.add('cq-朝天门')
    const packets:UpdatePacket[]=[]
    const sim=new Simulation(raw=>packets.push(JSON.parse(raw)))
    sim.receive(JSON.stringify({seq:1,type:'join',saved:fleet.serialize(),paused:false}),0)
    sim.pump(32)
    expect(packets.map(packet=>packet.visited)).toEqual([['cq-朝天门'],['cq-朝天门']])
  })
})
