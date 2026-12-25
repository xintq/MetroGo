// 在项目根目录执行 bun scripts/geo/bake-facades.ts [新输出目录]，需要本机安装 Chrome。
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const destination = Bun.argv[2] ?? 'public/world/facades'
const bundle = await Bun.build({
  entrypoints: ['facades.ts'],
  target: 'browser',
  format: 'iife',
  files: {
    'facades.ts': `
      import { Materials } from './src/world/primitives'
      import { bakeFacadeSource } from './src/world/textures'

      const materials = new Materials()
      window.drawFacade = (variant, night) => bakeFacadeSource(materials, variant, night).map.image
    `,
  },
})

declare global {
  interface Window {
    drawFacade(variant: number, night: boolean): HTMLCanvasElement
  }
}

const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-gpu'] })
try {
  const page = await browser.newPage({ offline: true })
  await page.addScriptTag({ content: await bundle.outputs[0].text() })
  const results = new Map<string, Buffer>()
  for (const period of ['day', 'night']) {
    // 编号 12 使用独立实景照片。
    for (let variant = 0; variant < 12; variant++) {
      const fileName = `${period}-${variant}.webp`
      const webp = await page.evaluate(({ variant, night }) => {
        const canvas = window.drawFacade(variant, night)
        if (canvas.width !== 576 || canvas.height !== 768) {
          throw new Error('立面画布尺寸错误')
        }
        return canvas.toDataURL('image/webp', 1)
      }, { variant, night: period === 'night' })
      const data = Buffer.from(webp.split(',')[1], 'base64')
      if (data.toString('ascii', 8, 12) !== 'WEBP' || !data.includes('VP8L') || data.length > 199000) {
        throw new Error(`${fileName} 未能生成符合大小要求的无损 WebP`)
      }
      results.set(fileName, data)
    }
  }

  await mkdir(destination, { recursive: true })
  for (const [fileName, data] of results) {
    await writeFile(join(destination, fileName), data, { flag: 'wx' })
    console.log(`${fileName}  ${data.length} 字节`)
  }
} finally {
  await browser.close()
}
