"""对山腰道路做横向找平，保护建筑完整轮廓、站台、出入口和上跨道路。"""
import numpy as np
import shapely
from scipy.optimize import minimize
from scipy.sparse import vstack,csr_matrix
from scipy.spatial import cKDTree
from survey import elevations,grid_delta,tile_points,smooth
from align import support_matrix
from bake import pack,keep_shore,sew


def sections(tiles):
    routes = []
    structures = []
    for tile in tiles.values():
        bridges = {i for deck in tile.get("stationDecks",[]) for i in deck["rows"]}
        for k,r in enumerate(tile["r"]):
            if k in bridges:
                structures.append(shapely.LineString([[r[1],r[3]],[r[4],r[6]]]).buffer(r[0]*.5+1.))
                continue
            if r[0]>=3.6 and r[7]:
                routes.append(r[:8])
    if not routes:
        return
    road = np.asarray(routes)
    a,b = road[:,[1,3]],road[:,[4,6]]
    length = np.linalg.norm(b-a,axis=1)
    choose = (length>=.7)&(np.linalg.norm((a+b)*.5,axis=1)<558)
    a,b,length = a[choose],b[choose],length[choose]
    width = road[choose,0]
    normal = (b-a)[:,[1,0]]*[-1,1]/length[:,None]
    axis = a[:,None]+(b-a)[:,None]*np.linspace(0,1,9)[None,:,None]
    edge = width[:,None]*.5*normal
    xy = np.stack((axis,axis-edge[:,None],axis+edge[:,None]),axis=1)
    h = elevations(tiles,xy.reshape(-1,2)).reshape(xy.shape[:-1])
    assert np.isfinite(h).all()
    return xy,h,length,width,structures


def slopes(h,length,width):
    along = np.abs(np.diff(h[:,0],axis=1))*8/length[:,None]
    across = np.abs(h[:,1]-h[:,2])/width[:,None]
    return np.maximum(along.max(axis=1),across.max(axis=1))


def terrain_variables(area,samples,structures):
    tiles = area["tiles"]
    keys = np.asarray([list(map(int,k.split("-"))) for k in tiles])
    divisions = max((t.get("slopes",{}).get("divisions",8) for t in tiles.values()),default=8)
    step = 64*divisions
    relative = (keys[:,1:]-keys[:,1:].min(axis=0))*step
    width,height = relative.max(axis=0)+step+1
    space = cKDTree(samples)
    plots = [shapely.Polygon(np.asarray(row[2:]).reshape(-1,2)) for tile in tiles.values() for row in tile["b"]]
    obstacles = shapely.STRtree(plots+structures)
    track = cKDTree(np.vstack([np.asarray(a["rows"])[:,[0,2]]
                        for a in [area["rail"],*area.get("connections",[])]]))
    exits = [r[1::2] for r in area["exits"]]
    maximum = np.zeros((height,width))
    freeze = np.zeros_like(maximum,dtype=bool)
    windows = {}
    deltas = {}
    for (name,tile),(x,z) in zip(tiles.items(),relative):
        rect = np.s_[z:z+step+1,x:x+step+1]
        windows[name] = rect
        keep_shore(tile,freeze[rect],True,lots=True)
        deltas[name] = grid_delta(tile) if "slopes" in tile else np.zeros((step+1,step+1),np.int16)
        assert len(deltas[name])==step+1
        corners = np.asarray(tile["c"]).reshape(4,2)
        if ((corners.max(axis=0)+24<samples.min(axis=0))|(corners.min(axis=0)-24>samples.max(axis=0))).any():
            continue
        size = np.linalg.norm(corners[1]-corners[0])/step
        u,v = (q.ravel() for q in np.meshgrid(np.linspace(0,1,step+1),np.linspace(0,1,step+1)))
        xy = tile_points(corners,u,v)
        distance = space.query(xy,distance_upper_bound=22.)[0]
        used = np.flatnonzero(distance<22.)
        xy = xy[used]
        room = 3.45*smooth((22.-distance[used])/11.)
        # 整组三角形都要避开楼角。屋脊、地基和既有台地在这一步不能移动。
        if len(obstacles.geometries):
            pts = shapely.points(xy)
            j,_ = obstacles.query(pts,predicate="dwithin",distance=size*1.42+.2)
            room[j] = 0.
        room *= smooth((track.query(xy)[0]-13.)/6.)
        if exits:
            room *= smooth((cKDTree(exits).query(xy)[0]-6.)/7.)
        maximum[rect].flat[used] = room
    maximum[freeze] = 0.
    # 最外围与未生成地形的瓦片相接，不能改变这些边界顶点。
    maximum[[0,-1]] = 0.
    maximum[:,[0,-1]] = 0.
    active = maximum>.019
    ids = np.full(maximum.shape,-1,dtype=int)
    ids[active] = np.arange(active.sum())
    return windows,ids,maximum[active],deltas


