"""多层立交的独立道路控制点。用 OSM way 编号锁定上下层，不以两条公路相交时的采样高低推断。"""
import numpy as np
from scipy.spatial import cKDTree
from yuao import YUAO
from quays import dock_roads


def source_arms(net, index):
    nodes = (net.head[index],net.tail[index])
    return {way for row in nodes
            for way,*_ in net.arms[net.osm.query(net.xy[row]+net.offset)[1]]}


def huanghuayuan(net):
    """黄花园大桥南岸两条上桥匝道在 478367639 合流，共用主桥的三层桥面。"""
    main, ramps = (369, (846, 856)) if net.line == "cq2" else (4, (594, 605))
    surface = np.arange(net.head[main], net.head[main] + 55)
    if net.roads[main]["name"] != "黄花园大桥":
        raise ValueError(f"{net.line} 黄花园大桥的主桥编号已变更")
    begin = net.xy[surface[:-1]]
    axis = np.diff(net.xy[surface], axis=0)
    length2 = np.sum(axis**2, axis=1)
    for k, way in zip(ramps, (176330525, 43546530), strict=True):
        indices = np.arange(net.head[k], net.tail[k] + 1)
        xy = net.xy[indices]
        if way not in source_arms(net,k) or np.linalg.norm(xy[-1] - net.xy[surface[37]]) > 1.6:
            raise ValueError(f"{net.line} 黄花园大桥 {way} 号匝道与桥头位置不符")
        # 末端两幅路在路缘处先相交。沿匝道逐点投到主桥，保留主桥原来的纵坡。
        delta = xy[:, None, :] - begin[None, :, :]
        along = np.clip(np.sum(delta * axis, axis=2) / length2, 0, 1)
        distance = np.linalg.norm(delta - along[:, :, None] * axis, axis=2)
        closest = distance.argmin(axis=1)
        fraction = along[np.arange(len(indices)), closest]
        level = net.y[surface[closest]] + fraction * np.diff(net.y[surface])[closest]
        progress = net.m[indices] / net.m[indices[-1]]
        blend = np.clip((progress - 0.52) / 0.34, 0, 1)
        blend = blend**2 * (3 - 2 * blend)
        ramp = net.y[indices[0]] + (level[-1] - net.y[indices[0]]) * progress
        yield indices, ramp * (1 - blend) + level * blend


def interchange_levels(net):
    """用道路两端同时出现的 OSM way 识别立交，避免按地面投影误接不同层的匝道。"""
    levels = np.zeros(len(net.roads),np.int8)
    if net.line=="dl3":
        # 550970661 东联路在两幅西南路跨线桥上方继续向南，与西南路辅路
        # 近乎平行。桥头前后与辅路的重合投影都属于桥孔，不是合流车道。
        assert net.roads[2541]["name"]=="东联路"
        assert net.roads[2748]["name"]=="西南路辅路"
        assert all(net.roads[i]["name"]=="西南路" for i in [583,584,2656,2657])
        levels[2541] = 1
        levels[[583,584,2656,2657,2748]] = -1
    elif net.line in ("cq2","cq10"):
        # 滨江路往隧道及隧道出口的两条匝道各有一组接线，两组道路投影多次相交。
        lower = {1324001438,1324001436,1256840000,1375242613}
        upper = {1256839997,1324001441,1375242615,1375242617}
        for k,r in enumerate(net.roads):
            if not r["bridge"]:
                continue
            shared = None
            for n in (net.head[k],net.tail[k]):
                distance,idx = net.osm.query(net.xy[n]+net.offset)
                ways = {way for way,*_ in net.arms[idx] if distance<.11}
                shared = ways if shared is None else ways & shared
            if shared & lower:
                levels[k] = -1
            if shared & upper:
                levels[k] = 1
    elif net.line=="cq3":
        # 四新路两条匝道在 3349.05、-20323.55 的地面共点后分流。
        # 体育路隧道端的两条高架接线从其上方跨过，不能在投影交点处下落。
        for i,way in [(283,176512370),(2789,1583060156),(1398,816355242),(1399,699924629)]:
            assert way in source_arms(net,i)
        levels[[283,2789]] = -1
        levels[[1398,1399]] = 1
    elif net.line=="cq4":
        # 渝康大道转出的短匝道与高速只有路肩相叠，但也必须跟着主桥从高速上方走。
        for i,way in [(52,1051992782),(1216,628809641),(705,205383782)]:
            assert way in source_arms(net,i)
        levels[[52,1216]] = 1
        levels[705] = -1
    elif net.line=="cq5":
        # 凤中路与 G93 立交。正线和下桥匝道在低层逐渐合并，高层匝道从它们上方跨过。
        for i,way in [(93,148420316),(2542,148420313),(742,772866305),(1311,766619334)]:
            assert way in source_arms(net,i)
        levels[[93,2542]] = -1
        levels[[742,1311]] = 1
    return levels


