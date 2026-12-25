import { existsSync } from 'node:fs'
import { defineConfig } from 'vite'
import { WebSocketServer } from 'ws'
import { Simulation } from './scripts/simulation.ts'

const hasRecorder = existsSync('recorder.html')

export default defineConfig({
  define: {
    'import.meta.env.HAS_RECORDER': JSON.stringify(hasRecorder),
  },
  plugins:[{
    name:'metro-simulation',
    configureServer(server){
      const hub=new WebSocketServer({noServer:true})
      server.httpServer?.on('upgrade',(req,socket,head)=>{
        if(req.url!=='/simulation') return
        hub.handleUpgrade(req,socket,head,connection=>{
          const simulation=new Simulation(message=>connection.send(message))
          const timer=setInterval(()=>simulation.pump(),16)
          connection.on('message',data=>{
            try { simulation.receive(data.toString()) }
            catch {connection.close(1003)}
          })
          connection.on('close',()=>clearInterval(timer))
        })
      })
      server.httpServer?.on('close',()=>hub.close())
    },
  }],
  build:{
    emptyOutDir:false,
    copyPublicDir:false,
    // 渲染器、贴图和建筑放样只依赖 Three.js，单独缓存。
    chunkSizeWarningLimit:650,
    rolldownOptions:{
      input: hasRecorder ? { index: 'index.html', recorder: 'recorder.html' } : { index: 'index.html' },
      output:{
        codeSplitting:{
          groups:[
            {name:'graphics',test:/node_modules\/three\/build\/three\.(module|core)|src\/world\/(?:terrain-grid|street-projection|building-plots|transport-hall|roof-courts|primitives|photo-loader)\.ts$/},
            // 街道规划、桥梁柱位和行人路径独立缓存，修改驾驶控制无需重新下载整套数据。
            {name:'street-plans',test:/src\/world\/(?:(?:tram-[\w-]+|road-overpasses)\.json|(?:roads|traffic|vehicles|road-(?:plan|flow|contact|overpasses)|station-roads|street-(?:junctions|union|grounds|access|cover)|tram-(?:island|avenue|paving|terminals|rails)|vehicle-layout|slope-wall|portal-fill)\.ts)$/},
          ],
        },
      },
    },
  },
})