def neighbors(ids,n):
    j,i = np.nonzero(ids>=0)
    pairs=[]
    for dj,di in [(1,0),(0,1),(-1,0),(0,-1)]:
        other = ids[j+dj,i+di]
        rows = np.flatnonzero((other<0)|(other>ids[j,i]))
        cols = other[rows]
        valid = np.flatnonzero(cols>=0)
        pairs.append(csr_matrix((np.r_[np.ones(len(rows)),-np.ones(len(valid))],
                     (np.r_[np.arange(len(rows)),valid],np.r_[rows,cols[valid]])),shape=(len(rows),n)))
    return vstack(pairs,format="csr")


def target(rows,h,length,width,n,ids):
    # 中线按约 1.5 米的间隔限制突变。横向取两条路缘和中心三个点。
    index = np.arange(len(length)*27).reshape(-1,3,9)
    left,right,center = index[:,1],index[:,2],index[:,0]
    sections = []
    grades = []
    desired = []
    weights = []
    def add(a,b,run,goal,weight):
        step = np.broadcast_to(run[:,None],a.shape).ravel()
        i,j = a.ravel(),b.ravel()
        group = (rows[i]-rows[j]).multiply((1/step)[:,None]).tocsr()
        base = (h.ravel()[i]-h.ravel()[j])/step
        active = group.getnnz(axis=1)>0
        sections.append(group[active])
        grades.append(base[active])
        desired.append(np.full(active.sum(),goal))
        weights.append(np.full(active.sum(),weight))

    add(left,right,width,.078,3.)
    add(center[:,1:],center[:,:-1],length/8,.165,2.2)
    for edge in (left,right):
        add(edge,center,width*.5,.135,.66)
    matrix=vstack(sections,format="csr")
    gradient=matrix.T.tocsr()
    base=np.concatenate(grades)
    goal=np.concatenate(desired)
    weight=np.concatenate(weights)
    guard=np.maximum(np.abs(base)-.004,.244)
    smoothness=neighbors(ids,n)
    stiffness=(smoothness.T@smoothness).tocsr()
    # 同时减小横坡与局部折角。原来较平缓的路段一旦变陡，额外增加代价。
    # 巷口、急弯及两条山路相互挨近时，地形约束比设定的目标坡度优先。
    def cost(change):
        now=base+matrix@change
        absolute=np.abs(now)
        difference=np.maximum(0.,absolute-goal)
        safety=np.maximum(0.,absolute-guard)
        residual=weight*difference+90.*safety
        relax=.011*change+.012*(stiffness@change)
        error=np.dot(difference*weight,difference)+90.*np.dot(safety,safety)+np.dot(change,relax)
        return .5*error,gradient@(np.sign(now)*residual)+relax
    return cost


def adjust(area,point):
    tiles=area["tiles"]
    inputs=sections(tiles)
    if inputs is None:
        return
    xy,h,length,width,structures=inputs
    before=slopes(h,length,width)
    steep=before>.325
    if before.max(initial=0.)<=.35:
        return
    samples=xy[steep].reshape(-1,2)
    locations,ids,maximum,deltas=terrain_variables(area,samples,structures)
    n=len(maximum)
    if not n:
        return
    choose=cKDTree(samples).query(xy[:,0,4],distance_upper_bound=48.)[0]<48.
    active=xy[choose].reshape(-1,2)
    probe=support_matrix(tiles,locations,ids,n,active)
    cost=target(probe,h[choose],length[choose],width[choose],n,ids)
    solution=minimize(cost,np.zeros(n),method="L-BFGS-B",jac=True,
                      bounds=np.column_stack((-maximum,maximum)),options={"maxiter":115,"ftol":1.e-7})
    if not np.isfinite(solution.fun) or solution.fun>cost(np.zeros(n))[0]+1.e-6:
        raise ArithmeticError(point)
    cm=np.rint(solution.x*100).astype(np.int16)
    mark=ids>=0
    field=np.zeros(ids.shape,np.int16)
    field[mark]=cm
    for name in tiles:
        deltas[name]+=field[locations[name]]
    sew(deltas)
    trial = {key:dict(tile) for key,tile in tiles.items()}
    for key,grid in deltas.items():
        pack(trial[key],grid,(len(grid)-1)//64)
    after=slopes(elevations(trial,xy.reshape(-1,2)).reshape(h.shape),length,width)
    if after.max()>before.max()+.01 or np.sum(after>.35)>np.sum(before>.35):
        return
    area["tiles"] = trial
    return dict(site=point,touched=int((abs(cm)>.5).sum()),peak=float(abs(cm).max())*.01,
                count=[int((h>.35).sum()) for h in [before,after]],above60=[int((h>.6).sum()) for h in [before,after]],
                peakGrade=[round(float(h.max()),3) for h in [before,after]],newSteep=int(((after>.35)&(before<=.35)).sum()))
