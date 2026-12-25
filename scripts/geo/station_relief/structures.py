"""对可以由车场股道、桥面轮廓和楼栋共同定位的特殊地块单独放样。"""
import numpy as np
from survey import smooth, transform

# OSM 1066841328 位于唐家沱车辆段 658745472 内。四条入库线路从东北端进入。
# 地形数据早于车辆段施工。场坪参考出入段线在本地地图的标高，纵向留 1.3‰ 排水坡。
YARD_CENTER = np.array(transform(4326,32648)(106.6564467,29.6068512))*[1,-1]
YARD_ALONG = np.array([.61861606,-.78569343])
YARD_ACROSS = YARD_ALONG[[1,0]]*[-1,1]


def niujiaotuo_entrance(xy, ground):
    """牛角沱 1 号口的单层小楼 704025256，位于上层站台侧面。
    两条线路的行车地形在该处分别约 211、214 米。原鸟瞰图取了江岸的低值，
    过了另一股道的保护带又突然跳起。沿入口小平台接坡，保留滨江路的低位。
    """
    delta = xy - [-18.15,190.675]
    along = delta @ [.69848,.71563]
    across = delta @ [-.71563,.69848]
    weight = smooth((along+40)/17)*smooth((46-along)/23)*smooth((27-abs(across))/11)
    return ground + (212.25+.035*along-ground)*weight


def bridge_fragment(area):
    """原影像识别把曾家岩桥的窄边标成了普通楼房。仅处理已与桥面重合的这个轮廓。"""
    key = "14-13041-6782"
    tile = area["tiles"][key]
    # 该碎片完全落在 OSM 1257167364 内，907042296 和 907042297 都穿过它。
    # 确认所有引用后再从生成数据中移除，保留输入地图。
    index = 1
    row = tile["b"][index]
    assert row[2:6] == [-12.6,-372.6,-6.8,-372.6] and row[1] == 9.6
    assert not any(tile.get(k) for k in ("surveyed","frontages","railBuildings","aprons"))
    for rail in [area["rail"], *area.get("connections",[])]:
        assert not rail.get("avoid",{}).get(key,{}).get("buildings")
    del tile["b"][index]
    del tile["footings"][index*2:index*2+2]
    tile["terraces"] = {str(int(k)-(int(k)>index)):v for k,v in tile["terraces"].items() if int(k)!=index}


class Depot:
    def __init__(self, center):
        self.center = center

    @staticmethod
    def locate(axes, site, offset):
        if not any(a.key=="cq4" for a in axes):
            return None
        center = YARD_CENTER-offset
        if "roads" not in site and np.linalg.norm(center)>260:
            return None
        for tile in site["tiles"].values():
            # 先按地块范围筛选，避免把同线路其他库房误作唐家沱。
            extent = np.asarray(tile["c"]).reshape(4,2)
            if np.any((center < extent.min(axis=0)-200) | (center > extent.max(axis=0)+200)):
                continue
            for index,building in enumerate(tile["b"]):
                corners = np.asarray(building[2:]).reshape(-1,2)
                if len(corners)!=4 or np.linalg.norm(corners.mean(axis=0)-center)>2:
                    continue
                assert 182 < np.ptp(corners@YARD_ALONG) < 193
                assert 34 < np.ptp(corners@YARD_ACROSS) < 38
                # 沿用站区中同一座库房的高度，行车图中原有的 48 米是默认楼高。
                building[1] = 14
                tile.setdefault("surveyed",{})[str(index)] = [1066841328,"depot"]
                return Depot(center)
        return None

    def surface(self, points, existing, road=False):
        delta = points-self.center
        along,across = delta@YARD_ALONG, delta@YARD_ACROSS
        weight = smooth((along+304)/56)*smooth((244-along)/129)*smooth((60-abs(across))/25)
        # 库尾向西南的道路调头后止于较低的场坪。先接到这一层，再收向原坡面。
        # 避免将原有陡坡和新的场坪坡度叠加，造成短段过陡。
        grade = 223.86 + (235.12+along*.0013-223.86)*smooth((along+241)/126)
        if road:
            grade += .44
        else:
            grade -= 1.3*(1-weight)
        return existing+(grade-existing)*weight

    def streets(self, roads):
        for index,road in enumerate(roads):
            rows = np.asarray(road["points"]).reshape(-1,5)
            xy = rows[:,[0,2]]*.01
            if np.linalg.norm(xy-self.center,axis=1).min()>285:
                continue
            values = np.rint(self.surface(xy,rows[:,1]*.01,True)*100).astype(int)
            if np.array_equal(values,rows[:,1]):
                continue
            assert index in (863,864,866) and not road["bridge"] and road["rank"]==0, index
            rows[:,1] = values
            road["points"] = rows.ravel().tolist()

