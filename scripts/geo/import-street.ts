#!/usr/bin/env bun
/**
 * bun scripts/geo/import-street.ts 0901190012240520125036442AR [其他街景 ID ...]
 * bun scripts/geo/import-street.ts --list 清单.txt   每行一个街景 ID
 * 仅供本机游戏使用。保留百度地图公开街景原图，输出完整等距柱状全景。
 * METRO_SOURCE_DIR 指定原件根目录，默认使用主目录下的 MetroGo。
 * 需要 curl 和 ImageMagick 7（含 WebP 编码器），已有原件和成品不覆盖。
 */
import { execFile } from 'node:child_process'
import { constants, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const sourceRoot = process.env.METRO_SOURCE_DIR || join(homedir(), 'MetroGo')
const sources = join(sourceRoot, 'Baidu-Panorama')
const destination = join(import.meta.dir, '../../public/world/street')
const maxBytes = 199_000
const tileSize = 512
// 公开瓦片地址的 z=3 对应街景元数据中的 ImgLevel=2，坐标依次为行、列。
const positions = ['0_0', '0_1', '0_2', '0_3', '1_0', '1_1', '1_2', '1_3']
let nextDownload = 0
let interrupted = false

// 等待在途操作结束，随后由 finally 清理本次任务的临时目录。再次传入同一清单即可续传。
function stopImport() {
  interrupted = true
  process.exitCode = 130
}
process.once('SIGINT', stopImport)
process.once('SIGTERM', stopImport)

async function getTile(id: string, position: string, originalDir: string, workDir: string) {
  const original = join(originalDir, position + '.jpg')
  if (!await Bun.file(original).exists()) {
    // 请求启动间隔至少 250 毫秒，已缓存的瓦片无需等待。
    const now = performance.now()
    const start = Math.max(now, nextDownload)
    nextDownload = start + 250
    if (start > now) await Bun.sleep(Math.ceil(start - now))
    if (interrupted) throw new Error('街景下载已中断')
    const download = join(workDir, position + '.jpg')
    const url = `https://mapsv0.bdimg.com/?qt=pdata&sid=${id}&pos=${position}&z=3`
    const args = ['-q', '-fsS', '--connect-timeout', '8', '--max-time', '30', '--output', download, url]
    try {
      await execute('curl', [...args, '--noproxy', '*'])
    } catch (error) {
      // 只允许在连接失败时启用用户配置的代理。HTTP 错误直接保留。
      const { code, stderr } = error as { code: number, stderr: string }
      const connectionFailed = [7, 28].includes(code) && /refused|connect.*timed out|unreachable|couldn't connect/i.test(stderr)
      if (code !== 6 && !connectionFailed) throw error
      console.warn('直连失败', stderr.trim())
      await execute('/bin/zsh', ['-ic', 'proxylocal >/dev/null && curl "$@"', '--', ...args])
    }
    const header = await Bun.file(download).slice(0, 3).bytes()
    if (header[0] !== 0xff || header[1] !== 0xd8 || header[2] !== 0xff) {
      throw new Error(`${id} ${position} 未收到 JPEG，已停止下载`)
    }
    await copyFile(download, original, constants.COPYFILE_EXCL)
  }
  if (Bun.file(original).size <= maxBytes) return original
  const copy = join(workDir, position + '.webp')
  await writeFile(copy, await encodeWebP([original]), { flag: 'wx' })
  return copy
}

async function encodeWebP(inputs: string[]) {
  for (const target of [192_000, 175_000, 155_000]) {
    const { stdout } = await execute('magick', [
      ...inputs, '-define', 'webp:method=5', '-define', 'webp:target-size=' + target,
      '-define', 'webp:pass=5', 'webp:-',
    ], { encoding: 'buffer' })
    if (stdout.length > 0 && stdout.length <= maxBytes) return stdout
  }
  throw new Error('完整分辨率下未能得到 199000 字节以内的 WebP 文件')
}

function permutations(columns: number[]): number[][] {
  if (columns.length === 1) return [columns]
  return columns.flatMap(first => {
    const remaining = columns.filter(column => column !== first)
    return permutations(remaining).map(rest => [first, ...rest])
  })
}

// 测量成品相邻像素的亮度差。整行比较可避免地平线上某一段明暗突变造成误判。
async function checkPanorama(fileName: string) {
  if (Bun.file(fileName).size > maxBytes) throw new Error(`${fileName} 超过 199000 字节`)
  const { stdout } = await execute('magick', [fileName, '-format', '%m %wx%h', 'info:'])
  if (stdout !== 'WEBP 2048x1024') throw new Error(`${fileName} 不是 2048×1024 的 WebP 全景图`)
  const { stdout: pixels } = await execute('magick', [fileName, '-depth', '8', 'gray:-'], {
    encoding: 'buffer', maxBuffer: 3_000_000,
  })
  const width = tileSize * 4
  const columns = [0, 1, 2, 3]
  for (const seam of ['上行', '下行', '行间']) {
    const vertical = seam === '行间'
    const rowStart = seam === '下行' ? width * tileSize : 0
    const costs = columns.map(left => columns.map(right => {
      let sum = 0
      for (let i = 0; i < tileSize; i++) {
        const end = vertical ? (tileSize - 1) * width + i : i * width + tileSize - 1
        const start = vertical ? tileSize * width + i : i * width
        const a = pixels[rowStart + left * tileSize + end]
        const b = pixels[rowStart + right * tileSize + start]
        sum += Math.abs(a - b)
      }
      return sum
    }))
    // 左右闭合时固定首列以排除循环平移。行间比较时，允许下行四列任意重排。
    const orders = vertical ? permutations(columns) : permutations([1, 2, 3]).map(rest => [0, ...rest])
    const totals = orders.map(order => {
      let sum = 0
      for (const i of columns) {
        sum += vertical ? costs[i][order[i]] : costs[order[i]][order[(i + 1) % 4]]
      }
      return sum
    })
    if (totals[0] >= Math.min(...totals.slice(1))) throw new Error(`${fileName} 的${seam}接缝需要检查`)
  }
}

async function importStreet(id: string) {
  const output = join(destination, id + '.webp')
  if (await Bun.file(output).exists()) {
    await checkPanorama(output)
    console.log(id, '已有成品，复核通过')
    return
  }
  const originalDir = join(sources, id, 'z3')
  await mkdir(originalDir, { recursive: true })
  const workDir = await mkdtemp(join(tmpdir(), 'metro-street-'))
  try {
    const tiles: string[] = []
    // 每批等待两项都完成，避免下载仍在进行时清理临时目录。
    for (let i = 0; i < positions.length; i += 2) {
      if (interrupted) return
      const pair = positions.slice(i, i + 2).map(position => getTile(id, position, originalDir, workDir))
      for (const item of await Promise.allSettled(pair)) {
        if (item.status === 'rejected') throw item.reason
        tiles.push(item.value)
      }
    }
    if (interrupted) return
    const { stdout: sizes } = await execute('magick', ['identify', '-format', '%wx%h\n', ...tiles])
    if (sizes.trim().split('\n').some(size => size !== '512x512')) throw new Error('街景瓦片的尺寸不正确')
    const webp = await encodeWebP([
      '(', ...tiles.slice(0, 4), '+append', ')',
      '(', ...tiles.slice(4), '+append', ')', '-append',
    ])
    const preview = join(workDir, 'panorama.webp')
    await writeFile(preview, webp, { flag: 'wx' })
    await checkPanorama(preview)
    await copyFile(preview, output, constants.COPYFILE_EXCL)
    console.log(id, webp.length, '字节，接缝检查通过')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

let entries = Bun.argv.slice(2)
if (entries[0] === '--list') {
  if (entries.length !== 2) throw new Error('请在 --list 后提供一份清单文件')
  const contents = await Bun.file(entries[1]).text()
  entries = contents.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}
const ids = new Set(entries)
if (!ids.size || [...ids].some(id => !/^[a-zA-Z0-9]{20,40}$/.test(id))) {
  throw new Error('请传入一个或多个百度街景 ID')
}
await mkdir(destination, { recursive: true })
for (const id of ids) {
  if (interrupted) break
  await importStreet(id)
}
