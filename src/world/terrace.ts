import * as T from 'three'
import {type Materials,type Batch,randomSeed} from './primitives'

/** 仅用于路堤和坡地建筑的独立勒脚。窗户、道路表面及住宅墙面不用这一材质。 */
export function retainingWall(m:Materials,night:boolean,plaza=false,surveyed=false,outer=false){
  const key=(plaza?'station-retaining-':outer?'outer-retaining-':surveyed?'street-retaining-':'cq-retaining-')+Number(night)
  const existing=m.textures.get(key)
  if(existing)return existing
  const transparent=plaza||outer
  const material=new T.MeshLambertMaterial({
    flatShading:surveyed||plaza,
    vertexColors:true,side:T.DoubleSide,transparent,forceSinglePass:true,alphaTest:transparent?.002:0,
  })
  if(surveyed)material.userData.surveyedStreet='wall'
  material.customProgramCacheKey=()=>key
  material.onBeforeCompile=shader=>{
    shader.vertexShader='varying vec2 vStone;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      vStone=uv;`)
    shader.fragmentShader=`
      varying vec2 vStone;
      float joint(float meters,float interval,float width,float aa){
        float dist=abs(fract(meters/interval+.5)-.5)*interval;
        return 1.-smoothstep(width-aa,width+aa,dist);
      }
    `+shader.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      vec2 s=vStone;
      float aa=max(.008,length(fwidth(s))*.46);
      float detail=1.-smoothstep(.069,.36,aa);
      if(s.y>=0.){
        // 局部坐标以米计，挡墙沿坡道连续分缝。背光处也保留水泥的暖灰色。
        float row=floor(s.y/.58);
        float col=floor(s.x/1.26+row*.5);
        float mortar=max(joint(s.x+.63*row,1.26,.018,aa),joint(s.y,.58,.019,aa));
        float section=joint(s.x,8.82,.044,aa);
        float cap=joint(s.y,3.48,.083,aa);
        float stone=fract(sin(dot(vec2(col,row),vec2(12.37,58.17)))*4129.86);
        vec2 drain=(fract((s+vec2(.55,.28))/vec2(2.52,1.74))-.5)*vec2(2.52,1.74);
        float outlet=1.-smoothstep(.062-aa,.087+aa,length(drain));
        float stain=(1.-smoothstep(.03,.16,abs(drain.x)))*smoothstep(.05,.13,drain.y)*(1.-smoothstep(.19,.62,drain.y));
        float worn=.925+.115*stone-.22*mortar-.58*outlet-.17*stain;
        float capShadow=joint(s.y-.1,3.48,.064,aa);
        float contrast=1.+(.16*cap-.28*section-.23*capShadow)*(1.-smoothstep(.16,.67,aa));
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.409,.386,.333),.34);
        diffuseColor.rgb*=mix(1.,worn,detail)*contrast;
      }`)
      .replace('#include <opaque_fragment>',`
        if(vStone.y>=0.)outgoingLight+=diffuseColor.rgb*${night?'.038':'.157'};
        #include <opaque_fragment>`)
  }
  m.textures.set(key,material)
  return material
}

/** 挡墙花台使用厘米坐标和万分之一弧度的朝向。每簇枝叶都在有实体承托的种植槽中。 */
export type TerraceBed=[number,number,number,number,number,number]

export function terraceBed(trim:Batch,bed:TerraceBed){
  const [x,y,z,turn,span]=bed
  const width=span*.01
  trim.at(x*.01,y*.01,z*.01,turn*.0001)
  trim.box(0x989782,0,-.256,.69,width,.432,1.61)
  trim.box(0xb9b6a2,0,-.033,1.413,width+.052,.221,.221)
  trim.box(0x413a2e,0,-.022,.738,width-.142,.089,1.21)
  for(const sign of [-1,1]){
    trim.box(0xbcb8a4,sign*(width*.5-.076),-.025,.721,.172,.181,1.46)
    trim.box(0x8e8d82,sign*(width*.5-.58),-.654,.431,.356,.47,1.072)
  }
  trim.at()
}

export function* terracePlants([x,y,z,turn,span,seed]:TerraceBed){
  const random=randomSeed(seed)
  const width=span*.01
  const cos=Math.cos(turn*.0001),sin=Math.sin(turn*.0001)
  const count=Math.max(2,Math.round(width/.94))
  for(let i=0;i<count;i++){
    const u=((i+.5)/count-.5)*(width-.53)
    const v=.77+random()*.23
    const h=.64+.41*random()+.14*Math.sin(i*1.21+seed)
    yield {x:x*.01+u*cos+v*sin,y:y*.01,z:z*.01-u*sin+v*cos,h}
  }
}
