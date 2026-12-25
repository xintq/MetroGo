#!/usr/bin/env bun
/** 验证游戏入口、暂停页的固定标志和驾驶台的运营商图标。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'

const site = new URL(process.env.METRO_ENDPOINT ?? 'http://127.0.0.1:5188/')
const icon = '/brand/departure.svg'
const logo = '/brand/metrogo-departure.svg'
const browser = await chromium.launch({ channel: 'chrome', headless: true })

try {
  const game = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors: string[] = []
  game.on('pageerror', error => errors.push(error.message))
  game.on('response', response => {
    if (response.status() < 400) return
    const url = new URL(response.url())
    if (response.status() === 404 && url.origin === site.origin && /^\/(audio|rides)\//.test(url.pathname)) {
      return
    }
    errors.push(response.status() + ' ' + url.href)
  })

  await game.goto(site.href, { waitUntil: 'domcontentloaded' })
  await game.waitForSelector('#game[data-rendered]', { timeout: 45000 })
  assert((await game.title()).includes('地铁出发！ MetroGo!'))
  assert.equal(await game.locator('link[rel=icon]').getAttribute('href'), icon)
  for (const resource of [icon, logo]) {
    const response = await game.request.get(new URL(resource, site).href)
    assert.equal(response.status(), 200, resource)
    const source = await Bun.file('public' + resource).bytes()
    assert((await response.body()).equals(source), resource + ' 与源文件不符')
  }
  const operator = game.locator('#operator-mark')
  const original = await operator.getAttribute('src')
  assert(original && !original.includes('/brand/'))

  await game.keyboard.press('p')
  const mark = game.locator('dialog[open] .game-logo')
  await mark.waitFor()
  assert(!await mark.evaluate(element => element.closest('a, [role="link"]') !== null))
  for (const selector of ['#scene-setup .game-logo', 'dialog[open] .game-logo']) {
    const background = await game.locator(selector).evaluate(element => getComputedStyle(element).backgroundImage)
    assert(background.includes(new URL(logo, site).href), selector + ' 未使用迎面出发标志')
  }

  for (const [width, height] of [[1280, 800], [390, 844], [320, 568], [568, 320]]) {
    await game.setViewportSize({ width, height })
    const [title, symbol, close] = await game.locator('dialog[open] header').evaluate(header =>
      [...header.children].map(element => element.getBoundingClientRect().toJSON()))
    assert(symbol.width > 0 && symbol.height > 0, '标志不可见 ' + width)
    assert(title.left >= 0 && close.right <= width, '暂停页标题栏超宽 ' + width)
    assert(title.right <= symbol.left && symbol.right <= close.left, '暂停页标志与其他元素重叠 ' + width)
  }

  await game.keyboard.press('p')
  await game.locator('dialog').waitFor({ state: 'hidden' })
  assert.equal(await operator.getAttribute('src'), original)
  assert.deepEqual(errors, [])
  console.log('迎面出发图标、组合标志、运营商图标、四种窗口布局与恢复行车检查通过。')
} finally {
  await browser.close()
}
