/** 与 rendered.ts 及 rendered.py 一致的二进制布局。只读显卡实际使用的沥青三角网。
 * 路肩、侧墙、桥梁、附属结构不能给悬空车轮提供支撑。 */
export async function pavementFaces(file:string){
  const data=await Bun.file(file).arrayBuffer()
  const ints=new Uint32Array(data)
  const surfaces:{points:Float32Array;indices:Uint32Array}[]=[]
  let index=0
  while(index<ints.length){
    const type=ints[index],points=ints[index+2],size=ints[index+3]
    const first=index+4
    const triangles=first+(type<2?3:16)*points
    index=triangles+3*size
    if(type!==0)continue
    surfaces.push({points:new Float32Array(data,4*first,3*points),indices:ints.subarray(triangles,index)})
  }
  if(index!==ints.length || !surfaces.length)throw Error('路面索引不完整 '+file)
  return surfaces
}
