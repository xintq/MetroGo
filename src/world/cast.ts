/** 四城共用的虚构中国通勤人物。按角色绑定网格与已配准的面部，服装和发片可共用。
 * 前 21 个位置沿用原来的班次顺序，换装和上下车均保持同一人物。
 */
interface Character {
  model:string
  name:string
  age:number
  crew?:boolean
  wardrobe?:string
  hair?:string
  face?:'school'
  frames?:number
}

export const cast:readonly Character[]=[
  {model:'Female_Adult_04',name:'孙静',age:36,crew:true,hair:'Female_Adult_04-hair'},
  {model:'Male_Adult_01',name:'刘海峰',age:34,crew:true},
  {model:'Female_Adult_01',name:'马晓雨',age:26,crew:true,hair:'Female_Adult_01-hair'},
  {model:'Male_Adult_08',name:'蒋师傅',age:46},
  {model:'Female_Adult_07',name:'赵岚',age:44},
  {model:'Male_Adult_05',name:'徐宁',age:25},
  {model:'Female_Adult_02',name:'唐婧',age:35},
  {model:'Male_Chen',name:'陈建华',age:38,crew:true,hair:'Male_Adult_08-opacity'},
  {model:'Female_Adult_11',name:'郑奶奶',age:68},
  {model:'Male_Adult_11',name:'杜爷爷',age:72},
  {model:'Female_Child_01',name:'彤彤',age:9},
  {model:'Male_Child_01',name:'乐乐',age:10},
  {model:'Female_Adult_08',name:'许悦',age:24},
  {model:'Female_Adult_03',name:'夏清',age:29},
  {model:'Male_Adult_09',name:'吴航',age:34},
  {model:'Male_Adult_02',name:'齐明远',age:48},
  {model:'Female_Child_02',name:'小禾',age:11,face:'school'},
  {model:'Male_Child_02',name:'睿睿',age:10},
  {model:'Female_Adult_05',name:'冯丽',age:42},
  {model:'Male_Adult_03',name:'何伯伯',age:67},
  {model:'Female_Adult_09',name:'程阿姨',age:63},
  {model:'Male_Lin',name:'林浩',age:23,wardrobe:'Male_Adult_01',frames:0x434047},
  {model:'Female_Han',name:'韩雪晴',age:32,wardrobe:'Female_Adult_08'},
  {model:'Female_Zhou',name:'周老师',age:46,wardrobe:'Female_Adult_02',frames:0x724239},
  {model:'Male_Gao',name:'高伯伯',age:63,wardrobe:'Male_Adult_11',frames:0x595951},
  {model:'Female_Deng',name:'邓奶奶',age:76,wardrobe:'Female_Adult_11'},
]

export const models=cast.map(actor=>actor.model)
export const isChild=(index:number)=>cast[index].age<18
export const isSenior=(index:number)=>cast[index].age>=60
export const isMale=(index:number)=>cast[index].model.startsWith('Male_')

/** 仅允许使用本地角色表中的材质。原始头部只是制作参考，不参与运行时加载。 */
export function characterTexture(index:number,part:string){
  const actor=cast[index]
  const outfit=actor.wardrobe??actor.model
  switch(part){
    case 'head': return `${actor.model}-${actor.face??'cn'}.webp`
    case 'body': return `${outfit}-body.webp`
    case 'opacity': return (actor.hair??outfit+'-opacity')+'.webp'
    default: throw Error('未登记的人物材质 '+actor.model+' '+part)
  }
}