def set_levels(net):
    fixed = np.zeros(len(net.xy),bool)
    upper = np.zeros(len(net.roads),bool)
    def write(ids, values, pinned=False):
        y = np.round(values,3)
        net.slack[ids] += y-net.y[ids]
        net.y[ids] = y
        if pinned:
            fixed[ids] = True

    net.quays = dock_roads(net,write)

    if net.line in ("cq2","cq10"):
        for indices, levels in huanghuayuan(net):
            write(indices, levels)

    if net.line in ("cq6","cq9"):
        # 9 号线北岸和 6 号线远景共用朝天门大桥。环线按自己的公铁合建梁放样。
        # 五红路接上层，919616008、919616009 两条隧道接下层。两端不能都投到滨水地形上。
        for i,r in enumerate(net.roads):
            if not r["bridge"] or r["name"] not in ("朝天门大桥","朝天门大桥下层"):
                continue
            lower = r["name"].endswith("下层")
            rows = np.arange(net.head[i],net.tail[i]+1)
            outbound = net.xy[rows[-1],0] > net.xy[rows[0],0]
            remaining = net.m[rows] if outbound else net.m[rows[-1]]-net.m[rows]
            # 与 parallel-bridges.ts 的 235.4 米、225.4 米锚点相接，桥台间的纵坡由两端插值。
            start = 241.80 if outbound else 241.28
            t = np.clip(remaining/273.,0.,1.)
            level = 235.4+(start-235.4)*(1-t)**2*(1+2*t)
            write(rows,level-(10 if lower else 0),True)

    if net.line == "cqloop":
        # 融侨路 1537377831、1537377837 为上行一至三层；1537377836、1537377835 为下行。
        # 一幅路盘旋两周，不能把相邻周的里程当作同层发卡弯。
        for i in [3295,3334]:
            assert net.roads[i]["name"] == "融侨路" and net.roads[i]["bridge"]
            assert source_arms(net,i) & {1537377831,1537377836}
            ids = np.arange(net.head[i],net.tail[i]+1)
            fraction = net.m[ids]/net.m[ids[-1]]
            write(ids, net.y[ids[0]]+(net.y[ids[-1]]-net.y[ids[0]])*fraction,True)

    if net.line == "cq18":
        # 锦龙路两侧都是上坡接线。旧断面在轨道两侧急降十几米再升回原高度，
        # 将上跨车道压成了下穿。以两端地势内插桥面，跨轨段另保留接触网空间。
        assert 1229450751 in source_arms(net,508)
        ids = np.arange(net.head[508],net.tail[508]+1)
        distance,index = net.rail_tree.query(net.xy[ids])
        slope = (net.y[ids[-1]]-net.y[ids[0]])/net.m[ids[-1]]
        line = net.y[ids[0]]+net.m[ids]*slope
        top = net.rails[index,1]+10.8
        line = np.where(distance<net.half[ids]+12.,np.maximum(line,top),line)
        run = net.m[ids]*.078
        line = np.maximum.accumulate(line+run)-run
        line = np.maximum.accumulate((line-run)[::-1])[::-1]+run
        write(ids,line)

    if net.line=="cq3":
        # 菜园坝北岸的地面环道和南区路从两层匝道下方穿过。原底图把这些街道
        # 连同上跨公路一起抬到了约 224 米，地形和去建筑高程均在 200 米上下。
        # 按地表剖面恢复地面层，桥上匝道、单轨和公铁合建桥保持独立。
        for road,way in [(402,176684545),(720,1524861848),(721,1526449551),(1779,1240687244)]:
            assert way in source_arms(net,road)
        distance = np.linalg.norm(net.xy-[4080.,-19422.],axis=1)
        active = (distance<325.) & ~net.bridge & ~net.fixed
        ids = np.flatnonzero(active)
        level = net.ground.heights(net.xy[ids])+.33
        weight = np.clip((325.-distance[ids])/205.,0.,1.)
        valid = np.isfinite(level)
        y = net.y[ids]
        lower = np.minimum(y,level)
        write(ids[valid],(y+weight*(lower-y))[valid])

    # 朝天门五红路下桥匝道和红岩村上层匝道。下层通行面紧邻轨道，匝道离开桥侧前保持独立。
    links = {"cq6":[740],"cq9":[432],"cqloop":[735],"cq5":[800,802]}
    for i in links.get(net.line,[]):
        assert source_arms(net,i) & {458576568,1209434680,1491375872}
        road_name = "红岩村大桥" if net.line=="cq5" else "朝天门大桥下层"
        lower = [j for j,r in enumerate(net.roads) if r["name"]==road_name and r["lanes"]==1]
        lower_ids = np.concatenate([np.arange(net.head[j],net.tail[j]+1) for j in lower])
        tree = cKDTree(net.xy[lower_ids])
        ids = np.arange(net.head[i],net.tail[i]+1)
        gap,closest = tree.query(net.xy[ids])
        guard = net.y[lower_ids[closest]] + 7.2
        y = net.y[ids]
        amount = np.where(gap<7.6,np.maximum(guard-y,0.),0.)
        # 以匝道自身的里程限坡。支路端点随后再和主路共点求解。
        budget = net.m[ids]*.099
        y = np.maximum(y,y+amount)
        y = np.maximum.accumulate(y+budget)-budget
        y = np.maximum.accumulate((y-budget)[::-1])[::-1]+budget
        write(ids,y)
        upper[i] = True
    crossing = YUAO.get(net.line)
    if crossing:
        for road,way in (
            (crossing.west,176512389),(crossing.west_link,1564776558),
            (crossing.east,482914416),(crossing.east_link,482914417),
            (crossing.ramp,176512370),(crossing.bridge,1480166319),(crossing.avenue,1583060156),
        ):
            if way not in source_arms(net,road):
                raise ValueError(f"{net.line} 渝澳大桥接线 {road} 与 OSM 道路 {way} 不符")
        crossing.profile(net,write)
    return fixed,upper
