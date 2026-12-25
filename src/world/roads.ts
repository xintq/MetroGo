import * as T from 'three'
import { Batch, type Materials, type XYZ, paint, text, PI, smooth } from './primitives'
import { atmosphere, landscapeHaze } from './weather'
import { groundAt, type GeoTile, type StationPassage } from './street-projection'
import { paveLevel, stationLevels } from './station-roads'
import {BOARDING_ZONE,GROOVED_RAIL,TRAM_ISLAND} from './tram-paving'
import { retainingWall } from './terrace'
import {roadBoxGirder,type BridgeDeck} from './road-overpasses'
import {roadOpacity,roadPose} from './road-flow'
import {LEFT_BANK,RIGHT_BANK,NO_LEFT,NO_RIGHT,NO_LIGHT,NO_POST,ON_BRIDGE,REPLACED,STREET_GRID,STREET_DECK_DEPTH,type StreetProfile} from './road-plan'
import {addAbutments,addJunctions,addCutWalls,buildStreetMouth,JUNCTION_KERB,kerbTone,tunnelEntrance} from './street-junctions'
import {galleryLining,streetCover} from './street-cover'
import {streetSigns} from './street-access'
import {riverHighway,type RiverHighway} from './river-highways'
import { NEAR_RAIL,NO_OVERHEAD,NO_ROAD_PIER,NO_ROADSIDE_FENCE,RAISED_DECK,ROAD_BRIDGE_JOIN } from './viaduct'

export interface Road {
  name:string
  ref:string
  rank:number
  lanes:number
  width:number
  one:boolean
  speed:number
  dirt:boolean
  bridge:boolean
  retired?:boolean // 仍保留原始几何的旧通行方向，防止同时铺设两套重叠车道
  overpass?:BridgeDeck
  waterBridge?:RiverHighway
  street?:StreetProfile
  // 每个点使用五个整数，依次为厘米坐标 x y z、累计里程、路口及立交标记。
  points:number[]
  // 坡地支路的落地侧墙深度（厘米）。按后一截面编号保存左右两侧及弧形封口。
  banks?:Record<number,[number,number,number]>
  // 普通高架墩与下层道路相交时，按厘米保存新里程、横向偏移和柱底。空列表表示并入桥头跨。
  pierSites?:Record<number,[]|[number,number,number]>
  // 连续匝道的渐变断面。与普通路口分开，标线和铺装可连续通过。
  transitions?:Record<number,{half:number;rightX:number;rightZ:number;y:number;x?:number;z?:number}>
  departures?:number[][] // 分车道错峰后的车辆进入时刻和车型
  through?:number[] // 同一单向车流依次进入的后续地面段、桥或隧道，保留各段独立的结构和索引
  underpass?:number // 短隧道的 OSM way 编号
  gates?:{side:number;meter:number;half:number}[] // 便桥连接步道的护栏开口
}
export interface Edge {
  x:number
  y:number
  z:number
  rightX:number
  rightZ:number
  half:number
  distance:number
  junction:number
  paintDistance?:number
  keepStripe?:boolean
  median?:boolean
  portalShade?:number
  snap?:boolean
  coverage?:number
  clippedEnd?:boolean
}
/** 0 至 5 用于普通道路。电车大道单独对齐两侧机动车道。 */
export const TRAM_ROAD_RANK=8
export const TERMINAL_ROAD_RANK=12

