"""对实际铺装检查桥墩、路灯和路缘。冲突墩优先沿同一跨调整，再在两侧挑选柱位。"""
import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from streets import NO_OVERHEAD, NO_PIER, norm
from surfaces import heights_at
from tunnel_space import TunnelSpace
from bridge_bents import tunnel_bents
from frame_levels import frame_limits, beam_top
from shoulder import joins_at_end


class DeckSpace:
    def __init__(self, net, paving):
        self.net = net
        self.paving = paving
        tunnel_file = net.survey / (net.line + ".tunnels")
        self.tunnel = None if net.line in ("dl201","dl202") else TunnelSpace(tunnel_file)
        self.frames = []
        self.bents = []
        self.lanes = sh.STRtree(sh.polygons(paving.faces[:,:,[0,2]]))
        footprints = [sh.Polygon(np.asarray(row[2:]).reshape(-1,2))
                      for t in net.tiles.values() for row in t["b"] if len(row)>7]
        self.plots = sh.STRtree(footprints)
        self.structures = []
        for tile in net.tiles.values():
            for track in tile.get("railBridges", []):
                line = sh.LineString(np.asarray(track["points"])[:,[0,2]]*.01)
                self.structures.append(sh.buffer(line,track["gap"]+5.9))
            for building in [tile.get("crossingStation")]:
                if not building:
                    continue
                for track in building["tracks"]:
                    line = sh.LineString(np.asarray(track["points"])[:,[0,2]]*.01)
                    self.structures.append(sh.buffer(line,3.8))
            for wall in tile.get("slopeWalls", []):
                self.structures.append(sh.buffer(sh.LineString(np.asarray(wall["rows"])[:,[1,3]]*.01),1.2))
        if len(net.avenue):
            self.avenue = cKDTree(net.avenue[:,[0,2]])
        self.structures = sh.STRtree(self.structures)

    def collision(self, xy, y, ground):
        """塔柱侧壁至少离下层路缘 35 厘米。不能只用道路中线之间的距离。"""
        net = self.net
        spot = sh.points(xy)
        rid, face = self.lanes.query(spot,predicate="dwithin",distance=1.09)
        pts = self.paving.faces[face]
        center = sh.intersects(self.lanes.geometries[face],spot[rid])
        pavement = heights_at(pts,xy[rid])
        near = center & (np.abs(pavement-y[rid])<1.6)
        top = np.full(len(xy),np.nan)
        top[rid[near]] = pavement[near]
        # 即使在道路弧形最外侧，柱帽也要接住桥板，不能超出路缘悬空。
        gap = top[rid]-self.paving.hi[face,1]
        # 切坡后的道路可低于原地面几米，不能用未开挖的地表挡住查询。
        # 同时为墩脚的埋深、下层车身和贴坡侧的高差留余量。
        lower = (gap>.48) & (self.paving.hi[face,1]>ground[rid]-7.)
        obstructed = np.zeros(len(xy),bool)
        obstructed[rid[lower]] = True
        obstructed[self.plots.query(spot,predicate="dwithin",distance=.94)[0]] = True
        obstructed[self.structures.query(spot,predicate="intersects")[0]] = True
        d,nearest = net.rail_tree.query(xy)
        rail = net.rails[nearest]
        obstructed |= (d<rail[:,3]+1.66) & (rail[:,1]+5.2>ground) & (rail[:,1]-2.9<y)
        if self.tunnel is not None:
            obstructed |= self.tunnel.blocked(spot,ground-1.6,y,.74)
        if len(net.avenue):
            distance,idx = self.avenue.query(xy)
            street = net.avenue[idx]
            obstructed |= (distance<street[:,3]+1.52) & (street[:,1]+4.9>ground) & (street[:,1]-1.<y)
        return obstructed,top

    def adjusted_posts(self, raised, omit):
        net = self.net
        p = net.start
        support = raised & ~omit & ((net.flags[p+1]&NO_PIER)==0)
        use = support & (np.floor(net.m[p]/26) != np.floor(net.m[p+1]/26))
        selected = np.flatnonzero(use)
        rows = p[selected]+1
        sites = net.xy[rows].copy()
        levels = net.y[rows].copy()
        axis = net.m[rows].copy()
        offset = np.zeros(len(rows))
        protected = np.zeros(len(rows),bool)
        for k,r in enumerate(rows):
            old = net.roads[net.owner[r]].get("pierSites",{}).get(str(net.local[r]))
            if old:
                axis[k],offset[k] = old[0]*.01,old[1]*.01
                protected[k] = True
            elif old is not None:
                protected[k] = True
                levels[k] = -1.e6
        if not len(selected):
            return [],dict(examined=0,problems=0,placed=0,moved=0,spanned=0,bents=0,bentSites=[])
        # 里程只在单条道路上单调。将编号移入高位，批量定位多个候选纵断面。
        mileage = net.m+net.owner*1.e6

        def positions(idx,at,across):
            r = net.owner[rows[idx]]
            end = np.searchsorted(mileage,at+r*1.e6).clip(net.head[r]+1,net.tail[r])
            first = end-1
            u = (at-net.m[first])/np.maximum(.001,net.m[end]-net.m[first])
            delta = net.xy[end]-net.xy[first]
            right = net.normal[first]*(1.-u)[:,None]+net.normal[end]*u[:,None]
            position = net.xy[first]+delta*u[:,None]+right*across[:,None]
            elevation = net.y[first]+(net.y[end]-net.y[first])*u
            return position,elevation

        idx = np.flatnonzero(protected & (levels> -1.e5))
        if len(idx):
            sites[idx],levels[idx] = positions(idx,axis[idx],offset[idx])
        ground = net.ground.heights(sites)
        blocked,top = self.collision(sites, levels, ground)
        needed = (levels-ground>1.34) & np.isfinite(ground)
        reachable = np.isfinite(top)
        bad = needed & (blocked | ~reachable)
        accepted = needed & reachable & ~blocked
        moved = np.zeros(len(rows),bool)
        # 原墩在新桥板同一位置且不干涉时保留。先沿桥找，避开既有车行道和相邻匝道。
        for lane in (0.,.39,-.39,.76,-.76):
            active = np.flatnonzero(needed & ~accepted)
            if not len(active):
                break
            step = np.array([0.,-1.,1.,-2.,2.,-3.,3.,-4.5,4.5,-6.,6.,-8.,8.,-10.,10.])
            owners = np.repeat(active,len(step))
            at = np.repeat(net.m[rows[active]],len(step))+np.tile(step,len(active))
            road = net.owner[rows[owners]]
            across = (net.half[rows[owners]]-.43)*lane
            valid = (at>=.9) & (at<=net.m[net.tail[road]]-.9)
            owners,at,across = owners[valid],at[valid],across[valid]
            xy,y = positions(owners,at,across)
            floor = net.ground.heights(xy)
            hit,cap = self.collision(xy,y,floor)
            good = np.flatnonzero(~hit & np.isfinite(cap) & (cap-floor>1.45))
            for k in good:
                j = owners[k]
                if accepted[j]:
                    continue
                # 每孔最多平移十米，两个相邻标准墩仍须分开。
                if any(0<=l<len(rows) and accepted[l] and net.owner[rows[j]]==net.owner[rows[l]]
                       and abs(at[k]-axis[l]) < 8. for l in (j-1,j+1)):
                    continue
                axis[j] = at[k]
                offset[j] = across[k]
                sites[j] = xy[k]
                top[j] = cap[k]
                ground[j] = floor[k]
                accepted[j] = moved[j] = True
        idx = np.flatnonzero(accepted)
        # 纵移和横移后仍找不到单柱落点的公路，试用门式墩跨过下方车道。
        # 两根立柱各自接地，横梁受上下道路和轨道的净高限制。
        remaining = rows[needed & ~accepted]
        self.frames = self.portal_frames(remaining)
        regular = np.asarray(self.frames,dtype=int).reshape(-1,9)
        supported = net.head[regular[:,0]] + regular[:,1]
        self.bents, sites_on_bents = tunnel_bents(self, np.setdiff1d(remaining, supported))
        # 取外圈最低点为柱脚，不把桥面高度误当作山坡接地标高。
        ring = np.arange(12)*np.pi/6.
        around = sites[idx,None,:]+.695*np.column_stack((np.cos(ring),np.sin(ring)))
        edge = net.ground.heights(around.reshape(-1,2)).reshape(-1,12)
        foot = np.fmin(ground[idx],np.min(edge,axis=1))-.45
        posts = np.column_stack((net.owner[rows[idx]],net.local[rows[idx]],
                                 np.rint(sites[idx,0]*1000),np.rint(sites[idx,1]*1000),
                                 np.rint(foot*1000),np.rint((top[idx]-.54)*1000))).astype(int)
        stats = dict(examined=len(selected),problems=int(bad.sum()),placed=len(posts),
                     moved=int(moved.sum()),frames=len(self.frames)//9,
                     bents=len(self.bents),bentSites=sites_on_bents,
                     spanned=len(remaining)-len(regular)-len(sites_on_bents))
        return posts.ravel(),stats

    def clear_feet(self, xy, y, ground, radius=.95):
        """门式墩立柱在桥外落地。整个柱身与下层道路的行车空间均要留空。"""
        net = self.net
        surface = self.paving
        points = sh.points(xy)
        bad = ~np.isfinite(ground) | (y-ground<1.78)
        bad[self.plots.query(points,predicate="dwithin",distance=radius+.24)[0]] = True
        bad[self.structures.query(points,predicate="dwithin",distance=radius)[0]] = True
        i,j = self.lanes.query(points,predicate="dwithin",distance=radius+.23)
        occupied = (surface.hi[j,1]>ground[i]-6.2) & (surface.lo[j,1]<y[i]+.13)
        bad[i[occupied]] = True
        distance,index = net.rail_tree.query(xy)
        rail = net.rails[index]
        bad |= (distance<rail[:,3]+radius+1.5)&(rail[:,1]-2.9<y)&(rail[:,1]+5.55>ground)
        if self.tunnel is not None:
            bad |= self.tunnel.blocked(points,ground-1.,y,radius)
        if len(net.avenue):
            distance,index = self.avenue.query(xy)
            avenue = net.avenue[index]
            bad |= (distance<avenue[:,3]+radius+1.4)&(avenue[:,1]-1.<y)&(avenue[:,1]+4.9>ground)
        return ~bad

    def portal_frames(self, nodes):
        if not len(nodes):
            return []
        net = self.net
        rows = np.repeat(nodes,5)
        shifts = np.tile([0.,-4.,4.,-8.,8.],len(nodes))
        along = net.normal[rows][:,[1,0]]*[1.,-1.]
        source = net.xy[rows]+along*shifts[:,None]
        hints = net.y[rows]
        _,caps = self.collision(source,hints,net.ground.heights(source))
        offsets = np.arange(1.54,13.55,.8)
        steps = net.half[rows,None]+offsets
        points = source[:,None,None,:]+net.normal[rows,None,None,:]*steps[:,None,:,None]*np.array([-1.,1.])[None,:,None,None]
        feet = self.net.ground.heights(points.reshape(-1,2))
        y = np.repeat(caps,2*len(offsets))
        ok = self.clear_feet(points.reshape(-1,2),y,feet).reshape(len(rows),2,-1)
        feet = feet.reshape(ok.shape)
        possible = np.flatnonzero(np.isfinite(caps) & ok.any(axis=2).all(axis=1))
        placed = set()
        frames = []
        for i in possible:
            row = rows[i]
            if row in placed:
                continue
            a,b = ok[i].argmax(axis=1)
            ends = np.stack((points[i,0,a],points[i,1,b]))
            if np.linalg.norm(ends[1]-ends[0])>29.8:
                continue
            line = sh.LineString(ends)
            if len(self.plots.query(line,predicate="dwithin",distance=1.)):
                continue
            if len(self.structures.query(line,predicate="dwithin",distance=1.)):
                continue
            cover = self.lanes.query(line,predicate="dwithin",distance=.95)
            level = caps[i]
            island = (self.paving.hi[cover,1]>level-5.62) & (self.paving.lo[cover,1]<level-.62)
            if np.any(island):
                continue
            deck, lower = frame_limits(self.paving, self.lanes, ends, level-.42)
            cap = beam_top(deck, lower, level-.42)
            if cap is None:
                continue
            if self.tunnel is not None:
                beam_low = np.array([min(level-1.31,cap-.81)])
                if self.tunnel.blocked([line],beam_low,beam_low+1.1,.94)[0]:
                    continue
            d,ref = net.rail_tree.query(np.linspace(ends[0],ends[1],25))
            beam = net.rails[ref]
            if np.any((d<beam[:,3]+1.85)&(beam[:,1]>level-8.8)&(beam[:,1]<level+3.1)):
                continue
            values = [*ends[0],feet[i,0,a]-.53,*ends[1],feet[i,1,b]-.53,cap]
            frames.extend([int(net.owner[row]),int(net.local[row]),*np.rint(np.array(values)*1000.).astype(int)])
            placed.add(row)
        return frames

    def box_girders(self):
        """专设公路箱梁有独立的墩位表。沿桥和横向调整时连同墩帽一起移动。"""
        net = self.net
        tables = {}
        blocked = []
        moved = 0
        for key,span in net.girders.items():
            road = int(key)
            if not span["piers"]:
                continue
            start,end = net.head[road],net.tail[road]
            meters = net.m[start:end+1]

            def placement(at, side):
                last = np.clip(np.searchsorted(meters,at,side="right")+start,start+1,end)
                first = last-1
                t = (at-net.m[first])/np.maximum(.01,net.m[last]-net.m[first])
                tangent = (net.xy[last]-net.xy[net.left[first]])*(1.-t[:,None])
                tangent += (net.xy[net.right[last]]-net.xy[first])*t[:,None]
                lateral = tangent[:,[1,0]]*[-1.,1.]/np.maximum(.01,norm(tangent))[:,None]
                center = net.xy[first]+(net.xy[last]-net.xy[first])*t[:,None]
                xyz = center+lateral*side[:,None]
                surface = net.y[first]+(net.y[last]-net.y[first])*t
                return xyz,surface

            source = np.asarray(span["piers"],float)
            xy,level = placement(source[:,0],source[:,1])
            i,f = self.lanes.query(sh.points(xy),predicate="dwithin",distance=1.03)
            obstruction = (self.paving.lo[f,1]<level[i]-.89) & (self.paving.hi[f,1]>source[i,2]-4.75)
            updates = source.copy()
            for entry in np.unique(i[obstruction]):
                meter,offset,_ = source[entry]
                steps = np.arange(-12.,12.1,.5)
                lateral = np.arange(-net.half[start]-2.75,net.half[start]+2.76,.25)
                at = meter+np.repeat(steps,len(lateral))
                side = np.tile(lateral,len(steps))
                separate = np.delete(updates[:,0],entry)
                valid = (at>span["from"]+1)&(at<span["to"]-1)
                if len(separate):
                    valid &= np.min(abs(at[:,None]-separate[None,:]),axis=1)>15.
                at,side = at[valid],side[valid]
                xy,height = placement(at,side)
                ground = net.ground.heights(xy)
                eligible = self.clear_feet(xy,height-1.,ground,.94) & (height>ground+span["depth"]+1.6)
                if not eligible.any():
                    blocked.append([road,float(meter)])
                    continue
                # 优先留在原桥孔范围，尽量缩短悬臂。支柱底端埋入原坡面。
                score = np.abs(at-meter)*.56+abs(side-offset)+np.maximum(abs(side)-net.half[start],0.)*3.
                index = np.argmin(np.where(eligible,score,np.inf))
                updates[entry] = (at[index],side[index],ground[index]-.61)
                moved += 1
            if np.any(updates!=source):
                tables[road] = np.round(updates,3)
        return tables,dict(girderMoves=moved,blockedGirders=blocked)

    def occupied_sides(self, net, mesh, mask, no_left, no_right, no_light):
        """对齐车行侧的路缘、灯杆与邻路。上层栏杆不能沿着下层路面上的方向误伸进路口。"""
        p = net.start
        main = np.flatnonzero(~(mesh.changed|mesh.omitted))
        # 只检查邻近另一条街的部分。急弯和路口已单独剖分。
        idx,j = net.patches.query(net.poly[main], predicate="dwithin", distance=.81)
        sel = main[idx]
        contact = (net.sid[sel]!=net.sid[j]) | (np.abs(sel-j)>3)
        mask_ids = np.unique(sel[contact])
        a = p[mask_ids]
        low, high = np.minimum(net.y[a],net.y[a+1]),np.maximum(net.y[a],net.y[a+1])
        shared = 0
        for side,bit in enumerate((no_left,no_right)):
            edges = np.stack((net.rim[a,side],net.rim[a+1,side]),axis=1)
            lines = sh.linestrings(edges)
            i,f = self.lanes.query(lines,predicate="dwithin",distance=.3)
            other = self.paving.owner[f]
            different = (net.sid[mask_ids[i]]!=net.sid[other]) | (np.abs(mask_ids[i]-other)>3)
            touch = different & (self.paving.lo[f,1]<high[i]+.82) & (self.paving.hi[f,1]>low[i]-.92)
            # 路口的三角形按第一个顶点登记所属道路。只共用一个端点时，
            # 相邻主路仍应有路缘，随后由 plain_shoulders 实查外挑后的整个面。
            test = np.flatnonzero(touch & mesh.changed[other])
            if len(test):
                continuation = joins_at_end(edges[i[test]], self.paving.faces[f[test]][:,:,[0,2]])
                restore = np.unique(i[test[continuation]])
                touch[test[continuation]] = False
                shared += len(np.setdiff1d(restore, i[touch]))
            mask[a[i[touch]]] |= bit
        # 路灯的外悬灯臂也避让上方桥板。灯杆内侧另有路牌时取整片横断面。
        starts = p[main]
        fixtures = (net.rank[starts]>=3) & (((net.flags[starts]|net.flags[starts+1])&(NO_OVERHEAD|1))==0)
        light = (np.floor((net.m[starts]+8)/41)!=np.floor((net.m[starts+1]+8)/41))
        sign = (np.floor((net.m[starts]+391)/635)!=np.floor((net.m[starts+1]+391)/635))
        post = (starts+1)[fixtures & (light|sign)]
        heads = net.rim[post,1]+net.normal[post]*.34
        tips = heads-net.normal[post]*5.85
        arm = sh.linestrings(np.stack((heads,tips),axis=1))
        if self.tunnel is not None:
            # 灯头和指路牌伸到车道上方。沿整根悬臂检查，不能只避让灯杆底座。
            under = self.tunnel.blocked(arm,net.y[post]-.13,net.y[post]+9.36,.62)
            mask[post[under]-1] |= no_light
        i,f = self.lanes.query(arm,predicate="dwithin",distance=.58)
        nearby = (self.paving.hi[f,1]>net.y[post[i]]+1.) & (self.paving.lo[f,1]<net.y[post[i]]+10.55)
        mask[post[i[nearby]]-1] |= no_light
        i,f = self.lanes.query(sh.points(heads),predicate="dwithin",distance=.23)
        close = (self.paving.hi[f,1]>net.y[post[i]]-4.9) & (self.paving.lo[f,1]<net.y[post[i]]+10.55)
        mask[post[i[close]]-1] |= no_light
        return dict(kerbs=int(np.count_nonzero(mask&(no_left|no_right))),sharedCorners=shared,
                    lamps=int(np.count_nonzero(mask[post-1]&no_light)))
