import {describe,expect,test} from 'bun:test'
import type {Road} from '../src/world/roads'
import {fadeContacts,pavedSection} from '../scripts/geo/road_surface/fade-contacts'
import {laneSettings,roadPose} from '../src/world/road-flow'
import {bankGuardEnds,streetSection} from '../src/world/roads'
import {LEFT_BANK,ON_BRIDGE,REPLACED,RIGHT_BANK} from '../src/world/road-plan'

function strip(from:number,to:number,z:number,outside:number,y=5):Road {
  const length=Math.abs(to-from)
  return {
    name:'滨海路',ref:'G228',lanes:3,rank:3,one:true,width:10,bridge:false,speed:60,dirt:false,
    street:{outside,flags:new Uint8Array(2)},
    points:[
      from*100,y*100,z*100,0,0,
      (from+to)*50,y*100,z*100,length*50,0,
      to*100,y*100,z*100,length*100,0,
    ],
  }
}

describe('地图外缘道路接合',()=>{
  test('护栏仅在本侧连续路堤落地时收坡，换地块、跨桥和路口不下沉',()=>{
    const piece=strip(0,30,0,0)
    piece.points=Array.from({length:7},(_,i)=>[500*i,450,0,500*i,0]).flat()
    const flags=piece.street!.flags=new Uint8Array([0,LEFT_BANK,LEFT_BANK|RIGHT_BANK,LEFT_BANK,0,0,0])
    const ends=(sign:number)=>[1,2,3,4,5,6].map(i=>bankGuardEnds(piece,i,sign))
    expect(ends(-1)).toEqual([0,1,0,2,0,0])
    expect(ends(1)).toEqual([0,0,0,0,0,0])
    flags[0]=ON_BRIDGE
    flags[4]=REPLACED
    expect(ends(-1)).toEqual([0,0,0,0,0,0])
  })

  test('收窄内侧后，外路缘留在原位，车流中心和铺装中心一致',()=>{
    const east=strip(0,200,0,1)
    const west=strip(200,0,-7.5,2)
    for(const road of [east,west]){
      road.street!.trim=new Map([[0,[1.43,0]],[1,[1.43,0]],[2,[1.43,0]]])
      const current=pavedSection(road,1)
      const old=streetSection(road,1)
      const outer=current.z+current.rightZ*current.half
      expect(outer).toBeCloseTo(old.z+old.rightZ*old.half,8)
      const positions=Array.from({length:3},(_,lane)=>roadPose(road,100,laneSettings(0,road,lane).offset))
      expect(positions[1].z).toBeCloseTo(current.z,8)
      expect(Math.abs(positions[0].z-positions[2].z)).toBeCloseTo(current.half*4/3,8)
    }
    const first=pavedSection(east,1),second=pavedSection(west,1)
    expect(first.z-second.z-first.half-second.half).toBeCloseTo(.36,8)
    expect(fadeContacts([east,west]).exits.map(end=>end.opposite)).toEqual([1,0])
  })

  test('双向三车道在同一横断面淡出，不在更长一侧多留半幅',()=>{
    const east=strip(0,200,0,1)
    const west=strip(200,27,-13,2)
    const fade=fadeContacts([east,west])
    expect(fade.exits.map(end=>end.opposite)).toEqual([1,0])
    expect(fade.level(0,19)).toBe(0)
    for(let x=27;x<=91;x+=2){
      expect(fade.level(0,x)).toBeCloseTo(fade.level(1,200-x),8)
    }
    expect(fade.level(0,83)).toBe(1)
    expect(fade.onSurface(19,5,0,58)).toBe(0)
    expect(fade.onSurface(100,5,0,255)).toBe(255)
  })

  test('平面相同的异层桥、路名不同的辅路和顺向车道不能配成双幅',()=>{
    const east=strip(0,200,0,1)
    for(const other of [
      strip(200,27,-13,2,11),
      {...strip(200,27,-13,2),bridge:true},
      {...strip(200,27,-13,2),name:'小区支路'},
      strip(-173,27,-13,2),
    ]){
      const fade=fadeContacts([east,other])
      expect(fade.exits.every(end=>end.opposite===undefined)).toBe(true)
      expect(fade.level(0,27)).toBeCloseTo(27/83,8)
    }
  })

  test('接到横街的车道保持路口实色，另一层道路和横街以外的路端仍渐隐',()=>{
    const main=strip(0,200,0,0)
    function aisle(x:number,y:number,z:number){
      const lane=strip(0,40,0,2,y)
      lane.points=[x*100,y*100,(z-40)*100,0,0,x*100,y*100,z*100,4000,0]
      return lane
    }
    const entering=fadeContacts([main,aisle(100,5,0)])
    expect(entering.exits[0].attached).toBe(0)
    expect(entering.level(1,40)).toBe(1)
    expect(entering.onSurface(100,5,0,0)).toBe(255)
    for(const side of [aisle(100,11,0),aisle(201,5,0),aisle(100,5,-8)]){
      const isolated=fadeContacts([main,side])
      expect(isolated.exits[0].attached).toBeUndefined()
      expect(isolated.level(1,40)).toBe(0)
    }
  })

  test('跨编号连续淡出的路段保留原始里程，不在下一段重新计距',()=>{
    const start=strip(0,24,0,1)
    start.street!.fadeRange=[15,83]
    const fade=fadeContacts([start])
    expect(fade.level(0,12)).toBeCloseTo(27/83,8)
    expect(fade.level(0,24)).toBeCloseTo(39/83,8)
  })
})
