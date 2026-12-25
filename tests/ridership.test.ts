import {describe,expect,test} from 'bun:test'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {SkinnedMesh} from 'three'
import {Fleet} from '../src/game/fleet.ts'
import {fullTrip,itinerary,lines} from '../src/game/network.ts'
import {models,isChild,isSenior,planPassengers,platformRoster,seats} from '../src/world/ridership.ts'
import {cast,characterTexture} from '../src/world/cast.ts'
import {randomSeed} from '../src/world/primitives.ts'
import {driverModels} from '../src/world/driver.ts'
import {routeTrace} from '../src/ui/trip-map.ts'

describe('车厢人员与路线小图',()=>{
  test('每一方向始发有老少，后续分站换人，车内没有相同人物，终点清客',()=>{
    for(const line of lines)for(const reverse of [false,true]){
      const trip=fullTrip(line.id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const stops=itinerary(trip)
      const records=planPassengers(stops,60028+trip.to)
      const cohort=new Set<number>()
      for(const [i,group] of records.entries()){
        if(i>0)expect(group.before).toBe(records[i-1].after)
        if(i===records.length-1){
          expect(group.after.every(p=>!p)).toBe(true)
          continue
        }
        const present=group.after.flatMap(p=>p?[p.model]:[])
        expect(present.length).toBeGreaterThanOrEqual(8)
        expect(new Set(present).size).toBe(present.length)
        expect(present.some(isChild)).toBe(true)
        expect(present.some(isSenior)).toBe(true)
        const doors=new Set<number>()
        for(const [k,person] of group.after.entries()){
          if(person)cohort.add(person.seed)
          if(person!==group.before[k]){
            expect(doors.has(seats[k].door)).toBeFalse()
            doors.add(seats[k].door)
          }
        }
        if(i>0)expect(doors.size).toBeGreaterThanOrEqual(2)
      }
      expect(cohort.size).toBeGreaterThan(15)
    }
  })
  test('选线、折返产生新乘客，存档保留班次，越站不替换角色和衣着',()=>{
    const f=new Fleet()
    f.assign({...fullTrip('dl12'),skip:[1,3,5]})
    const t=f.active
    const plan=planPassengers(t.stops,t.crowdSeed)
    const snapshot=Fleet.restore(f.serialize()).active
    expect(planPassengers(snapshot.stops,snapshot.crowdSeed)).toEqual(plan)
    for(const i of [1,3,5])expect(plan[i].before).toBe(plan[i].after)
    t.state.phase='complete'
    t.reverse()
    expect(t.crowdSeed).not.toBe(snapshot.crowdSeed)
    expect(planPassengers(t.stops,t.crowdSeed)[0]).not.toEqual(plan[0])
    f.assign(fullTrip('dl12'))
    expect(f.active.crowdSeed).not.toBe(t.crowdSeed)
  })
  test('候车乘客、同行长辈和学生、排队上车的乘客不重样，司机来自同一角色表',()=>{
    expect(new Set(cast.map(c=>c.name)).size).toBe(cast.length)
    expect(driverModels).toHaveLength(4)
    expect(driverModels.every(i=>!isChild(i) && !isSenior(i))).toBe(true)
    expect(models).not.toContain('Male_Adult_12')
    const seen=new Set<number>()
    for(let seed=10;seed<=200;seed++){
      const count=seed%6
      const {families,visible}=platformRoster(count,randomSeed(seed))
      const waiting=[...visible.slice(0,12),...families]
      for(let door=0;door<count;door++){
        const offset=12+door*2
        expect(visible[offset]).not.toBe(visible[offset+1])
        waiting.push(visible[offset+1])
      }
      expect(families.map(isSenior)).toEqual([true,false,true,false])
      expect(families.map(isChild)).toEqual([false,true,false,true])
      expect(new Set(waiting).size).toBe(waiting.length)
      for(const i of [...visible,...families]){
        if(!cast[i])throw Error('人物未登记 '+i)
        seen.add(i)
      }
    }
    expect(seen.size).toBe(cast.length)
  })

  test('所有出场模型能解码，均有坐站走动作，面部使用已配准的角色贴图',async()=>{
    const loader=new GLTFLoader()
    const base=(name:string)=>Bun.file(new URL('../public/world/people/'+name,import.meta.url))
    expect(await base('Female_Adult_10.glb').exists()).toBeFalse()
    expect(new Set(models).size).toBe(models.length)
    expect(models.length).toBeGreaterThanOrEqual(26)
    const faces=new Set<string>()
    for(const [index,name] of models.entries()){
      const actor=await loader.parseAsync(await base(name+'.glb').arrayBuffer(),'')
      const clips=actor.animations.map(c=>c.name)
      expect(clips).toContain('Walk')
      expect(clips).toContain('Sit')
      expect(clips).toContain('Stand')
      const assets=new Set<string>()
      actor.scene.traverse(n=>{
        if(!(n instanceof SkinnedMesh))return
        const part=n.material.name.split('.')[0]
        if(part==='collar')return
        if(part==='eyewear'){
          expect(cast[index].frames).toBeDefined()
          return
        }
        const file=characterTexture(index,part)
        if(part==='head'){
          expect(file).toMatch(/-(cn|school)\.webp$/)
          faces.add(file)
        }
        expect(file).not.toContain('Male_Adult_12')
        assets.add(file)
        expect(n.skeleton.bones.length).toBeGreaterThan(30)
      })
      for(const file of assets)expect(await base(file).exists()).toBeTrue()
    }
    expect(faces.size).toBe(models.length)
  })
  test('小图按站序保留全部站点，正反向与越站的初末位置一致',()=>{
    const f=new Fleet()
    for(const line of lines)for(const reverse of [false,true]){
      const trip=fullTrip(line.id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      trip.skip=[2]
      f.assign(trip)
      const {points,stops}=routeTrace(f.active)
      expect(stops.length).toBe(line.stations.length)
      expect(points[0]).toBe(stops[0])
      expect(points.at(-1)).toBe(stops.at(-1))
      expect(stops.every((p,i)=>Number.isFinite(p.x+p.y+p.along) && p.at===f.active.stops[i].distance && (i===0||p.along>stops[i-1].along))).toBeTrue()
    }
  })
})
