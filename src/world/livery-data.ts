export type ImagePart='front'|'window'|'window-number'|'door'|'cab'
type Center=[number,number]
type Display=[number,number,number,number]
export interface Vehicle {
  front:string
  side:string
  lamp:Center
  tail?:Center
  display:Display
  shoulder?:Center
}

/** 图片坐标从左上角开始。灯具是中心点，车次屏是外缘矩形。 */
export const vehicles:Record<string,Vehicle>={
  dl201:{front:'dl201',side:'dl201',lamp:[.425,.749],tail:[.233,.828],display:[.266,.159,.621,.24]},
  dl202:{front:'dl202',side:'qd4',lamp:[.085,.824],tail:[.2,.66],display:[.233,.196,.794,.257]},
  cq1:{front:'cq1',side:'sy2',lamp:[.135,.77],display:[.091,.117,.522,.201]},
  cq2:{front:'cq2',side:'cq2',lamp:[.159,.607],display:[.182,.13,.399,.178],shoulder:[.14,.18]},
  cq3:{front:'cq3',side:'cq2',lamp:[.17,.76],tail:[.11,.75],display:[.165,.143,.397,.195]},
  cq3b:{front:'cq3',side:'cq2',lamp:[.17,.76],tail:[.11,.75],display:[.165,.143,.397,.195]},
  cq4:{front:'cq4',side:'qd4',lamp:[.132,.636],tail:[.197,.92],display:[.37,.147,.625,.195]},
  cq5:{front:'cq5',side:'qd4',lamp:[.15,.645],display:[.381,.151,.638,.19]},
  cq6:{front:'cq6',side:'sy2',lamp:[.13,.7],display:[.102,.123,.567,.19]},
  cq6b:{front:'cq6',side:'sy2',lamp:[.13,.7],display:[.102,.123,.567,.19]},
  cq9:{front:'cq9',side:'qd4',lamp:[.161,.634],tail:[.2,.932],display:[.365,.131,.613,.178]},
  cq10:{front:'cq10',side:'qd4',lamp:[.148,.637],display:[.377,.152,.62,.197]},
  cq15:{front:'cq15',side:'qd6',lamp:[.29,.58],display:[.285,.039,.72,.103],shoulder:[.145,.136]},
  cq18:{front:'cq18',side:'qd4',lamp:[.35,.633],display:[.391,.142,.621,.185]},
  cqgb:{front:'cq6',side:'sy2',lamp:[.13,.7],display:[.102,.123,.567,.19]},
  cqloop:{front:'cqloop',side:'qd4',lamp:[.135,.635],display:[.376,.144,.618,.188]},
  cqjt:{front:'cqjt',side:'qd6',lamp:[.318,.811],display:[.378,.121,.721,.176],shoulder:[.148,.17]},
  cqbt:{front:'cqbt',side:'qd6',lamp:[.25,.58],display:[.412,.072,.589,.133],shoulder:[.16,.19]},
  dl1: {front:'dl1-depot',side:'sy2',lamp:[.122,.700],tail:[.106,.628],display:[.154,.173,.391,.22],shoulder:[.123,.17]},
  dl2: {front:'dl2', side:'dl2',lamp:[.155,.692],tail:[.172,.684],display:[.203,.164,.478,.215]},
  dl3: {front:'dl3', side:'dl3',lamp:[.184,.680],display:[.237,.178,.735,.24]},
  dl3b:{front:'dl3', side:'dl3',lamp:[.184,.680],display:[.237,.178,.735,.24]},
  dl5: {front:'dl5', side:'sy2',lamp:[.131,.672],tail:[.118,.69],display:[.351,.103,.65,.16]},
  dl12:{front:'dl12',side:'dl12',lamp:[.139,.696],tail:[.184,.713],display:[.28,.074,.72,.161]},
  dl13:{front:'dl13',side:'dl13',lamp:[.17,.71],display:[.30,.083,.70,.166]},
  sy1: {front:'sy1', side:'sy2',lamp:[.177,.723],tail:[.168,.74],display:[.211,.105,.485,.18]},
  sy2: {front:'sy2', side:'sy2',lamp:[.156,.686],display:[.177,.164,.42,.233]},
  sy3: {front:'sy3', side:'sy2',lamp:[.173,.716],tail:[.162,.72],display:[.173,.127,.42,.179]},
  sy4: {front:'sy4', side:'sy2',lamp:[.262,.738],tail:[.254,.682],display:[.198,.14,.439,.188]},
  sy9: {front:'sy9', side:'sy2',lamp:[143/1024,768/1088],display:[.37,.11,.63,.164],shoulder:[.14,.167]},
  sy10:{front:'sy10',side:'sy2',lamp:[.149,.692],tail:[.174,.668],display:[.368,.112,.655,.163]},
  qd1: {front:'qd1', side:'qd8',lamp:[.172,.716],display:[.29,.08,.71,.16],shoulder:[.115,.12]},
  qd2: {front:'qd2', side:'qd8',lamp:[.098,.715],display:[.365,.071,.635,.137],shoulder:[.15,.17]},
  qd3: {front:'qd3', side:'qd3',lamp:[.178,.861],display:[.363,.1,.656,.203]},
  qd4: {front:'qd4', side:'qd4',lamp:[.118,.756],display:[.152,.139,.495,.19],shoulder:[.15,.13]},
  qd6: {front:'qd6', side:'qd6',lamp:[.176,.714],display:[.158,.101,.408,.136],shoulder:[.115,.10]},
  qd8: {front:'qd8', side:'qd8',lamp:[.168,.676],display:[.353,.1,.66,.141],shoulder:[.15,.16]},
  qd11:{front:'qd11',side:'qd11',lamp:[.161,.704],display:[.334,.111,.665,.174]},
  qd13:{front:'qd13',side:'qd13',lamp:[.152,.789],tail:[.16,.764],display:[.355,.13,.648,.196]},
}

export function imageName(lineId:string,part:ImagePart) {
  const vehicle=vehicles[lineId]
  return `${part==='front'?vehicle.front:vehicle.side}-${part}`
}

const restoredShells=new Set(['sy9','sy1','dl5','cq6'])

/** 保留制作时的旧实拍，运行时只获取选中车型的一张车头底色图。 */
export function frontImage(lineId:string){
  const folder=restoredShells.has(vehicles[lineId].front)?'coachwork':'fleet-hd'
  return '/world/'+folder+'/'+imageName(lineId,'front')+'.webp'
}
