#!/usr/bin/env bun
/** 用车头图标和字标母版生成「迎面出发」中英标志。 */
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'

const directory = resolve(import.meta.dir, '../../public/brand')

// 仅处理本项目固定画板的路径母版，保留其渐变、分组和坐标变换。
function artwork(svg: string, viewBox: string) {
  assert(svg.includes(`viewBox="${viewBox}"`))
  const content = svg.match(/<svg\b[^>]*>([\s\S]*)<\/svg>/)?.[1]
  assert(content && !/<(image|text|script|foreignObject)\b|\bhref\s*=|@import|url\(\s*[^#]/i.test(content))
  return content.replace(/<(title|desc)\b[^>]*>[\s\S]*?<\/\1>/g, '').trim()
}

const symbol = await Bun.file(resolve(directory, 'departure.svg')).text()
const words = await Bun.file(resolve(import.meta.dir, 'wordmark.svg')).text()
const description = symbol.match(/<desc\b[^>]*>([^<]+)<\/desc>/)?.[1]
assert(description)
const combined = `<svg xmlns="http://www.w3.org/2000/svg" width="1728" height="512" viewBox="0 0 432 128" role="img" aria-labelledby="departure-name departure-about">
  <title id="departure-name">地铁出发！ MetroGo! · 迎面出发</title>
  <desc id="departure-about">${description}右侧是「地铁出发！」和「MetroGo!」两行字标。</desc>
  <g id="departure-symbol">
    ${artwork(symbol, '0 0 128 128')}
  </g>
  <g id="departure-lettering" transform="translate(136 0)">
    ${artwork(words, '0 0 292 128')}
  </g>
</svg>
`
const target = Bun.file(resolve(directory, 'metrogo-departure.svg'))
if (!await target.exists() || await target.text() !== combined) {
  await Bun.write(target, combined)
}
console.log('已生成「迎面出发」中英标志。')
