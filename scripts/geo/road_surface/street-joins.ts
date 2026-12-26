/** 同层直行接缝。横纵坐标的分组键取自原图厘米网格。 */
export interface End {point:number;direction:1|-1;row:number}

export function* joinedEnds(ends:Map<string,End[]>,roads:{one:boolean}[],point:(i:number)=>number[]) {
  for(const group of ends.values()){
    if(group.length!==2)continue
    const [a,b]=group
    if(a.row===b.row || (a.direction===b.direction && roads[a.row].one && roads[b.row].one))continue
    const [x,y,z]=point(a.point),[u,v,w]=point(b.point)
    if(Math.abs(y-v)>=.05)continue
    const first=point(a.point+a.direction),second=point(b.point+b.direction)
    const ax=first[0]-x,az=first[2]-z,bx=second[0]-u,bz=second[2]-w
    const lengthA=Math.hypot(ax,az),lengthB=Math.hypot(bx,bz)
    if(lengthA<1 || lengthB<1 || ax*bx+az*bz>-.94*lengthA*lengthB)continue
    yield [a,b] as const
  }
}