function asphalt(m:Materials,night:boolean,plaza:boolean,shade:boolean,outer:boolean,painted=false) {
  const layer=plaza?'station-asphalt':shade?'tram-road-shade':outer?'outer-asphalt':'asphalt'
  const name=painted?layer+'-turns':layer
  let surface=m.textures.get(name)
  if(surface)return surface
  surface=new T.ShaderMaterial({
    defines:{
      ...(plaza?{STATION_STREETS:1}:shade?{BRIDGE_STREETS:1}:outer?{OUTER_STREET:1}:{}),
      ...(painted?{ROAD_BAYS:1}:{}),
    },
    uniforms:{
      tar:{value:m.image('/world/materials/road.webp',true)},
      unpaved:{value:m.image('/world/materials/gravel-road.webp',true)},
      night:{value:night?1:0},...atmosphere,
    },
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>

      attribute vec4 stripes;
      #ifndef STATION_STREETS
        attribute vec2 edgeInfo;
        varying vec2 streetEdge;
      #endif
      #ifdef ROAD_BAYS
        attribute vec4 bay;
        varying vec4 yard;
      #endif
      #ifdef BRIDGE_STREETS
        attribute float shelter;
        varying float overhead;
      #endif
      varying vec4 layoutRoad;
      varying float walkWeight;
      varying vec3 relative;
      varying vec2 meters;
      #if defined(STATION_STREETS) || defined(OUTER_STREET)
        attribute float coverage;
        varying float visibility;
      #endif
      void main(){
        layoutRoad=stripes;
        #ifndef STATION_STREETS
          streetEdge=edgeInfo;
        #endif
        #ifdef ROAD_BAYS
          yard=bay;
        #endif
        // 在顶点处分开步道和路口两种信息。若等到片元再取绝对值，
        // -1 与 +1 插值会产生一圈 0，错误地在步道边缘补画黄白车道线。
        walkWeight=max(0.,-stripes.w);
        layoutRoad.w=abs(stripes.w);
        #ifdef BRIDGE_STREETS
          overhead=shelter;
        #endif
        meters=uv;
        relative=position-cameraPosition;
        #ifdef STATION_STREETS
          // 站区以车站为原点，最外圈铺装逐渐过渡到卫星图，转动镜头时范围不变。
          visibility=(1.-smoothstep(695.,888.,length(position.xz)))*smoothstep(0.,1.,coverage);
        #endif
        #ifdef OUTER_STREET
          visibility=smoothstep(.0,1.,coverage);
        #endif
        gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      ${landscapeHaze}
      #include <logdepthbuf_pars_fragment>

      uniform sampler2D tar,unpaved;
      #ifndef STATION_STREETS
        varying vec2 streetEdge;
      #endif
      #ifdef ROAD_BAYS
        varying vec4 yard;
      #endif
      #ifdef BRIDGE_STREETS
        varying float overhead;
      #endif
      uniform float cloudHaze,wetness,snowfall,sunStrength,night;
      uniform vec3 airColor;
      varying vec4 layoutRoad;
      varying float walkWeight;
      varying vec3 relative;
      varying vec2 meters;
      #if defined(STATION_STREETS) || defined(OUTER_STREET)
        varying float visibility;
      #endif
      float mark(float d,float w,float aa) {
        return 1.-smoothstep(w-aa,w+aa,d);
      }
      vec3 gravelSurface(vec2 ground,float lane,float aa,float grain){
        // 两米宽的实拍砂石纹理以地面坐标平铺，车辙才随弯道转向。
        vec3 stones=texture2D(unpaved,ground*.5).rgb;
        float light=dot(stones,vec3(.30,.59,.11));
        float wheel=mark(abs(abs(lane)-.78),.174,aa+.105);
        vec3 earth=mix(stones,light*vec3(1.13,1.04,.92),.56);
        return earth*(.92+grain*.39)*(1.-wheel*.16);
      }
      void main() {
        vec2 st=meters;
        float halfWidth=layoutRoad.x;
        float lanes=max(1.,abs(layoutRoad.y));
        float type=layoutRoad.z;
        bool terminal=abs(type-${TERMINAL_ROAD_RANK}.0)<.1;
        float oneway=step(0.,layoutRoad.y);
        float sideDist=halfWidth-abs(st.x);
        float dis=length(relative);
        float aa=clamp(fwidth(st.x)*.42,.006,.25);
        float laneWidth=2.*halfWidth/lanes;
        float lane=mod(st.x+halfWidth,laneWidth)-.5*laneWidth;
        float track=mark(abs(abs(lane)-.72),.16,aa+.09);
        // 跨路口的铺装用固定地面坐标。仅车道线和轮迹跟随道路方向，避免斜交时纹理断裂。
        vec2 asphaltUV=relative.xz+cameraPosition.xz;
        // 两套纹理坐标既不共轴也不同周期，车窗边掠过的裂纹不会每三米重复一次。
        mat2 oblique=mat2(.83147,-.55557,.55557,.83147);
        vec2 rotated=oblique*asphaltUV;
        vec3 grain=texture2D(tar,asphaltUV/4.83).rgb;
        vec3 gravel=texture2D(tar,rotated/7.37).rgb;
        float variation=texture2D(tar,rotated.yx/22.91).g;
        vec3 base=mix(grain,gravel,clamp(.24+variation,.3,.68));
        float walk=smoothstep(.03,.94,walkWeight);
        float clear=(1.-smoothstep(.15,.83,layoutRoad.w))*(1.-walk);
        base*=vec3(.85,.91,1.)*(.92+variation)*(.914+.086*smoothstep(0.,2.,type));
        base*=1.-.122*track*clear;
        base*=1.-.21*(1.-smoothstep(.04,.77,sideDist))*clear;
        if(type<0.){
          // 土路与沥青路合流的三角网有多个材质等级，按同一套地面坐标柔和过渡。
          vec3 loose=gravelSurface(rotated,lane,aa,variation);
          vec3 sidewalk=mix(base,vec3(.39,.36,.33),.62);
          loose=mix(loose,sidewalk,smoothstep(1.,2.,-type));
          base=mix(base,loose,smoothstep(.03,.94,-type));
        }
        // 密接的小区路头以暗灰铺砖收口。砖缝随距离衰减，与附近路面共用同一组世界坐标。
        float brickBlur=clamp(fwidth(rotated.x)+fwidth(rotated.y),.004,.36);
        if(walk>0.){
          vec2 tile=rotated/vec2(.42,.21);
          tile.x+=.5*mod(floor(tile.y),2.);
          vec2 edgeDist=(.5-abs(fract(tile)-.5))*vec2(.42,.21);
          float joint=mark(min(edgeDist.x,edgeDist.y),.006,brickBlur*.3)*(1.-smoothstep(.02,.13,brickBlur));
          vec3 brick=mix(base,vec3(.225,.227,.221),.46)*(1.-.24*joint);
          base=mix(base,brick,walk);
        }
        float nearLane=(1.-smoothstep(100.,390.,dis))*step(.51,type)*(1.-walk);
        float edge=mark(abs(sideDist-.207),.07*mix(.36,1.,clear),aa);
        float boundary=laneWidth*.5-abs(lane);
        float dash=mark(boundary,.073,aa)*step(.4,sideDist);
        float period=type>2.5?11.8:7.8;
        float longitudinal=mod(st.y+1.,period)-.21*period;
        float blur=clamp(fwidth(st.y)*.42,.015,.47);
        float sections=1.-smoothstep(.21*period-blur,.21*period+blur,abs(longitudinal));
        // 每段白虚线按整笔所处的里程决定是否绘制。估计横向偏移不变时的
        // 路口权重变化率，避开斜交三角形把最后一笔截成短小的白块。
        vec2 tx=dFdx(st),ty=dFdy(st);
        float area=tx.x*ty.y-tx.y*ty.x;
        float trend=tx.x*dFdy(layoutRoad.w)-ty.x*dFdx(layoutRoad.w);
        float rate=abs(area)>.000001?clamp(trend/area,-.24,.24):0.;
        float tip=layoutRoad.w-rate*longitudinal+abs(rate)*(.21*period);
        float complete=1.-smoothstep(.37,.69,max(tip,layoutRoad.w-.12));
        float center=(1.-oneway)*step(1.5,lanes);
        float middle=mark(abs(abs(st.x)-(type>1.5?.104:0.)),.063,aa)*center;
        float white=max(edge*clear,sections*dash*complete*(1.-center*(1.-step(.32,abs(st.x)))));
        float yellow=max(middle,edge*oneway*step(st.x,0.)*step(2.5,type))*clear;
        #ifndef STATION_STREETS
          // 外侧支路不截断连续隔离带旁的黄线。只沿真实左路缘延伸，
          // 保留驶出、左转口和中央分隔带开口处的收线。
          float median=smoothstep(.57,.84,streetEdge.y)*(1.-walk)*(1.-smoothstep(.0,.56,streetEdge.x));
          float rim=mark(abs(sideDist-.207),.07,aa);
          yellow=max(yellow,rim*median*oneway*step(st.x,0.)*step(2.5,type));
        #endif
        #ifdef STATION_STREETS
          if(type>5.5){white=0.;yellow=0.;}
        #endif
        if(abs(type-${TRAM_ROAD_RANK}.0)<.1){
          // 电车两侧的机动车道分别沿最外侧钢轨布置。路口停画纵向标线。
          float offset=abs(st.x)-2.25;
          // 外侧实线收进雨水篦子内侧，避免与每 24 米一块的排水盖交叠。
          white=max(mark(abs(offset-6.163),.054,aa),mark(abs(offset-9.245),.055,aa))*clear;
          yellow=0.;
          float tire=abs(abs(offset-7.835)-.738);
          base*=1.-.094*mark(tire,.129,aa+.115);
        }
        #ifndef STATION_STREETS
          if(terminal){
            // ST 分别是到两股车道轴线的有向距离。分幅段沿车轮转弯，
            // 收成双向道路后改用中央黄线，接进原有路口以前逐渐退去。
            vec2 curve=vec2(st.x,-st.y);
            vec2 soft=clamp(fwidth(st)*.42,vec2(.007),vec2(.17));
            float split=smoothstep(5.,7.3,st.x-st.y);
            float outside=max(mark(abs(curve.x+1.41),.055,soft.x),mark(abs(curve.y+1.41),.055,soft.y));
            float inside=max(mark(abs(curve.x-1.672),.054,soft.x),mark(abs(curve.y-1.672),.054,soft.y));
            float weight=smoothstep(0.,1.,layoutRoad.y);
            white=max(outside,inside*split)*weight;
            yellow=mark(abs((st.x+st.y)*.5),.078,max(soft.x,soft.y))*(1.-split)*weight;
            // 轨道终止后，两车道之间的宽三角区用白色导流线收口，车轮范围内不绘制横纹。
            float along=layoutRoad.w-1.;
            float width=max(0.,min(curve.x,curve.y)-2.01);
            float chevron=along-.55*abs(st.x+st.y)*.5;
            float stroke=floor(chevron/3.2+.5);
            float spacing=chevron-3.2*stroke;
            float blur=clamp(fwidth(chevron)*.45,.014,.29);
            float hatch=mark(abs(spacing),.16,blur)*smoothstep(0.,.21,width);
            // 只按完整笔画决定起止，不能在某个横截面截掉 V 形的尖端或两翼。
            hatch*=step(.5,stroke)*(1.-step(3.5,stroke));
            white=max(white,hatch*split*weight*.84);
            float tire=abs(min(abs(st.x),abs(st.y))-.738);
            base*=1.-.094*mark(tire,.129,min(soft.x,soft.y)+.115)*weight;
            sideDist=halfWidth-1.;
          }
        #endif
        #ifdef ROAD_BAYS
          // 使用铺装三角形本身的局部坐标。路面跟坡，车位线不会悬空或与道路抢深度。
          vec2 yardBlur=clamp(fwidth(yard.xy)*.46,vec2(.007),vec2(.24));
          float sight=1.-smoothstep(80.,275.,dis);
          if(abs(yard.w)<.001 && abs(yard.z-1.)<.001){
            // 三车道快速路保留两条主路虚线。共用路面上不延伸黄线或白色外缘线，
            // 驶入和驶出匝道时不会看到横跨合流口的封闭边线。
            float through=mark(abs(abs(yard.x)-.5),.021,max(.002,yardBlur.x));
            float meter=abs(mod(yard.y+1.,11.8)-.21*11.8);
            float pulse=1.-smoothstep(.21*11.8-yardBlur.y,.21*11.8+yardBlur.y,meter);
            white=max(white,through*pulse);
          }else if(yard.w<-.999){
            // 巴同路靠江端双向车道外的垂直车位。靠近急弯前整格结束。
            float run=yard.y-5.92;
            float across=abs(yard.x)-yard.z;
            float head=abs(run-27.3);
            float block=1.-smoothstep(27.3,27.3+yardBlur.y,head);
            float row=smoothstep(.03,.13,across)*(1.-smoothstep(5.43,5.55,across));
            float divider=abs(mod(run+1.3,2.6)-1.3);
            float border=min(abs(across-.17),abs(across-5.41));
            float bayLines=max(mark(divider,.061,yardBlur.y),mark(border,.061,yardBlur.x));
            // 端线两侧均有抗锯齿余量，泊位外仅保留进出路口的原标线。
            white=mix(white,bayLines,row*block);
            white=max(white,mark(abs(head-27.3),.059,yardBlur.y)*row);
            yellow*=1.-row*block;
            base*=1.-.097*row*block;
            nearLane=max(nearLane,sight*row);
          }else if(yard.w>.999){
            float radius=abs(yard.z);
            float r=length(yard.xy);
            float aaRing=max(yardBlur.x,yardBlur.y);
            float apron=1.-smoothstep(radius-.27,radius+.51,r);
            float rim=mark(abs(r-radius+.32),.072,aaRing)*smoothstep(-.63*radius,-.2*radius,yard.y);
            white=mix(white,rim,apron);
            yellow*=1.-apron;
            nearLane=max(nearLane,sight*apron);
            if(yard.z<0. && radius>5.25){
              // 带环形回车标记的端头给直行车辆保留原轨迹，导流区布置在里程终点外。
              float size=clamp(radius*.135,.72,1.12);
              float ring=length(yard.xy-vec2(0.,size+.34));
              float stripe=abs(mod(yard.x+yard.y,.48)-.24);
              float hatched=mark(stripe,.095,aaRing)*(1.-smoothstep(size-.23,size-.12,ring));
              yellow=max(mark(abs(ring-size),.085,aaRing),hatched);
              white*=1.-yellow;
            }
          }
        #endif
        vec3 paint=mix(vec3(.78,.801,.785),vec3(1.,.61,.056),yellow);
        // 明暗与车道线分开过渡，短引桥不会因为接近洞口而提前抹掉两条虚线。
        #ifdef STATION_STREETS
          float approach=terminal?0.:smoothstep(1.,2.,layoutRoad.w);
        #else
          float approach=smoothstep(0.,1.,streetEdge.x);
        #endif
        float guide=mark(abs(sideDist-.23),.065,aa)*step(.45,halfWidth);
        float reflect=pow(1.-clamp(abs(normalize(relative).y),0.,1.),4.);
        float snow=clamp(snowfall*(.11+.72*exp(-max(0.,sideDist)*.97)-.1*track),0.,1.);
        base=mix(base,vec3(.72,.79,.84),snow);
        base=mix(base,paint,clamp(max(white,yellow)*nearLane*.88,0.,1.));
        base*=1.-approach*.77;
        base+=vec3(.39,.268,.096)*guide*approach*(1.-smoothstep(80.,225.,dis));
        #ifdef STATION_STREETS
          if(type < -2.5){
            // 楼前、站前接道用通铺浅灰砖。远处收掉砖缝，避免鸟瞰移动时闪烁。
            vec2 grid=asphaltUV/vec2(.73,.41);
            vec2 gap=abs(fract(grid)-.5);
            vec2 blurEdge=clamp(fwidth(grid),vec2(.01),vec2(.5));
            vec2 joint=smoothstep(.478-blurEdge,.49+blurEdge,gap);
            float detail=1.-smoothstep(42.,184.,dis);
            base=mix(base,vec3(.46,.45,.407)*(.93+variation*.34),.66);
            base*=1.-max(joint.x,joint.y)*detail*.28;
          }else if(abs(type-6.)<.1){
            // OSM 乡道与铺装路在原始节点相接，逐渐由路口沥青过渡到砂石。
            vec3 gravelRoad=gravelSurface(rotated,st.x,aa,variation);
            base=mix(base,gravelRoad,(.61+.28*clear)*(1.-snow));
          }else if(abs(type-7.)<.1){
            // 真实的回车处只沿外缘铺一圈浅色石材，圆弧内部连续通行。
            vec2 size=vec2(halfWidth,min(3.2,halfWidth));
            float rim=abs(1.-length(st/size))*min(size.x,size.y);
            base=mix(base,vec3(.435,.431,.409),mark(rim,.144,aa)*nearLane*.8);
          }else if(abs(type-${GROOVED_RAIL}.0)<.1){
            // 轨槽位于轮缘内侧。远景按屏幕上的像素宽度衰减，避免四条细线闪动。
            float rail=abs(abs(st.x)-2.25)-.718;
            float visible=1.-smoothstep(445.,755.,dis);
            float bed=mark(abs(rail),.192,aa);
            float slot=mark(abs(rail+.067),.062,aa);
            float head=mark(abs(rail),.036+.29*aa,aa);
            base=mix(base,vec3(.21,.207,.19),bed*.47*visible);
            base*=1.-.84*slot*visible;
            base=mix(base,vec3(.63,.654,.656),head*visible*(.83-.34*snow));
          }else if(type>${BOARDING_ZONE}.0-.1){
            float safety=mark(abs(st.x-.29),.076,aa);
            if(type>${TRAM_ISLAND}.0-.1){
              float joint=mark(abs(mod(st.y,.79)-.395),.011,blur);
              base=mix(base,vec3(.568,.516,.446),.71);
              base*=1.-joint*.18*nearLane;
              safety+=.57*mark(abs(st.x-.63),.114,aa);
            }else{
              // 窄街的候车区只画边线和斜纹。透出原有的沥青纹理。
              float hatch=abs(mod(st.y+st.x,1.52)-.76);
              safety=max(safety,mark(hatch,.057,aa)*step(.32,st.x));
            }
            base=mix(base,vec3(.97,.61,.082),clamp(safety,0.,1.)*.94*nearLane);
          }
        #endif
        base*=(1.-night*.78)*(.88+.27*sunStrength);
        base=mix(base*.58,airColor*.6,reflect*.72+variation*.35)*wetness+base*(1.-wetness);
        #ifdef BRIDGE_STREETS
          base*=1.-overhead*(.28+sunStrength*.25);
        #endif
        float fog=landscapeFog(dis,cloudHaze);
        gl_FragColor=vec4(mix(base,airColor,fog),1.);
        #if defined(STATION_STREETS) || defined(OUTER_STREET)
          gl_FragColor.a=visibility;
          if(visibility<.002)discard;
        #endif
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
    side:T.DoubleSide,transparent:plaza||outer,forceSinglePass:true,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2,
  })
  m.textures.set(name,surface)
  return surface
}

function roadSign(m:Materials,road:Road) {
  const key='road-label-'+road.name+road.ref
  return m.surface(key,()=>paint(512,182,g=>{
    g.fillStyle=road.rank===5?'#05784c':'#0961a8'
    g.fillRect(0,0,512,182)
    g.lineWidth=5
    g.strokeStyle='#f6fbfd'
    g.beginPath()
    g.roundRect(6,6,500,170,11)
    g.stroke()
    text(g,road.name,213,road.ref?62:93,72,'#fff','center',366,700)
    if(road.ref)text(g,road.ref.split(';').join('   '),214,134,41,'#fff','center',360,650)
    g.lineWidth=11
    g.lineJoin='round'
    g.beginPath()
    g.moveTo(449,144)
    g.lineTo(449,43)
    g.moveTo(419,77)
    g.lineTo(449,43)
    g.lineTo(479,77)
    g.stroke()
  }),true)
}

export function at(edge:Edge,side:number,height=0):XYZ {
  const x=edge.x+edge.rightX*side,z=edge.z+edge.rightZ*side
  if(edge.snap)return [Math.round(x*STREET_GRID)/STREET_GRID,edge.y+height,Math.round(z*STREET_GRID)/STREET_GRID]
  return [x,edge.y+height,z]
}

/** 普通路段的边墙至少埋到路面下 1.92 米。在轨道挖方附近跟随路肩外沿的实际高度。 */
export function streetWallDepth(tile:GeoTile,road:Road,i:number,point:Edge,sign:number){
  const depth=Math.max(1.92,(road.banks?.[i]?.[sign<0?0:1]??0)*.01)
  const section=road.points[5*i+4]|road.points[5*i-1]
  if(!(section&NEAR_RAIL))return depth
  const kerb=road.rank>=3?.28:.15
  const [x,,z]=at(point,sign*(point.half+kerb))
  const grade=groundAt(tile,x,z)
  return grade===undefined?depth:Math.max(depth,Math.min(4.75,point.y-grade+.23))
}

function kerbOuter(edge:Edge,side:number,width:number,top:number):XYZ {
  if(!edge.snap || Math.abs(width)!==JUNCTION_KERB)return at(edge,side+width,top)
  // 路口先对齐平面格网，再沿共用外法线延伸到石材外侧。直段端点用相同的量化顺序。
  const [x,y,z]=at(edge,side,top)
  return [x+Math.round(edge.rightX*1000)*.001*width,y,z+Math.round(edge.rightZ*1000)*.001*width]
}

/** 烘焙时与游戏中的弧形支路尽头共用完全相同的坐标。 */
export function kerbArc(edge:Edge,half:number,facing:number,i:number):XYZ {
  const x=Math.cos(PI*i/12)*half
  const z=Math.sin(PI*i/12)*Math.min(half,3.8)*facing
  return [edge.x+edge.rightX*x+edge.rightZ*z,edge.y,edge.z+edge.rightZ*x-edge.rightX*z]
}

export function edgeAt(road:Road,i:number):Edge {
  const p=road.points,k=i*5
  const profile=road.transitions?.[i]
  if(profile)return {...profile,x:profile.x??p[k]*.01,z:profile.z??p[k+2]*.01,distance:p[k+3]*.01,junction:0}
  const a=Math.max(0,k-5),b=Math.min(k+5,p.length-5)
  const dx=p[b]-p[a],dz=p[b+2]-p[a+2]
  const length=Math.max(1,Math.hypot(dx,dz))
  return {
    x:p[k]*.01,y:p[k+1]*.01,z:p[k+2]*.01,distance:p[k+3]*.01,
    rightX:-dz/length,rightZ:dx/length,half:road.width*.5,junction:p[k+4]&1,
  }
}

function column(b:Batch,m:Materials,edge:Edge,width:number,night:boolean) {
  const pole=width+.28
  const point=at(edge,pole)
  b.at(...point,Math.atan2(-edge.rightZ,edge.rightX))
  b.pole(0x69757c,0,.49,0,.225,1.08,m.metal)
  b.pole(0xa6b3b3,0,4.27,0,.123,8.52,m.metal)
  b.beam(0xb9c2c3,[0,8.39,0],[-.83,8.94,0],.097,m.metal)
  b.beam(0xb9c2c3,[-.83,8.94,0],[-1.88,9.12,0],.096,m.metal)
  b.box(0x667480,-2.16,9.12,0,1.03,.152,.38,m.metal)
  b.box(night?0xffefb7:0xd9e4e6,-2.2,9.036,0,.81,.068,.333,m.flat)
  b.at()
}

/** 同一段路复用连续截面的顶点。横向车道分隔和路面虚线均按实际米数取样。 */
/** 一个地块里常同时有完整街道和出图支路。只有触及渐隐带的面进入透明队列。 */
function streetLayers(geometry:T.BufferGeometry,indices:number[],coverage:ArrayLike<number>,
  solid:T.Material,outer:()=>T.Material,stride=1):T.Material|T.Material[]{
  const faded:number[]=[]
  const opacity=(index:number)=>coverage[(index+1)*stride-1]
  let count=0
  for(let i=0;i<indices.length;i+=3){
    const a=indices[i],b=indices[i+1],c=indices[i+2]
    if(opacity(a)<1 || opacity(b)<1 || opacity(c)<1){
      faded.push(a,b,c)
    }else{
      indices[count++]=a
      indices[count++]=b
      indices[count++]=c
    }
  }
  if(!faded.length)return solid
  if(!count)return outer()
  geometry.addGroup(0,count,0)
  geometry.addGroup(count,faded.length,1)
  for(const index of faded)indices[count++]=index
  return [solid,outer()]
}

export class Pavement {
  xyz:number[]=[]
  uv:number[]=[]
  lanes:number[]=[]
  paint?:number[]
  portalShade?:number[]
  medians?:number[]
  shelter?:number[]
  indices:number[]=[]
  kerb:number[]=[]
  walls:number[]=[]
  shade:number[]=[]
  coverage?:number[]
  edgeCoverage?:number[]
  private sides?:number[]

  constructor(retaining=false,private surveyed=false){
    if(retaining)this.sides=[]
  }

  /** 路缘上唇、外缘、墙脚和桥底的每对顶点都对应路面的前后两个断面。 */
  private pairCoverage(first:number,pairs:number,a:Edge,b:Edge){
    const start=a.coverage??1,end=b.coverage??1
    if(start===1 && end===1)return
    const values=this.edgeCoverage??=[]
    for(let i=first;i<first+pairs*2;i+=2){
      values[i]=start
      values[i+1]=end
    }
  }

  append(edge:Edge,count:number,rank:number,first:boolean,rightJunction=edge.junction) {
    const half=edge.half
    const k=this.xyz.length/3
    if(edge.coverage!==undefined && edge.coverage<1){
      this.coverage??=[]
      this.coverage[k]=this.coverage[k+1]=edge.coverage
    }
    if(edge.portalShade){
      this.portalShade??=[]
      this.portalShade[k]=this.portalShade[k+1]=edge.portalShade
    }
    if(edge.median){
      this.medians??=[]
      this.medians.push(k)
    }
    for(const side of [-half,half]) {
      this.xyz.push(...at(edge,side))
      this.uv.push(side,edge.paintDistance??edge.distance)
      const marking=side<0?edge.junction:rightJunction
      this.lanes.push(half,count,rank,edge.keepStripe && marking===1?0:marking)
    }
    if(!first)this.indices.push(k-2,k-1,k,k,k-1,k+1)
  }

  /** 小区支路以弧形路缘封口，避免整条路在末点突然变成方形断面。 */
  endCap(edge:Edge,half:number,facing:number,b:Batch,depth=1.6) {
    const center=this.xyz.length/3
    const radius=Math.min(half,3.8)
    this.xyz.push(edge.x,edge.y,edge.z)
    this.uv.push(0,edge.distance)
    this.lanes.push(half,-1,0,1)
    let last:XYZ|undefined
    for(let i=0;i<=12;i++) {
      const t=PI*i/12
      const x=Math.cos(t)*half,z=Math.sin(t)*radius*facing
      const point=kerbArc(edge,half,facing,i)
      this.xyz.push(...point)
      this.uv.push(x,edge.distance+z)
      this.lanes.push(half,-1,0,1)
      if(i && last) {
        this.indices.push(center,center+i,center+i+1)
        const j=this.kerb.length/3
        this.kerb.push(...last,...point,point[0],edge.y-depth,point[2],last[0],edge.y-depth,last[2])
        this.walls.push(j,j+1,j+2,j+2,j+3,j)
        this.shade.push(.34,.36,.38,.34,.36,.38,.16,.17,.18,.16,.17,.18)
        b.beam(0xbdb7a7,last,point,.18)
      }
      last=point
    }
    const a=at(edge,0)
    b.at(a[0],a[1],a[2],Math.atan2(-edge.rightZ,edge.rightX))
    for(const mark of [-.54,0,.54]){
      b.pole(0x687078,mark*half,.346,-radius*facing*.72,.123,.68)
      b.pole(0xf7ba4f,mark*half,.577,-radius*facing*.72,.131,.086,b.m.flat)
    }
    b.at()
  }

  /** 斜坡口始终与车道共用一整条内边。只在路缘石上增加断面，避免大坐标取整后侵入车道。 */
  loweredKerb(a:Edge,b:Edge,side:number,width:number|[number,number],top:number,bottom:number,
    tone:number,endBottom:number,endSide:number,caps:number){
    const first=at(a,side),last=at(b,endSide)
    const outer=kerbOuter(a,side,typeof width==='number'?width:width[0],0)
    const far=kerbOuter(b,endSide,typeof width==='number'?width:width[1],0)
    const length=Math.hypot(last[0]-first[0],last[2]-first[2])
    const ratio=Math.min(.35,.52/Math.max(.001,length))
    const start=caps&1?ratio:0,stop=caps&2?1-ratio:1
    const vertex=(t:number,offset:number,rise:number,shade:number)=>{
      const x=first[0]+(last[0]-first[0])*t,z=first[2]+(last[2]-first[2])*t
      const ox=outer[0]+(far[0]-outer[0])*t,oz=outer[2]+(far[2]-outer[2])*t
      const index=this.kerb.length/3
      this.kerb.push(x+(ox-x)*offset,a.y+(b.y-a.y)*t+rise,z+(oz-z)*offset)
      const start=a.coverage??1,end=b.coverage??1
      if(start<1 || end<1)(this.edgeCoverage??=[])[index]=start+(end-start)*t
      this.shade.push(tone*shade,tone*shade*1.03,tone*shade*1.04)
      if(this.sides && Math.min(bottom,endBottom)<-1.45){
        this.sides[index*2]=a.distance+(b.distance-a.distance)*t
        this.sides[index*2+1]=Math.max(0,top-rise)
      }
      return index
    }
    const left=vertex(0,0,0,top>0?.74:1),right=vertex(1,0,0,top>0?.74:1)
    const front=vertex(start,1,top,.92),back=vertex(stop,1,top,.92)
    const foot=vertex(start,1,bottom+(endBottom-bottom)*start,.55)
    const base=vertex(stop,1,bottom+(endBottom-bottom)*stop,.55)
    if(top>0){
      // 升起的内唇略向石材内部倒角。没有降缘的一端与下一段的垂直面严格对齐。
      const u=vertex(start,start>0?.14:0,top,1),v=vertex(stop,stop<1?.14:0,top,1)
      this.walls.push(left,right,u,u,right,v,u,v,front,front,v,back)
      if(start>0)this.walls.push(left,u,front)
      if(stop<1)this.walls.push(right,back,v)
    }else this.walls.push(left,right,front,front,right,back)
    this.walls.push(front,back,foot,foot,back,base)
    if(start>0)this.walls.push(left,front,foot,left,foot,vertex(0,0,bottom,.55))
    if(stop<1)this.walls.push(right,base,back,right,vertex(1,0,endBottom,.55),base)
  }

  /** 变宽路段的两端可分别指定路缘宽度、标高和横向偏移，护栏自身保持等宽。 */
  strip(a:Edge,b:Edge,side:number,width:number|[number,number],top:number,bottom:number,tone:number,endBottom=bottom,endSide=side,caps=0,endTop=top) {
    const k=this.kerb.length/3
    const first=kerbOuter(a,side,typeof width==='number'?width:width[0],top)
    const last=kerbOuter(b,endSide,typeof width==='number'?width:width[1],endTop)
    this.pairCoverage(k,top>0?4:3,a,b)
    this.kerb.push(...at(a,side,top),...at(b,endSide,endTop),...first,...last,
      first[0],a.y+bottom,first[2],last[0],b.y+endBottom,last[2])
    for(const amount of [1,1,.92,.92,.55,.55]) {
      this.shade.push(tone*amount,tone*amount*1.03,tone*amount*1.04)
    }
    if(typeof width==='number'||width[0]!==0)this.walls.push(k,k+1,k+2)
    if(typeof width==='number'||width[1]!==0)this.walls.push(k+2,k+1,k+3)
    this.walls.push(k+2,k+3,k+4,k+4,k+3,k+5)
    if(this.sides && Math.min(bottom,endBottom)<-1.45){
      this.sides[2*(k+2)]=a.distance
      this.sides[2*(k+2)+1]=0
      this.sides[2*(k+3)]=b.distance
      this.sides[2*(k+3)+1]=0
      this.sides[2*(k+4)]=a.distance
      this.sides[2*(k+4)+1]=top-bottom
      this.sides[2*(k+5)]=b.distance
      this.sides[2*(k+5)+1]=endTop-endBottom
    }
    // 近侧路缘朝向车道的一面，以及钢护栏下沿，原先从较低视点会直接透到坡面。
    if(top>0){
      this.kerb.push(...at(a,side,Math.max(0,bottom)),...at(b,endSide,Math.max(0,endBottom)))
      for(let i=0;i<2;i++)this.shade.push(tone*.74,tone*.76,tone*.77)
      this.walls.push(k,k+6,k+1,k+1,k+6,k+7)
      if(bottom>=0)this.walls.push(k+4,k+5,k+6,k+6,k+5,k+7)
    }
    // 路缘外挑结束处的端面要一直封到墙脚。与路面齐平的路缘没有上唇，仍有地下端面。
    if(caps&1){
      let inner=k+6
      if(bottom<0){
        inner=this.kerb.length/3
        if((a.coverage??1)<1)(this.edgeCoverage??=[])[inner]=a.coverage!
        this.kerb.push(...at(a,side,bottom))
        this.shade.push(tone*.55,tone*.56,tone*.57)
      }
      this.walls.push(k,k+2,k+4,k,k+4,inner)
    }
    if(caps&2){
      let inner=k+7
      if(endBottom<0){
        inner=this.kerb.length/3
        if((b.coverage??1)<1)(this.edgeCoverage??=[])[inner]=b.coverage!
        this.kerb.push(...at(b,endSide,endBottom))
        this.shade.push(tone*.55,tone*.56,tone*.57)
      }
      this.walls.push(k+1,k+5,k+3,k+1,inner,k+5)
    }
  }

  /** 桥面下缘与两侧路缘共用截面，斜交时也不会看到透空的黑片。 */
  skirt(a:Edge,b:Edge,side:number,endSide:number,depth:number,endDepth:number){
    const k=this.kerb.length/3
    this.pairCoverage(k,2,a,b)
    this.kerb.push(...at(a,side),...at(b,endSide),...at(a,side,-depth),...at(b,endSide,-endDepth))
    if(this.sides && Math.max(depth,endDepth)>1.45){
      for(let j=0;j<4;j++){
        this.sides[(k+j)*2]=(j%2?b:a).distance
        this.sides[(k+j)*2+1]=j>=2?0:j===0?depth:endDepth
      }
    }
    for(const light of [.354,.354,.228,.228])this.shade.push(light,light*1.04,light*1.06)
    this.walls.push(k,k+1,k+2,k+2,k+1,k+3)
  }

  /** 斜切路堑。在预留的 32 毫米平肩上向外退 9 毫米，防止远处舍入后压顶伸入车道。 */
  cutting(wall:number[],offset:number,nx:number,nz:number,flush:boolean){
    const start=this.kerb.length/3
    for(const i of [offset,offset+4]){
      const setback=flush?0:.009
      const x=wall[i]*.001+nx*setback,z=wall[i+1]*.001+nz*setback
      const floor=wall[i+2]*.001-.17
      const crest=wall[i+3]*.001+.024
      if(this.sides && crest-floor>.51){
        const k=this.kerb.length/3*2
        const along=x*nz-z*nx
        this.sides[k]=this.sides[k+2]=along
        this.sides[k+1]=crest-floor
        this.sides[k+3]=0
      }
      this.kerb.push(x,floor,z,x,crest,z,x+nx*.053,crest,z+nz*.053)
      this.shade.push(.182,.18,.16,.353,.36,.326,.428,.431,.408)
    }
    this.walls.push(start,start+3,start+1,start+1,start+3,start+4)
    if(!flush)this.walls.push(start+1,start+4,start+2,start+2,start+4,start+5)
  }

  /** 箱梁下表面按上方的宽度和坡度放样。 */
  deck(a:Edge,b:Edge,kerb:number,depth:number){
    const index=this.kerb.length/3
    this.pairCoverage(index,2,a,b)
    for(const sign of [-1,1]){
      this.kerb.push(...at(a,sign*(a.half+kerb),-depth),...at(b,sign*(b.half+kerb),-depth))
      this.shade.push(.175,.191,.20,.175,.191,.20)
    }
    this.walls.push(index,index+1,index+2,index+2,index+1,index+3)
  }

  /** 同一路口的道路可能有不同宽度、坡度和朝向。用实际外沿封住断面，车道上方不加挡墙。 */
  closeSection(edge:Edge,half:number,leftBottom:number,rightBottom:number){
    const index=this.kerb.length/3
    this.kerb.push(...at(edge,-half),...at(edge,half),
      ...at(edge,-half,leftBottom),...at(edge,half,rightBottom))
    this.shade.push(.34,.35,.36,.34,.35,.36,.175,.191,.20,.175,.191,.20)
    this.walls.push(index,index+1,index+2,index+2,index+1,index+3)
  }

  add(group:T.Group,m:Materials,night:boolean,plaza=false,stationLevel?:number) {
    if(this.indices.length){
      const base=new T.BufferGeometry()
      base.setAttribute('position',new T.Float32BufferAttribute(this.xyz,3))
      base.setAttribute('uv',new T.Float32BufferAttribute(this.uv,2))
      base.setAttribute('stripes',new T.Float32BufferAttribute(this.lanes,4))
      if(!plaza){
        // 每个顶点两个归一化字节，分别表示进洞暗度和左侧分隔带。
        const detail=new Uint8Array(2*this.xyz.length/3)
        this.portalShade?.forEach((value,i)=>detail[i*2]=Math.round(255*value))
        if(this.medians)for(const i of this.medians)detail[i*2+1]=255
        base.setAttribute('edgeInfo',new T.BufferAttribute(detail,2,true))
      }
      if(this.paint){
        const bay=new Float32Array(this.xyz.length/3*4)
        this.paint.forEach((value,i)=>bay[i]=value)
        base.setAttribute('bay',new T.BufferAttribute(bay,4))
      }
      let material:T.Material|T.Material[]=asphalt(m,night,plaza,!!this.shelter,false,!!this.paint)
      if(this.shelter)base.setAttribute('shelter',new T.Float32BufferAttribute(this.shelter,1))
      if(this.coverage || plaza){
        const coverage=new Float32Array(this.xyz.length/3).fill(1)
        this.coverage?.forEach((value,i)=>coverage[i]=value)
        base.setAttribute('coverage',new T.BufferAttribute(coverage,1))
        if(!plaza && !this.shelter){
          material=streetLayers(base,this.indices,coverage,material,()=>
            asphalt(m,night,false,false,true,!!this.paint))
        }
      }
      base.setIndex(this.indices)
      if(this.surveyed){
        for(const m of Array.isArray(material)?material:[material])m.userData.surveyedStreet='lane'
      }
      const pavement=new T.Mesh(base,material)
      pavement.name='沿线实景路网'
      if(stationLevel!==undefined)pavement.userData.stationLevel=stationLevel
      group.add(pavement)
    }
    if(!this.kerb.length)return
    const side=new T.BufferGeometry()
    side.setAttribute('position',new T.Float32BufferAttribute(this.kerb,3))
    if(this.sides){
      const metric=new Float32Array(this.kerb.length/3*2)
      metric.fill(-1)
      this.sides.forEach((value,i)=>metric[i]=value)
      side.setAttribute('uv',new T.BufferAttribute(metric,2))
    }
    const concrete=(outer:boolean)=>{
      if(this.sides)return retainingWall(m,night,plaza,this.surveyed,outer)
      const name=plaza?'station-kerb':outer?'outer-kerb':'concrete-kerb'
      let material=m.textures.get(name)
      if(!material){
        // 顶面和挡墙分别受光，避免把三角形的对角线印到侧墙上。
        const transparent=plaza||outer
        material=new T.MeshLambertMaterial({
          flatShading:true,vertexColors:true,side:T.DoubleSide,transparent,
          alphaTest:transparent?.002:0,forceSinglePass:true,
        })
        m.textures.set(name,material)
      }
      if(this.surveyed)material.userData.surveyedStreet='wall'
      return material
    }
    let material:T.Material|T.Material[]=concrete(false)
    if(plaza || this.edgeCoverage){
      // 站外鸟瞰还要随视野半径淡出。行车图只使用对应道路的累计里程权重。
      const rgba=new Float32Array(this.kerb.length/3*4)
      for(let i=0;i<rgba.length/4;i++){
        let fade=smooth(this.edgeCoverage?.[i]??1)
        if(plaza){
          const radius=Math.hypot(this.kerb[3*i],this.kerb[3*i+2])
          fade*=smooth((888-radius)/193)
          fade*=fade
        }
        rgba[i*4]=this.shade[i*3]
        rgba[i*4+1]=this.shade[i*3+1]
        rgba[i*4+2]=this.shade[i*3+2]
        rgba[i*4+3]=fade
      }
      side.setAttribute('color',new T.BufferAttribute(rgba,4))
      if(!plaza && this.edgeCoverage){
        material=streetLayers(side,this.walls,rgba,material,()=>concrete(true),4)
      }
    }else{
      side.setAttribute('color',new T.Float32BufferAttribute(this.shade,3))
    }
    side.setIndex(this.walls)
    if(this.sides && !plaza && !this.surveyed)side.computeVertexNormals()
    const face=new T.Mesh(side,material)
    if(this.sides)face.name='路堤挡墙及护栏'
    group.add(face)
  }
}

/** 把引桥第一排顶点放到原道路实际切出的横断面上。其余断面保持相同分点，
 *  这样桥栏、底板和坡面在弯道处仍共用路缘，不在端头立横墙。 */
function entranceRamp(surface:Pavement,portal:StationPassage,road:number[]){
  const {floor,inner,seam}=portal
  if(!seam?.length)return
  const origin=portal.end?4:1,other=portal.end?1:4
  const dx=road[origin]-road[other],dz=road[origin+2]-road[other+2]
  const run=Math.hypot(dx,dz)
  const half=road[0]*.5
  const rank=half>4.5?3:2
  const columns=seam.length/2
  const line=surface.xyz.length/3
  const start=surface.indices.length
  let distance=0
  let last:Edge|undefined
  let edges:Edge[]=[]
  for(let i=0;i<=floor.length;i+=6){
    const end=i===floor.length
    const here=end?inner:floor
    const j=end?0:i
    const x=i?here[j]*.001:road[origin]
    const y=here[j+1]*.001
    const z=i?here[j+2]*.001:road[origin+2]
    const k=end?i-6:i
    const sx=i?floor[k+3]*.001:-dz/run*half
    const sz=i?floor[k+4]*.001:dx/run*half
    const size=Math.hypot(sx,sz)
    if(last)distance+=Math.hypot(x-last.x,z-last.z)
    const section:Edge={x,y,z,half:size,rightX:sx/size,rightZ:sz/size,distance,junction:end?2:0}
    const boundary:Edge[]=[]
    for(let n=0;n<columns;n++){
      const side=2*seam[n*2]-1
      const h=i?y+floor[k+5]*.0005*side:seam[n*2+1]
      const a=surface.xyz.length/3
      surface.xyz.push(x+sx*side,h,z+sz*side)
      surface.uv.push(side*size,distance)
      surface.lanes.push(size,road[7],rank,section.junction)
      if(n && i)surface.indices.push(a-columns-1,a-columns,a-1,a-1,a-columns,a)
      if(n && n!==columns-1)continue
      const edge={...section,x:x+sx*side,y:h,z:z+sz*side}
      const prior=edges[boundary.length]
      if(prior)surface.skirt(prior,edge,0,0,.82,.82)
      boundary.push(edge)
    }
    edges=boundary
    last=section
  }
  const bottom=surface.kerb.length/3-line
  for(let i=line*3;i<surface.xyz.length;i+=3){
    surface.kerb.push(surface.xyz[i],surface.xyz[i+1]-.82,surface.xyz[i+2])
    surface.shade.push(.175,.191,.2)
  }
  for(let i=start;i<surface.indices.length;i++)surface.walls.push(bottom+surface.indices[i])
}

/** 洞口压在原路或与其接平的引道上。灯带、肩墙和洞顶沿实际进洞纵坡布置。 */
function stationPassages(group:T.Group,m:Materials,tiles:Record<string,GeoTile>,night:boolean,
  layers?:Map<GeoTile,T.ShaderMaterial>) {
  const approach=new Pavement()
  const shell=new Batch(m)
  const assembly=new T.Group()
  let count=0,guides=0,banks=0
  for(const tile of Object.values(tiles)){
    for(const portal of tile.stationPassages??[]){
      const {floor,inner,height,covered,compact,mode}=portal
      if(mode==='guide'){
        guides++
        continue
      }
      const i=floor.length-6
      const open={x:floor[i]*.001,y:floor[i+1]*.001,z:floor[i+2]*.001}
      const half=Math.hypot(floor[i+3],floor[i+4])*.001+portal.clearance*.001
      const inside={x:inner[0]*.001,y:inner[1]*.001,z:inner[2]*.001}
      if(mode==='ramp')entranceRamp(approach,portal,tile.r[portal.row])
      tunnelEntrance(shell,open,inside,half,height*.001,covered,compact,false,false,portal.through)
      if(portal.gallery)galleryLining(approach,shell,portal.gallery)
      if(portal.bank){
        const mound=streetCover(m,tiles,portal,night,layers)
        if(mound){
          assembly.add(mound)
          banks++
        }
      }
      count++
    }
  }
  if(!count && !guides)return
  assembly.name='站区公路洞门'
  assembly.userData.entrances=count
  assembly.userData.guides=guides
  assembly.userData.banks=banks
  approach.add(assembly,m,night,true)
  shell.finish(assembly,false,false)
  group.add(assembly)
}

export function buildPlazaStreets(group:T.Group,m:Materials,tiles:Record<string,GeoTile>,night:boolean,
  layers?:Map<GeoTile,T.ShaderMaterial>) {
  const levels=stationLevels(tiles)
  const supports=new Batch(m)
  let pillars=0
  for(const layer of levels){
    const {plan,index}=layer
    const surface=new Pavement(index===0 && !!plan?.sides?.length)
    const {segments}=paveLevel(layer,surface)
    if(!plan){
      surface.add(group,m,night,true,index)
      continue
    }
    // 同层分岔共用一片桥板，板底与路面使用相同的三角形，不把桥下的街道封成实体。
    if(index){
      const start=surface.kerb.length/3
      if(surface.coverage)surface.edgeCoverage=surface.coverage.slice()
      for(let i=0;i<surface.xyz.length;i+=3){
        surface.kerb.push(surface.xyz[i],surface.xyz[i+1]-.9,surface.xyz[i+2])
        surface.shade.push(.175,.191,.2)
      }
      for(const key of surface.indices)surface.walls.push(start+key)
    }
    const sides=plan.sides??[]
    for(let i=0;i<sides.length;i+=5){
      // 护栏和桥板复用同一组路缘顶点，避免毫米取整误差使斜向的翻边侵入路面。
      const start=sides[i]*3,stop=sides[i+2]*3
      const {xyz}=surface
      const dx=xyz[stop]-xyz[start],dz=xyz[stop+2]-xyz[start+2]
      const length=Math.hypot(dx,dz)
      if(!length)continue
      const point=(k:number):Edge=>({
        x:xyz[k],y:xyz[k+1],z:xyz[k+2],
        rightX:dz/length,rightZ:-dx/length,half:0,distance:0,junction:1,
      })
      const a=point(start),b=point(stop)
      // 挡墙石材按街边的同一米制坐标展开，避免每个三角面都从零重复。
      const metric=Math.abs(dx)>Math.abs(dz)?'x':'z'
      a.distance=a[metric]
      b.distance=b[metric]
      const first=sides[i+1]*.001,last=sides[i+3]*.001
      const base=surface.kerb.length/3
      if(!sides[i+4])surface.skirt(a,b,0,0,first,last)
      else{
        if(index){
          // 站区桥下常有斜穿的另一条街。护栏基座可以挑出，桥侧板仍须沿实际板边垂直到梁底。
          surface.skirt(a,b,0,0,first,last)
          surface.strip(a,b,0,.142,.135,0,.408)
        }else surface.strip(a,b,0,.142,.135,-first,.408,-last)
        surface.strip(a,b,.012,.123,.68,.105,.49)
      }
      if(surface.coverage){
        const mask=surface.edgeCoverage??=[]
        for(let vertex=base;vertex<surface.kerb.length/3;vertex+=2){
          mask[vertex]=surface.coverage[sides[i]]??1
          mask[vertex+1]=surface.coverage[sides[i+2]]??1
        }
      }
    }
    const columns=plan.columns??[]
    for(let i=0;i<columns.length;i+=4){
      const x=columns[i]*.001,z=columns[i+1]*.001
      const base=columns[i+2]*.001,cap=columns[i+3]*.001
      supports.pole(0x9ca6a8,x,(base+cap)*.5,z,1.48,cap-base)
      supports.pole(0x929da2,x,cap-.46,z,1.74,.65)
      pillars++
    }
    const frames=plan.frames??[]
    for(let i=0;i<frames.length;i+=7){
      const [x,z,base,u,v,foot,top]=frames.slice(i,i+7).map(value=>value*.001)
      const width=Math.hypot(u-x,v-z)+1.62
      const yaw=Math.atan2(z-v,u-x)
      supports.box(0x929da2,(x+u)*.5,top-.475,(z+v)*.5,width,.95,1.9,m.lit,yaw)
      supports.box(0xb7bfbb,(x+u)*.5,top-.13,(z+v)*.5,width+.06,.26,2.04,m.lit,yaw)
      for(const [a,b,y] of [[x,z,base],[u,v,foot]]){
        supports.pole(0x9ca6a8,a,(y+top-.77)*.5,b,1.48,top-y-.77)
        supports.pole(0x889395,a,top-1.11,b,1.74,.44)
        pillars++
      }
    }
    if(!index){
      surface.add(group,m,night,true,index)
    }else{
      const bridge=new T.Group()
      bridge.name='站区上跨道路'
      bridge.userData.segments=segments
      surface.add(bridge,m,night,true,index)
      group.add(bridge)
    }
  }
  let signs=0
  for(const tile of Object.values(tiles)){
    if(tile.stationEnds)signs+=streetSigns(supports,tile.stationEnds)
  }
  if(pillars || signs)supports.finish(group,false,false)
  stationPassages(group,m,tiles,night,layers)
  for(const [key,tile] of Object.entries(tiles)){
    if(!tile.stationDecks?.length)continue
    // 合流处共用新的铺装和桥缘。保留原桥下的箱梁、盖梁和有测量记录的柱位。
    const guides:Road[]=[],standalone:Road[]=[]
    for(const road of tile.stationDecks){
      const combined=levels[0].owner?.get(key)?.[road.rows[0]]
      if(combined){
        const flags=new Uint8Array(road.points.length/5).fill(REPLACED)
        guides.push({...road,street:{flags}})
      }else standalone.push(road)
    }
    for(const roads of [guides,standalone]){
      if(!roads.length)continue
      const ways:NonNullable<GeoTile['ways']>=roads.map((road,i)=>[i,0,road.points.length/5-1])
      const bridges=new T.Group()
      bridges.name=roads===guides?'站区桥梁及支座':'站区上跨道路'
      bridges.userData.segments=roads.reduce((total,deck)=>total+deck.points.length/5-1,0)
      buildStreets(bridges,m,{...tile,ways},roads,false,night)
      group.add(bridges)
    }
  }
}

/** 沿车道逐段闭合短隧道，两侧挡墙下接所在的三角网。洞口仅封边柱，保留机动车净空。 */
function underpass(surface:Pavement,beam:Batch,tile:GeoTile,a:Edge,b:Edge,first:boolean,last:boolean,low:boolean){
  const width=a.half+.25
  for(const sign of [-1,1]){
    const side=sign*width
    const base=(edge:Edge)=>{
      const [x,,z]=at(edge,side+sign*.44)
      return Math.min(-.9,(groundAt(tile,x,z)??edge.y-16)-edge.y-.37)
    }
    surface.strip(a,b,side,.44*sign,5.46,base(a),.45,base(b))
    for(const portal of [first?a:null,last?b:null]){
      if(!portal)continue
      const foot=base(portal)
      beam.at(...at(portal,side+sign*.21),Math.atan2(-portal.rightZ,portal.rightX))
      beam.box(0xb9bdbb,0,(5.5+foot)/2,0,.52,5.5-foot,.28)
      for(let j=0;j<7;j++)beam.box(j%2?0x363b3e:0xf7ba39,0,.38+j*.32,0,.54,.32,.302)
      beam.at()
    }
  }
  const dx=b.x-a.x,dz=b.z-a.z
  const length=Math.hypot(dx,b.y-a.y,dz)
  const slope=Math.atan2(b.y-a.y,Math.hypot(dx,dz))
  beam.at((a.x+b.x)/2,(a.y+b.y)/2,(a.z+b.z)/2,Math.atan2(-dx,-dz),1,slope)
  beam.box(0x9ca5a7,0,5.27,0,2*width+.93,.48,length+.24)
  if(!low)for(const side of [-2.7,2.7])beam.box(0xffedc4,side,4.995,0,.14,.08,2.7,beam.m.flat)
  beam.at()
}

/** 仅切掉连接步道的部分。护栏端柱跟随纵坡，开口跨两个路面分段时仍只留一个缺口。 */
export function guardSections(a:Edge,b:Edge,center:number,half:number){
  const edge=(distance:number)=>{
    const t=(distance-a.distance)/(b.distance-a.distance)
    return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t,
      rightX:a.rightX+(b.rightX-a.rightX)*t,rightZ:a.rightZ+(b.rightZ-a.rightZ)*t,
      coverage:(a.coverage??1)*(1-t)+(b.coverage??1)*t,
      half:a.half+(b.half-a.half)*t,distance,junction:0}
  }
  const parts:[Edge,Edge][]=[]
  if(a.distance<center-half)parts.push([a,edge(center-half)])
  if(b.distance>center+half)parts.push([edge(center+half),b])
  return parts
}

/** 仅在连续路堤接回普通地面时放低护栏。按全路段编号检查，不把街区边界当作端头。 */
export function bankGuardEnds(road:Road,i:number,sign:number){
  if(!road.street || road.gates || road.bridge || (sign>0 && road.rank>=4))return 0
  const mask=sign<0?LEFT_BANK:RIGHT_BANK
  const flags=road.street.flags
  const points=road.points
  if(!(flags[i-1]&mask) || points[i*5+3]-points[i*5-2]<195)return 0
  if((flags[i-1]&(ON_BRIDGE|REPLACED)) || ((points[i*5+4]|points[i*5-1])&RAISED_DECK))return 0
  const blocked=ON_BRIDGE|REPLACED|(sign<0?NO_LEFT:NO_RIGHT)
  const start=i>1 && !(flags[i-2]&(mask|blocked)) && !(points[i*5-6]&RAISED_DECK)
  const end=i+1<points.length/5 && !(flags[i]&(mask|blocked)) && !(points[i*5+9]&RAISED_DECK)
  // 单段高差两侧都无护栏时保留该段的保护高度，不能两头同时放低。
  if(start && (flags[i]&mask))return 1
  if(end && i>1 && (flags[i-2]&mask))return 2
  return 0
}

/** 超出地图范围的公路沿最后一小段自然接回航片，真实的回车场和隧道保持完整。 */
export function streetSection(road:Road,i:number){
  const edge=edgeAt(road,i)
  if(road.street){
    // 庭院的上层便道沿原建筑边缘接平，末端采用楼面本身的精度。
    edge.snap=!(road.street.courtEntry && i===road.points.length/5-1)
    if(road.one && road.rank>=3 && !road.dirt && i>0 && i<road.points.length/5-1){
      const blocked=road.street.flags[i-1]|road.street.flags[i]
      edge.median=!(blocked&NO_LEFT)
    }
    if(road.street.stripe){
      // 只调整沥青上的标线。灯具、护栏和车辆仍按本路的实际里程定位。
      const [shift,first,last]=road.street.stripe
      edge.paintDistance=edge.distance+shift
      edge.keepStripe=i<first || i>=road.points.length/5-last
    }
    const end=road.street.outside
    const fade=road.street.fadeRange
    if(end || fade){
      const startGap=(fade?.[0]??(end && end&1?0:Infinity))+edge.distance
      const endGap=(fade?.[1]??(end && end&2?0:Infinity))+road.points.at(-2)!*.01-edge.distance
      edge.coverage=Math.min(1,Math.min(startGap,endGap)/83)
      // 路口的颜色可以随另一条路过渡，护栏退距和路灯位置仍服从原路的出图距离。
      edge.clippedEnd=edge.coverage<.76
      if(end && ((i===0 && (end&1)) || (i===road.points.length/5-1 && (end&2))))edge.keepStripe=true
    }
    const adjusted=road.street.fadeNodes?.get(i)
    if(adjusted!==undefined)edge.coverage=adjusted
    const entrances=road.street.entrances
    if(entrances){
      const startGap=entrances&1 ? edge.distance : Infinity
      const endGap=entrances&2 ? road.points.at(-2)!*.01-edge.distance : Infinity
      const gap=Math.min(startGap,endGap)
      if(gap<16)edge.portalShade=1-gap/16
    }
  }
  return edge
}

/** 桥墩随铺装按实体复核。树木和楼体仍使用普通材质，避免共用材质改变其他地景的裁切。 */
function supportMaterial(m:Materials) {
  const key='已复核公路支座'
  let concrete=m.textures.get(key)
  if(!concrete){
    concrete=new T.MeshLambertMaterial()
    concrete.userData.surveyedStreet='support'
    m.textures.set(key,concrete)
  }
  return concrete
}

/** 近景和远景共用实际落地的桥墩、门架和偏心支座。 */
export function streetSupports(b:Batch,support:T.Material,street:NonNullable<Road["street"]>,i:number,rule:number,coverage=1){
  if(rule&NO_POST)return
  const placed=street.posts?.get(i)
  const span=street.frames?.get(i)
  const bent=street.bents?.get(i)
  if(!placed && !span && !bent)return
  b.opacity=smooth(coverage)
  if(placed){
    const [x,z,foot,top]=placed
    b.pole(0xa0a19d,x,(top+foot)*.5,z,1.38,top-foot,support)
  }
  if(span){
    const [x,z,base,u,v,foot,top]=span
    const angle=Math.atan2(z-v,u-x)
    const width=Math.hypot(u-x,v-z)+1.55
    b.box(0x9b9f9e,(x+u)*.5,top-.38,(v+z)*.5,width,.76,1.64,support,angle)
    b.box(0xb7bbb8,(x+u)*.5,top-.115,(v+z)*.5,width+.06,.164,1.77,support,angle)
    for(const [sx,sz,bottom] of [[x,z,base],[u,v,foot]]){
      b.pole(0xa0a19d,sx,(top+bottom-.63)*.5,sz,1.38,top-bottom-.63,support)
      b.pole(0x909897,sx,top-.91,sz,1.54,.48,support)
    }
  }
  if(bent){
    const concrete=[0x9b9e99,0xb7b9b3,0x737e7f]
    for(const [x,y,z,angle,width,height,depth,style] of bent){
      b.box(concrete[style],x*.001,y*.001,z*.001,width*.001,height*.001,depth*.001,support,angle*.000001)
    }
  }
  b.opacity=1
}

export function buildStreets(group:T.Group,m:Materials,tile:GeoTile,roads:Road[]|undefined,low:boolean,night:boolean,stoneWalls=false,margins?:number[]) {
  const {signs,abutments,wallFeet}=tile.streetSites??{}
  if(!roads || (!tile.ways && !tile.junctions && !tile.roadbed && !signs && !abutments && !wallFeet))return
  const surveyed=!!roads[0]?.street
  const streets=new Pavement(stoneWalls,surveyed)
  let tunnels:Pavement|undefined
  const bridges=new Batch(m)
  const b=new Batch(m)
  const support=surveyed?supportMaterial(m):m.lit
  if(signs)streetSigns(b,signs)
  if(abutments)addAbutments(streets,abutments)
  if(wallFeet)addAbutments(streets,wallFeet)
  if(tile.junctions)addJunctions(streets,tile.junctions,low,b,margins)
  if(tile.roadbed)addCutWalls(streets,tile.roadbed)
  for(const [id,from,to] of tile.ways??[]) {
    const road=roads[id]
    if(road.retired)continue
    const base=road.underpass?(tunnels??=new Pavement(stoneWalls,surveyed)):streets
    const line=road.lanes*(road.one?1:-1)
    const primary=road.rank>=3
    const kerb=primary?.28:.15
    let previous=streetSection(road,from)
    const endpoint=road.points.length/5-1
    const roundStart=!road.street && !road.bridge && !primary && (road.points[4]&4)
    const roundEnd=!road.street && !road.bridge && !primary && (road.points[5*endpoint+4]&4)
    if(from===0 && roundStart)base.endCap(previous,previous.half,-1,b,Math.max(1.6,(road.banks?.[0]?.[2]??0)*.01))
    if(road.street?.mouths)for(const mouth of road.street.mouths){
      if(mouth.side<0?from===0:to===endpoint)buildStreetMouth(bridges,road,mouth,low)
    }
    let begin=true
    for(let i=from+1;i<=to;i++) {
      const edge=streetSection(road,i)
      const rule=road.street?.flags[i-1]??0
      const replaced=!!(rule&REPLACED)
      const half=edge.half
      if(!replaced){
        if(begin)base.append(previous,line,road.dirt?-1:road.rank,true)
        base.append(edge,line,road.dirt?-1:road.rank,false)
      }
      begin=replaced
      const quayStart=road.street?.quayStart
      if(quayStart!==undefined && i>quayStart){
        // 码头承台已有梁、板和桩。只画铺装的薄边及接岸第一段的收口。
        if(!replaced){
          const depth=quayStart && i===quayStart+1?1.65:.49
          for(const sign of [-1,1])base.skirt(previous,edge,sign*previous.half,sign*half,depth,.49)
        }
        previous=edge
        continue
      }
      const clear=!edge.junction && !previous.junction && !edge.portalShade && !previous.portalShade
      const flags=road.points[5*i+4]
      const section=flags|road.points[5*i-1]
      const elevated=road.bridge || !!(section&RAISED_DECK) || !!(rule&ON_BRIDGE)
      if(road.underpass)underpass(base,bridges,tile,previous,edge,i===1,i===endpoint,low)
      const span=road.overpass
      const reinforced=span && edge.distance>span.from && previous.distance<span.to
      if(reinforced)roadBoxGirder(bridges,road,span,previous,edge,low,rule)
      const water=road.waterBridge
      if(water && edge.distance>water.from && previous.distance<water.to){
        riverHighway(bridges,road,water,previous,edge)
      }
      const outer=edge.clippedEnd || previous.clippedEnd
      const fittings=clear && primary && !low && !outer && !(section&NO_OVERHEAD) && !(rule&NO_LIGHT)
      const crossing=(spacing:number,phase=0)=>
        Math.floor((edge.distance+phase)/spacing)!==Math.floor((previous.distance+phase)/spacing)
      if(fittings && crossing(41,8))column(b,m,edge,half,night)
      if(fittings && road.name && crossing(635,391)){
        b.at(...at(edge,half+.39),Math.atan2(-edge.rightZ,edge.rightX))
        b.pole(0x677985,0,3.54,0,.192,7.18,m.metal)
        b.box(0x788b91,-2.73,6.51,.03,5.63,.18,.2,m.metal)
        b.box(0x8d999e,-3.45,6.59,.01,4.74,1.73,.16,m.metal)
        b.panel(roadSign(m,road),-3.45,6.59,.112,4.69,1.67)
        b.at()
      }
      // 山城的接线可能已离开轨道的限高范围，仍高出坡面数米。底板接在原有路侧墙下缘。
      const ledge=road.street?0:kerb
      if(!replaced && elevated)base.deck(previous,edge,ledge,STREET_DECK_DEPTH)
      else if(!replaced && !(section&NEAR_RAIL)){
        const exposed=(point:Edge)=>point.y-(groundAt(tile,point.x,point.z)??point.y)>1.7
        if(exposed(previous) || exposed(edge))base.deck(previous,edge,ledge,1.92)
      }
      const relocation=road.pierSites?.[i]
      if(road.street){
        streetSupports(b,support,road.street,i,rule,edge.coverage)
      }else if(relocation?.length){
        const [meter,across,base]=relocation
        const site=roadPose(road,meter*.01,0)
        const offset=across*.01,top=site.y-.5,foot=base*.01
        b.pole(0xa0a19d,site.x-site.dz*offset,(top+foot)*.5,site.z+site.dx*offset,1.38,top-foot)
        if(Math.abs(offset)>half-.93){
          // 侧移到桥缘的墩帽与桥板同厚，不向下侵占较低车道的净高。
          const end=offset+Math.sign(offset)*.86
          const start=Math.sign(offset)*Math.max(0,half-1.65)
          b.at(site.x,site.y,site.z,Math.atan2(-site.dx,-site.dz))
          b.box(0xa2a39f,(start+end)*.5,-.59,0,Math.abs(end-start),.58,1.72)
          b.at()
        }
      }else if(!relocation && elevated && !(rule&NO_POST) && !(flags&NO_ROAD_PIER) && crossing(26)) {
        const ground=groundAt(tile,edge.x,edge.z)??edge.y-9
        const rise=edge.y-ground-.26
        if(rise>1)b.pole(0xa0a19d,edge.x,ground+rise*.5,edge.z,1.38,rise+.48)
      }
      if(replaced){
        previous=edge
        continue
      }
      const baseLevel=(point:Edge,sign:number)=>{
        if(elevated)return -STREET_DECK_DEPTH
        return -streetWallDepth(tile,road,i,point,sign)
      }
      if(!road.street && i===1 && !roundStart)base.closeSection(previous,previous.half+kerb,baseLevel(previous,-1),baseLevel(previous,1))
      if(!road.street && i===endpoint && !roundEnd)base.closeSection(edge,edge.half+kerb,baseLevel(edge,-1),baseLevel(edge,1))
      const startWidth=road.street && i>1 && (road.street.flags[i-2]&REPLACED)?JUNCTION_KERB:kerb
      // 接岸坡道没有外挑路缘。最后一段逐渐收窄，末端与坡道侧板共边。
      const endWidth=i===quayStart?0:road.street && i<endpoint && (road.street.flags[i]&REPLACED)?JUNCTION_KERB:kerb
      for(const sign of [-1,1]){
        const start=previous.half*sign,end=edge.half*sign
        if(margins && !elevated && !outer && !road.underpass){
          margins.push(previous.x+previous.rightX*start,previous.z+previous.rightZ*start,
            edge.x+edge.rightX*end,edge.z+edge.rightZ*end)
        }
        if(rule&(sign<0?NO_LEFT:NO_RIGHT)){
          base.skirt(previous,edge,start,end,-baseLevel(previous,sign),-baseLevel(edge,sign))
          continue
        }
        const rank=road.street && road.dirt?-1:road.rank
        const raised=!outer && rank>=1 && (road.street || clear)
        const height=raised ? (road.street ? .115 : .12) : 0
        const tone=kerbTone(rank)
        const width=startWidth===endWidth?sign*startWidth:[sign*startWidth,sign*endWidth] as [number,number]
        const closures=road.street?.kerbEnds?.get(i-1)??0
        const caps=sign<0?closures&3:closures>>2
        const bank=!!(rule&(sign<0?LEFT_BANK:RIGHT_BANK))
        if(elevated && road.street){
          base.skirt(previous,edge,start,end,STREET_DECK_DEPTH,STREET_DECK_DEPTH)
          if(height>0)base.strip(previous,edge,start,width,height,0,tone,0,end,caps)
        }else if(caps && !bank && i!==quayStart){
          base.loweredKerb(previous,edge,start,width,height,baseLevel(previous,sign),tone,baseLevel(edge,sign),end,caps)
        }else base.strip(previous,edge,start,width,height,baseLevel(previous,sign),tone,baseLevel(edge,sign),end,caps)
        const continuous=bank || (elevated && (!!road.street || !!(flags&ROAD_BRIDGE_JOIN) || !!(reinforced && span.continuous)))
        if(outer || (!clear && !continuous) || !(elevated || bank || primary) || flags&NO_ROADSIDE_FENCE)continue
        const startMargin=start+sign*.136,margin=end+sign*.136
        const guard=bank && !elevated?bankGuardEnds(road,i,sign):0
        const foot=height+.003
        const tip=foot+.198
        if(low){
          if(continuous && !road.gates){
            const bottom=bank?height:.105
            base.strip(previous,edge,start,width,guard===1?tip:.695,bottom,.36,bottom,end,guard,guard===2?tip:.695)
          }
          continue
        }
        if(elevated || bank || (sign>0 && road.rank>=4)){
          const gate=road.gates?.find(g=>g.side===sign && previous.distance<g.meter+g.half && edge.distance>g.meter-g.half)
          if(gate){
            for(const [a,c] of guardSections(previous,edge,gate.meter,gate.half)){
              base.strip(a,c,sign*(a.half+.136)-.056,.12,.765,.567,.48,.567,sign*(c.half+.136)-.056)
              for(const point of [a,c]){
                if(point===previous)continue
                b.opacity=smooth(point.coverage??1)
                b.box(0x818b93,...at(point,sign*(point.half+.136),.44),.089,.793,.083,m.metal)
              }
            }
            b.opacity=1
            continue
          }
          base.strip(previous,edge,startMargin-.056,.12,guard===1?tip:.765,guard===1?foot:.567,
            .48,guard===2?foot:.567,margin-.056,guard,guard===2?tip:.765)
          b.opacity=smooth(edge.coverage??1)
          if(guard!==2)b.box(0x818b93,...at(edge,margin,.44),.089,.793,.083,m.metal)
          if(guard===2 || crossing(17))b.box(0xe4c173,...at(edge,margin,guard===2?tip:.8),.115,.123,.123,m.flat)
          if(elevated && (section&NEAR_RAIL)){
            const a=at(previous,startMargin,.44),c=at(edge,margin,.44)
            b.opacity=roadOpacity(previous,edge)
            b.box(0x818b93,(a[0]+c[0])*.5,(a[1]+c[1])*.5,(a[2]+c[2])*.5,.089,.793,.083,m.metal)
          }
          b.opacity=1
        } else if(road.one && sign<0 && !road.street?.medianOnly?.has(i-1)) {
          // 斜交口上方的隔离栏宽于收口处的路缘石，保持地图原有的隔离栏开口。
          base.strip(previous,edge,startMargin-.066,.132,.408,.148,.31,.148,margin-.066)
        }
      }
      previous=edge
    }
    if(to===endpoint && roundEnd)base.endCap(previous,previous.half,1,b,Math.max(1.6,(road.banks?.[endpoint]?.[2]??0)*.01))
  }
  streets.add(group,m,night)
  if(tunnels){
    tunnels.shelter=Array(tunnels.xyz.length/3).fill(1)
    tunnels.add(group,m,night)
  }
  bridges.finish(group,!low,true)
  b.finish(group,false,true)
}
