/** 浏览器只向同源 Web 服务器读取线网和广播索引，命令行测试读同一份数据。 */
export async function dataset<T>(name:'network'|'announcements'|'tracks'|'places'|'rides'|'door-sources'):Promise<T> {
  const resource=`/api/${name}.json`
  if(typeof document==='undefined') {
    const moduleName='node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ moduleName)
    // 离线复核时，线路、站型和场景必须来自同一个待发布的地图包。
    if(process.env.METRO_DIR) {
      return JSON.parse(await readFile(`${process.env.METRO_DIR}/${name}.json`,'utf-8'))
    }
    const directory=new URL(/* @vite-ignore */ '../../public/',import.meta.url)
    return JSON.parse(await readFile(new URL(resource.slice(1),directory),'utf-8'))
  }
  const response=await fetch(resource,{cache:'no-cache'})
  if(!response.ok) throw new Error(`本地数据加载失败 ${resource} (HTTP ${response.status})`)
  return response.json()
}
