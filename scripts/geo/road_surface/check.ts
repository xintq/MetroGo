#!/usr/bin/env bun
/** 只读已发布的地图。分进程运行各阶段，让大块网格内存在下一阶段前释放。 */
import { mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { Line } from '../../../src/game/network'

const project = resolve(import.meta.dir, '../../..')
const [mode, target, ...requested] = Bun.argv.slice(2)
const stations = mode === 'stations'
const usage = stations
  ? 'bun run check:station-road-mesh <新输出目录>'
  : 'bun run check:streets <新输出目录> [线路编号 …]'

async function newDirectory(destination: string, inputs: string[]) {
  const absolute = resolve(destination)
  const parent = await realpath(dirname(absolute))
  const output = join(parent, basename(absolute))
  for (const dir of [join(project, 'public'), join(project, 'dist'), ...inputs]) {
    const location = await realpath(dir).catch(() => resolve(dir))
    if (output === location || output.startsWith(location + sep)) {
      throw new Error('输出目录必须位于发布目录和输入数据目录之外')
    }
  }
  // 原子创建，已存在的文件、目录和悬空链接均不允许覆盖。
  try {
    await mkdir(output)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('输出必须是尚不存在的新目录')
    throw error
  }
  return output
}

async function selectLines(api: string, scenes: string, plans: string) {
  const network: Line[] = await Bun.file(join(api, 'network.json')).json()
  const outdoor = network.filter(line => line.stations.some(station => station.type !== 'tunnel')).map(line => line.id)
  const lines = requested.length ? requested : outdoor.sort()
  if (!lines.length) throw new Error('未找到露天线路')
  if (new Set(lines).size !== lines.length) throw new Error('请勿重复指定线路')
  for (const id of lines) {
    if (!/^(cq|sy|qd|dl)[a-z0-9]+$/.test(id) || !outdoor.includes(id) || !Bun.file(join(scenes, id + '.gz')).size ||
        !Bun.file(join(plans, id + '.gz')).size) throw new Error('找不到露天线路或铺装 ' + id)
  }
  if (!requested.length) {
    for (const file of new Bun.Glob('*.gz').scanSync(scenes)) {
      if (!lines.includes(file.slice(0, -3))) throw new Error('线路表未收录的露天场景 ' + file)
    }
  }
  return lines
}

async function main() {
  if (mode !== 'streets' && !stations) throw new Error('请指定 streets 或 stations')
  if (target === '--help' || target === '-h') {
    console.log(usage)
    return
  }
  if (!target || target.startsWith('-') || (stations && requested.length)) throw new Error(usage)
  const api = resolve(process.env.METRO_DIR || join(project, 'public/api'))
  const scenes = join(api, 'scenes')
  const plans = join(api, 'paving')
  const places = join(api, 'places')
  const lines = stations ? [] : await selectLines(api, scenes, plans)
  const layers = ['parks', 'woodland', 'tram-verges'].map(name => join(api, name))
  const output = await newDirectory(target, [api, scenes, plans, places, ...layers])
  const env = {
    ...process.env, METRO_DIR: api, METRO_SCENES_IN: scenes, METRO_AREA_DIR: places, METRO_PAVING: plans
  }

  async function run(script: string, ...args: string[]) {
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, script + '.ts'), ...args], {
      cwd: project, env, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit'
    })
    if (await child.exited !== 0) throw new Error(script + ' 检查失败，已生成的数据保留在 ' + output)
  }

  if (stations) {
    await run('end-checks', api, places, join(output, 'end-checks'))
    await run('station-verify', api, output)
    for (const name of ['station-streets', 'plazas', 'station-viaducts', 'buildings']) {
      await run('../../check-' + name)
    }
    console.log('站区报告保存在', join(output, 'summary'))
    return
  }

  const source = join(output, 'source')
  const drawn = join(output, 'drawn')
  const low = join(output, 'low')
  const distant = join(output, 'distant')
  const checks = join(output, 'checks')
  for (const dir of [source, drawn, checks, low]) await mkdir(dir)

  for (const layer of ['corridors', 'structures', 'tunnel-sections']) await run(layer, source, ...lines)
  const chongqing = lines.filter(id => id.startsWith('cq'))
  if (chongqing.length) await run('../../check-tree-clearance', '--paving', plans, ...chongqing)
  for (const layer of ['rendered', 'substructure', 'lanes']) await run(layer, plans, drawn, ...lines)
  const trams = lines.filter(id => id === 'dl201' || id === 'dl202')
  if (trams.length) {
    await run('terminal-draw', plans, drawn, join(project, 'src/world/tram-terminals.json'), ...trams)
    await run('terminal-checks', api, output, plans, ...trams)
  }
  await run('kerb-ends', plans, '--verify', ...lines)
  await run('divider-checks', api, plans, join(output, 'dividers.json'), ...lines)
  await run('edge-fade', plans, '--verify', ...lines)
  await run('portal-checks', source, drawn, plans, join(output, 'portal-checks'), ...lines)
  await run('end-checks', api, plans, join(output, 'end-checks'), ...lines, '--drawn', drawn)
  await run('verify', api, source, plans, drawn, checks, ...lines)
  await run('rail-members', drawn, ...lines)
  await run('member-checks', drawn, join(output, 'members'), ...lines)
  await run('body-checks', plans, drawn, join(output, 'bodies'), ...lines)
  await run('../../check-street-distance', '--walls=' + distant, ...lines)
  await run('distant-walls', drawn, distant, join(output, 'distant-walls.json'))
  await run('rendered', plans, low, '--low', ...lines)
  await run('low-detail', output, low, join(output, 'low-detail.json'))
  console.log('行车公路报告保存在', output)
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
