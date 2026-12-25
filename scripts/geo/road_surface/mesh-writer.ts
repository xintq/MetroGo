import {writeFile} from 'node:fs/promises'

/** 放置标志和开出人行通道后会重复导出同一条线路。Bun 的文件流会保留旧文件较长的尾部。 */
export async function meshWriter(filename:string){
  await writeFile(filename,'')
  return Bun.file(filename).writer()
}
