"""约束每个地块的填挖量，避免台地只抬高一角，或把相邻楼房重新顶离地面。"""
from pathlib import Path
import math
import subprocess
import orjson
import numpy as np
from scipy.ndimage import distance_transform_edt
from scipy.optimize import linprog
from scipy.sparse import csr_matrix,hstack,vstack,eye
from survey import grid_delta
from bake import pack,sew


def balance(contacts, movement):
    # 把所有相交的楼栋和错层一同求解。地形顶点只允许减小已经提出的变化量，
    # 不能把保留的站台、街道、桥梁或原本没改的角点移到别处。
    levels = np.asarray(contacts["heights"])
    if not len(levels):
        return np.zeros(len(movement),bool)
    ids,ids_in_rows = np.unique(contacts["cols"],return_inverse=True)
    total = len(ids)
    count = len(contacts["limits"])
    probe = csr_matrix((contacts["weights"],(contacts["rows"],ids_in_rows)),shape=(len(levels),total))
    membership = np.asarray(contacts["buildings"])
    group = csr_matrix((np.ones(len(levels)),(np.arange(len(levels)),membership)),shape=(len(levels),count))
    changes = movement[ids]
    empty = csr_matrix(group.shape)
    # 每组有一个下标高和一个上标高，所有接地点都必须落在二者之间。
    constraints = vstack((hstack((probe,empty,-group)),hstack((-probe,group,empty)),
                          hstack((csr_matrix((count,total)),-eye(count),eye(count)))),format="csr")
    limits = np.r_[-levels,levels,contacts["limits"]]
    bounds = np.column_stack((np.r_[np.minimum(changes,0),np.full(2*count,-np.inf)],
                              np.r_[np.maximum(changes,0),np.full(2*count,np.inf)]))
    # 原地面始终可行。尽量贴近估计地面，并优先减小房屋前后的高差。
    penalty = np.clip(np.sqrt(np.bincount(membership))*.42,1.,9.)
    cost = np.r_[-np.sign(changes),-penalty,penalty]
    result = linprog(cost,A_ub=constraints,b_ub=limits,bounds=bounds,method="highs")
    if not result.success:
        raise ArithmeticError(result.message)
    movement[ids] = np.round(result.x[:total],2)
    controlled = np.zeros(len(movement),bool)
    controlled[ids] = True
    return controlled


def constrain(tiles,patches):
    # 共边上的同一顶点只设一个变量。沿用地形生成器的 1024 分格索引。
    lookup = {}
    moves = []
    cells = {}
    records = {}
    for key,grid in patches.items():
        tile = tiles[key]
        old = grid_delta(tile) if "slopes" in tile else np.zeros_like(grid)
        j,i = np.nonzero(old!=grid)
        if not len(i):
            continue
        x,y = map(int,key.split("-")[-2:])
        jump = 1024//(len(grid)-1)
        global_id = (x*1024+i*jump)*2**26+y*1024+j*jump
        cols = np.empty(len(i),int)
        for k,code in enumerate(global_id):
            index = lookup.get(code)
            if index is None:
                index = len(moves)
                lookup[code] = index
                moves.append(int(grid[j[k],i[k]]-old[j[k],i[k]])*.01)
            cols[k] = index
        cells[key] = (j,i,cols)
        records[key] = np.column_stack((j*len(grid)+i,cols))
        pack(tile,grid,(len(grid)-1)//(math.isqrt(len(tile["e"]))-1))
    if not moves:
        return 0
    fields = ("c","e","slopes","b","terraces","surveyed")
    blocks = {k:{f:v[f] for f in fields if f in v} for k,v in tiles.items()}
    encoded = orjson.dumps(dict(tiles=blocks,changed=records,movements=moves),
                           option=orjson.OPT_SERIALIZE_NUMPY | orjson.OPT_NON_STR_KEYS)
    helper = Path(__file__).with_name("contacts.ts")
    rows = orjson.loads(subprocess.check_output(["bun",str(helper)],input=encoded))
    new = np.array(moves)
    constrained = balance(rows,new)
    before = np.array(moves)
    changed = abs(new-before)>.005
    for key,(j,i,cols) in cells.items():
        if not np.any(changed[cols]):
            continue
        grid = patches[key]
        # 在楼外短距离收坡。属于其他地基的顶点使用求解值，不做二次平滑。
        fade = np.ones(grid.shape)
        fixed = constrained[cols]
        fade[j[fixed],i[fixed]] = 0.
        distance,closest = distance_transform_edt(fade,return_indices=True)
        amount = np.zeros_like(fade)
        amount[j,i] = new[cols]-before[cols]
        rest = amount[tuple(closest[:,j,i])]*np.maximum(0,1.-distance[j,i]/3.5)**2
        allowed = np.clip(before[cols]+rest,np.minimum(0,before[cols]),np.maximum(0,before[cols]))
        grid[j,i] += np.rint((allowed-before[cols])*100).astype(np.int16)
    sew(patches)
    return int(changed.sum())
