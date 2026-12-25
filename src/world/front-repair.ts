import * as T from 'three'
import { frontLayouts } from './front-layout'

/** 静止雨刷伸到车漆上的部分，沿同一张实拍图的相邻车漆或对称侧取样。
 * 坐标从左上起算。取样与色带平行，分别保持灯具边缘、窗框下沿及检修盖缝。
 */
interface Transfer {
  area:[number,number,number,number]
  from:'mirror'|[number,number,number,number]
  skew?:number
  fade?:number
}
const repairs:Record<string,Transfer[]>={
  dl2:[{area:[233,570,355,704],from:'mirror',skew:.71,fade:.16}],
  dl3:[{area:[351,541,489,603],from:[292,541,352,603]}],
  dl13:[{area:[255,595,359,708],from:'mirror',skew:.71,fade:.16}],
  qd1:[{area:[482,552,604,659],from:[329,552,398,659],skew:-1.04,fade:.16}],
  qd4:[{area:[298,610,402,716],from:[379,610,396,716],skew:-.82,fade:.16}],
  qd8:[{area:[465,556,610,653],from:[300,556,445,653],skew:-1.17,fade:.06}],
  qd11:[{area:[472,552,579,648],from:[365,552,424,648],skew:-.786,fade:.16}],
  sy2:[{area:[871,409,952,544],from:[874,220,932,351],fade:.18}],
  sy4:[{area:[268,545,371,686],from:[386,545,416,686],skew:.63,fade:.155}],
  cq1:[
    {area:[309,687,414,787],from:'mirror',skew:-.79},
    {area:[348,780,626,860],from:[226,780,342,860],fade:.1},
  ],
  cq4:[{area:[414,563,513,619],from:[313,563,412,619],fade:.13}],
  cq5:[{area:[410,566,516,634],from:[356,566,408,634],fade:.15}],
  cqloop:[
    {area:[379,557,518,625],from:[515,557,623,625],fade:.119},
    {area:[378,612,493,630],from:[349,612,380,630],fade:.1},
  ],
  cq9:[{area:[418,554,509,617],from:[512,554,603,617],fade:.07}],
  cq10:[
    {area:[383,556,542,624],from:[305,556,383,624],fade:.11},
    {area:[479,574,549,623],from:[544,574,585,623],fade:.34},
  ],
}

export function paintTransfers(name:string){
  const patches=repairs[name]
  if(!patches)return
  const [width,height]=frontLayouts[name].size
  return patches.map(({area:[left,top,right,bottom],from,skew=0,fade=.18})=>{
    const [x,y,a,b]=from==='mirror'?[width-left,top,width-right,bottom]:from
    return {
      area:new T.Vector4((left+right)/(2*width),(top+bottom)/(2*height),(right-left)/(2*width),(bottom-top)/(2*height)),
      sourceBox:new T.Vector4((x+a)/(2*width),(y+b)/(2*height),(a-x)/(2*width),(b-y)/(2*height)),
      band:new T.Vector2(skew*height/width,fade),
    }
  })
}

export const paintTransferUniforms=`
  struct Transfer {
    vec4 area;
    vec4 sourceBox;
    vec2 band;
  };
  uniform Transfer repairs[PATCH_COUNT];
`

export const repairPaint=`
  for(int index=0;index<PATCH_COUNT;++index){
    Transfer section=repairs[index];
    vec2 local=uvPhoto-section.area.xy;
    float shift=section.band.x*local.y;
    local.x-=shift;
    local/=section.area.zw;
    float cover=1.-smoothstep(1.-section.band.y,1.,max(abs(local.x),abs(local.y)));
    vec2 pick=section.sourceBox.xy+local*section.sourceBox.zw;
    pick.x+=shift*sign(section.sourceBox.z);
    vec3 fill=texture2D(map,vec2(pick.x,1.-pick.y),-.24).rgb;
    raw=mix(raw,fill,cover);
  }
`
