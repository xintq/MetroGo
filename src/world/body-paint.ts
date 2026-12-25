/** 车身颜色独立于地图标识。所有尺寸为相对于轨面的米数。 */
export interface Stripe {
  color:number
  y:number
  height:number
}
export interface Finish {
  waist?:Stripe
  header?:Stripe
  edge?:Stripe
  pattern?:'ripple'|'dots'|'swoosh'
  windows?:number
  doors?:number
  breakAtDoors?:boolean
  glassDivider?:number
  lowerAccent?:number
}

const crimson=0xdd2532
const iron=0x21303a
const redRapid={waist:{color:0xd43b2c,y:1.395,height:.307}}
const purpleRapid={waist:{color:0x40398b,y:1.802,height:.223},header:{color:0x343581,y:3.458,height:.204},windows:iron}
const greyTrain={windows:0x343d46}
const expressBlue=0x839fc0

const blueMonorail:Finish={waist:{color:0x154897,y:1.55,height:.273},header:{color:0x16458b,y:3.47,height:.225}}
const pinkMetro:Finish={waist:{color:0xe75d89,y:1.698,height:.182},windows:iron,breakAtDoors:true,pattern:'dots'}

export const finishes:Record<string,Finish>={
  dl201:{windows:0x361915,doors:0xc66903,waist:{color:0xb7670e,y:1.44,height:.064},header:{color:0xbd843c,y:2.81,height:.1}},
  dl202:{windows:0x19262c,doors:0x182228,waist:{color:0x1687ce,y:.65,height:.108},header:{color:0x1687ce,y:2.732,height:.109},lowerAccent:0x1870a9},
  cq1:{waist:{color:0xf2495d,y:1.698,height:.182},windows:iron,breakAtDoors:true,pattern:'dots'},
  cq2:{waist:{color:0x168a33,y:1.642,height:.223},header:{color:0x168a33,y:3.478,height:.2},
    edge:{color:0x985e3c,y:1.426,height:.035},pattern:'ripple'},
  cq3:blueMonorail,cq3b:blueMonorail,
  cq4:{waist:{color:0xe98a26,y:1.627,height:.231},edge:{color:0xab531f,y:1.862,height:.052},windows:iron,breakAtDoors:true},
  cq5:{waist:{color:0x1895c9,y:1.643,height:.235},edge:{color:0x87c9e2,y:1.881,height:.048},windows:iron,breakAtDoors:true},
  cq6:pinkMetro,cq6b:pinkMetro,cqgb:pinkMetro,
  cq9:{waist:{color:0x962751,y:1.582,height:.239},windows:0x303943,breakAtDoors:true},
  cq10:{waist:{color:0x6a4198,y:1.639,height:.23},edge:{color:0xae94c9,y:1.87,height:.057},windows:iron,breakAtDoors:true},
  cq15:{waist:{color:0x224e7b,y:1.602,height:.174},edge:{color:0x54a4cb,y:1.81,height:.092},windows:iron,pattern:'swoosh'},
  cq18:{waist:{color:0x0cbcbd,y:1.802,height:.087},header:{color:0x0eafb3,y:3.427,height:.061},
    edge:{color:0x0eafb3,y:1.904,height:.036},windows:iron,lowerAccent:0x0caeb1},
  cqloop:{waist:{color:0xaa993d,y:1.64,height:.201},edge:{color:0xe7c609,y:1.875,height:.063},windows:iron,breakAtDoors:true},
  cqjt:{waist:{color:0x926049,y:1.848,height:.038},windows:0x073b99,doors:0x073b99},
  cqbt:{waist:{color:0x5074ae,y:1.638,height:.215},edge:{color:0x69afcd,y:1.85,height:.073},windows:0x21313f},
  dl1:{waist:{color:0x148448,y:1.838,height:.253},windows:0x243441},
  dl2:{waist:{color:0x138fc1,y:1.839,height:.232},windows:0x314555},
  dl3:redRapid,dl3b:redRapid,
  dl5:{waist:{color:0xc92534,y:1.861,height:.212},windows:iron},
  dl12:purpleRapid,
  dl13:{waist:{color:0xdab32e,y:1.868,height:.181}},
  // 参考用户提供的 1 号线模型，红色车顶包边约占 12%，腰线约占 7%。
  sy1:{waist:{color:crimson,y:1.651,height:.186},header:{color:crimson,y:3.516,height:.31},
    windows:0x22292f,glassDivider:0xd9dfe1},
  sy2:{waist:{color:0xf38b19,y:1.808,height:.206},windows:0x283944},
  sy3:greyTrain,
  sy4:{waist:{color:0x693690,y:1.839,height:.21},windows:0x323845},
  sy9:{waist:{color:0x1862b4,y:1.84,height:.218},windows:0x263645},
  sy10:{waist:{color:0x84b93e,y:1.84,height:.218},windows:0x303a3e},
  qd1:{waist:{color:0xf1bc34,y:1.505,height:.23},windows:0x293740},
  qd2:{waist:{color:0xc31e39,y:1.505,height:.23},windows:0x293740},
  // 3 号线取自四方样车。深蓝窗带下还有一条止于门边的橙色细线。
  qd3:{waist:{color:0xd4641b,y:1.72,height:.059},header:{color:0x639dcc,y:3.456,height:.076},
    windows:0x205779,doors:0x266186,breakAtDoors:true},
  qd4:{waist:{color:0x72c8ac,y:1.917,height:.19},windows:0x51575a},
  qd6:{windows:0x21272f,doors:0x7d9bb8,lowerAccent:0x829ebb},
  qd8:{waist:{color:0xc44977,y:1.504,height:.249},breakAtDoors:true,header:{color:0xd5829e,y:3.413,height:.101}},
  qd11:{header:{color:expressBlue,y:3.404,height:.146}},
  qd13:{waist:{color:0x309895,y:1.761,height:.195}},
}
