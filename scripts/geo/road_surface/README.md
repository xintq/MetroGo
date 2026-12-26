# 轨旁道路的离线计算

游戏继续使用 Bun 和 WebGL。驾驶地图保留原轨道、站序和道路索引，路口网格与修坡增量放在 `public/api/paving/<线路>.gz`。站外鸟瞰使用 `public/api/places/<编号>.gz`，重庆另读 `public/api/parks/<编号>.gz`。游戏运行时不需要高程文件、Python 或地图服务。

## 复测当前安装

从项目根目录执行 `bun install --frozen-lockfile`。长平段复核使用 Bun 1.5.0、GeoTIFF 和 proj4，不需要 Python。道路网格、站区网格等尚未迁移的离线检查仍使用 uv 和 [environment.sh](environment.sh) 指定的环境。浏览器测试另需本机 Chrome 和已启动的游戏服务。

以下示例用 `METRO_SOURCE_DIR` 指定素材根目录，默认使用主目录下的 `MetroGo`。请按实际存放位置调整地图、高程和备份文件的路径。

单独核对连续平坡时，只需下列 Bun 命令和 [13 幅 FABDEM 高程](../../../docs/station-relief/fabdem.csv)。将各幅按清单第一列的文件名放入高程目录下的 `fabdem/`。报告写入新的 `levels/flat-sections.json`，不会覆盖已有目录。

```bash
#!/usr/bin/env bash
set -euo pipefail

geography="${METRO_SOURCE_DIR:-$HOME/MetroGo}/Geography"
heights="$geography/terrain"
result="$(mktemp -d "${TMPDIR:-/tmp}/metro-road-check.XXXXXXXX")"
bun run check:street-grades "$heights" "$result/levels"
printf '核查输出位于 %s\n' "$result"
```

如需复查行车和站区路面网格，另行运行 `bun run check:streets "$result/drive"` 和 `bun run check:station-road-mesh "$result/areas"`。两项仍需要 uv，会在新目录中写入数 GB 的中间数据。

[verify.py](verify.py) 从 Three.js 实际生成的单精度路面取值。按公路中心线、路口接线、车道中心和左右轮迹与每个三角面的交叠区间检查连续性。两次取样之间的短缺口也计入检查，同一处上跨和下穿道路按标高分层。[lane_contact.py](lane_contact.py) 另查每个断面的接地高度，换到另一条车道时分开统计，避免跨车道误连。车身、桥墩、轨道和路缘另做空间相交检查。

`bun run check:streets "$result/drive"` 含高低两档画质及远景。只检查部分线路时，在新的输出目录后指定线路编号，例如 `bun run check:streets "$result/sample" dl12 dl202`。[rendered.ts](rendered.ts) 用 `--low` 另画低画质模型，[low_detail.py](low_detail.py) 比较两档的线路清单、地块和每个路面顶点，再独立检查低画质的侧墙、桥板、护栏和立柱。对应输出为 `low-detail.json`。外圈封边与车道的交叠记录在 `distant-walls.json`。

[vertical_curves.py](vertical_curves.py) 处理竖曲线，也就是连接前后两段不同纵坡的过渡。求解时按实际三角面确定合流口的高程，限制相邻路段坡差、同层入口高差、路口横坡和桥梁分层。原桥墩的落点保持在地面，普通引桥支座跟随调整后的梁底。复核报告对同一条路相邻且各长至少 1 米的两段，统计纵坡相差超过 10 个百分点的位置。这个数值供游戏定位折角，不能当作公路设计规范。

[end_grades.py](end_grades.py) 配对不同道路编号的相邻端点，对双行道路按实际行进方向比较两段纵坡。左右路幅、同层岔路及录入方向由 [lane_markings.py](lane_markings.py) 判断。符合条件时，边线、虚线里程和地图外缘的 83 米渐隐距离沿整条路累计。桥名与道路名称不同时，只让满足直行条件的桥头续画标线。U 形道路以实际里程区分折返的另一股车道。`edgeInfo` 的两个归一化字节分别控制进洞明暗和中央分隔带旁的黄线。

### 分幅、合流和地图外缘

- [dividers.py](dividers.py) 只在同名、同层、对向且有足够路宽的干道上收窄内侧路肩。外侧路缘不动。两边均从原中心线放样，在 1/256 米网格上取整一次。[divider_checks.py](divider_checks.py) 对照前后路缘多边形和实际车道宽度，另用浏览器精度的三角网复查收窄处的原中心点。偏差上限为半个网格的对角线，约 2.76 毫米。重庆民安大道斜交洞口的重现用例见 [test_fringe.py](test_fringe.py)。
- [merge_stripes.py](merge_stripes.py) 根据同向三车道主路的里程和实际宽度绘制合流区虚线。沈阳大堤路快速路反向主路中间换过一次原图编号，虚线相位差在合流区内平摊。重庆通江大道、红锦大道分别用各自线路图里的断面。合流处的车道线直接画入坡面材质。
- [fade-contacts.ts](fade-contacts.ts) 按实际宽度、方向和高度核对出图道路与横街、另一幅车道的关系。[edge-fade.ts](edge-fade.ts) 在路口每个三角形内部按重心坐标补采样，防止三个顶点都在主路外的三角形把透明区域带到主路中央。桥底、路缘、立柱和车道同步淡出。
- [check-street-fringe.ts](../../check-street-fringe.ts) 在补图清单的每段和每次地块切换处重新查询实绘铺装，同时检查其余路口及弯道的实色范围。[check-street-dividers.ts](../../check-street-dividers.ts) 用 Chrome 逐帧读取分幅和合流路的像素。近景检查黄线、虚线及边线，远景不显示细标线，按相同位置核对连续的沥青。

[median_curbs.py](median_curbs.py) 对照最终铺装、楼基、轨道限界和接道，找出分隔带前单独退让过早的路缘。只恢复低路缘，隔离栏保持原来的开口。[kerb-ends.ts](kerb-ends.ts) 按平面格点和毫米高程配对跨块边墙。降缘时保持车道一侧的整条共边，只在路缘石上增加断面。这样，长坐标的单精度取整不会把新顶点挤进车道。

[node_checks.py](node_checks.py) 按 OSM 节点复核来自不同道路的同层接缝。复查斜跨的两层道路时，[wall_checks.py](wall_checks.py) 依据实际三维边线和铺装重叠区核对侧墙，[bridge_bents.py](bridge_bents.py) 在普通柱位侵入隧道时选择门架或偏心支座。[road_abutments.py](road_abutments.py) 配对桥头两侧的挡墙，逐段查验中间的路面、桥下车道、轨道和地物，再补桥台前墙及开挖后露出的墙脚。每块新增面板从重新绘制的单精度底边取七点，核对埋深。

[riverside_grade.py](riverside_grade.py) 用两条 OSM 通道编号定位牛角沱的明洞和引道，在 2、3、10 号线各自的坐标中限制实际铺装的纵横坡。[滨江路检查](../../check-riverside.ts) 用当前地图的调坡数据、转弯和变速排班，检查每辆车从进洞前 20 米到出洞后 20 米的接缝。

[bends.ts](bends.ts) 以不超过 0.55 米的间隔试算轮迹与车身前后悬。在方向变化快的地方将间隔再缩小十倍，选定能沿整股车道通过的车型和转向取样距离，反推提前减速的起点。[body-checks.ts](body-checks.ts) 独立以不超过 0.5 米的间隔重新计算排程车辆的最大外形、轮轴落点和弯道速度曲线。超出可用路宽的车型不进入该车道。连微型车也无法通过的急弯只保留铺装。

[flow-routes.ts](flow-routes.ts) 按行驶方向、限速、车道数量、路面宽度和路肩收窄量拼接无岔的连续路线。桥头改名时增加连续标线检查。长路线中有车辆无法通过的急弯时，按道路接头拆开，独立试算两端。浏览器按地块取路面，各段共用同一车型、颜色、时刻与累计里程。[接缝检查](../../check-street-through.ts) 读取真实车辆实例，逐车道比较接头两侧的位置和可见度。

[member_checks.py](member_checks.py) 读取双向站房、轨道结构及可见隧道的实际网格。[portal_checks.py](portal_checks.py) 再从发布格式读回每个街区的土坡、翼墙、廊道、桥墩和补植点。两者检查路面上方 4.2 米的车行空间。竖直挡墙的水平投影没有面积，另按边线量取和沥青的高差。露天列车限界、洞内拱肩和楼脚分别核对。

[terminal_checks.py](terminal_checks.py) 验收 201、202 路两端实际接线。重建时使用本次生成的 `drive/termini/tram-terminals.json`，复测时使用工程的 `src/world/tram-terminals.json`。改图后须同步比较这两份文件及相应的铺装数据，避免车流沿旧路线行驶。

[stream_coverage.py](stream_coverage.py) 保留按原加载半径复测 380 米范围的基准。[行车队列检查](../../check-street-stream.ts) 调用游戏正在使用的 [StreetStream](../../../src/world/street-stream.ts)。低、高画质的近景半径分别为 725 米和 1,060 米，列车移动 64 米后重排，旧地块多保留 140 米。道路接续面、桥板和相邻街区准备好后同帧换入。[首帧检查](../../check-street-loading.ts)按 661 米核对两档画质，切换驾驶室、车外和前窗。区间和出站检查另按帧核对 400 米内的道路。

行进中的密集街区分三帧准备。第一帧放地形和建筑，第二帧铺路，第三帧放植被，完成后再换入。前两帧继续检查车窗里实际保留的旧街区。[楼影队列](../../../src/world/ground-shade.ts)在空闲帧为近景外最多六块地形预先绘制楼影，启用时才把越界的部分接到邻块。[进站和进洞预备](../../../src/world/cab-reflections.ts)按帧编译前窗反射和无日照地景要用的材质。

[上跨桥实绘](../../check-overhead-views.ts)按公路与轨道交叉的具体里程取样。每幅公路各取中心和左右半幅的 55%、94% 处，用铺装三角形计算横坡面上的高度。浏览器按实际提交的三角形索引再测一次，同帧的五点均在对应路层且高度误差小于 8 毫米才计数。人行桥另查主梁实例的中心、宽度和厚度。

[近远景路面核对](../../check-street-distance.ts) 逐点比较两套网格的铺装面。用 `--walls=新目录` 可导出外围侧墙和梁底，交给 [distant_walls.py](distant_walls.py) 与实际铺装逐面裁切。验收脚本会自动执行这两步。[桥头实绘](../../check-street-distance-browser.ts) 在 Chrome 中跟踪桥头的铺装位置和光照。[地面接缝实绘](../../check-street-soil.ts) 用同一机位分别采集启用与禁用航片边缘过渡时的颜色，只保留数值。每组在接缝两侧各 8 厘米处取 241 对样点，比较三个颜色通道差值绝对值的平均数。

[station_verify.py](station_verify.py) 通过 [station-mesh.ts](station-mesh.ts) 调用游戏的站区建模函数。每段机动车道校验中心线和两侧偏移 28% 路宽的轮迹，共用端点另比较各段实际交会处的高程。漏面超过 6 毫米、错台超过 16 毫米、长度超过 3 厘米的局部轮迹纵坡超过 20% 均记为异常。[station_report.py](station_report.py) 另以每段 9 个中心点和 18 个路缘点复核纵横坡。毫米级误差反映模型的数值精度，不能用作真实道路实测值。

[end_checks.py](end_checks.py) 不依赖原始地图包。将停车区、球场及相连的步道换成浏览器实际使用的单精度坐标，检查三角面朝向、重叠、路缘间距、楼脚和树干。与地形求交后，逐个交叠多边形检查高差极值，同时检查下面的地形支承，区分分块插值产生的亚毫米细缝和真正的缺面。接道两端单独取高并检查中心线全程覆盖。

- [walk_levels.py](walk_levels.py) 将步道中心、两侧开口和实际三角坡面一起求解。[end_walks.py](end_walks.py) 仅在步道所在高度局部截短护栏或降低路缘，保留墙脚。复核报告中 `links[].meters` 是两端中心实测高差的较大值，`peak` 是铺装边线的局部最大坡度。
- [parking_bays.py](parking_bays.py) 依据裁切后的车场轮廓、树池和步道门口排放完整的垂直或平行泊位，分别预留 5 米、3 米的通道。车辆放置还要求底盘投影下各交叠面与拟合平面的差值不超过 5 毫米。[车场复核](../../check-street-parking.ts) 再读取实际小客车网格，核对轮胎、后视镜和车体是否落在车场与车位内。
- [site_banks.py](site_banks.py) 用半米网格把相连的路端、步道和场地接到地形。按实绘路面和场地的每个交片下调坡顶，并逐条检查外边与孔洞的坡脚。[surfaces.py](surfaces.py) 的裁切兼容两个顶点方向，避免遗漏 WebGL 朝上而在 XZ 平面上顺时针的面。
- [verge_banks.py](verge_banks.py) 在有空间的高路堤两侧放坡，并筛查距地面列车通行区约 160 米以内的中低路堤。地形不可靠或与其他构件冲突时保留实体挡墙。[bank_profiles.py](bank_profiles.py) 将每排五个点压成十个整数，[bank_contacts.py](bank_contacts.py) 逐段检查坡脚、坡肩和共用断面。[bank-signature.ts](bank-signature.ts) 按游戏解码顺序校对顶点、索引和植物落点。只追加路堤时，`portal_pack.py` 的 `--append-verges` 需要同版、未含路堤的洞口地形报告。

[flat-sections.ts](flat-sections.ts) 追踪连续至少 60 米、纵坡低于 0.2% 的地面道路。把同层直行接缝两侧的短平段按方向串起来，遇到第三支路、反向单行道或桥面即停止。每个窗口取中心和左右 7 米三条线上各 7 个点。三条线同向变化且高程差均超过 1.5 米、中位高差超过 2 米、地形坡度在 1.5% 到 12% 之间、与线性趋势的最大偏差小于 1.6 米时列入复核。桥梁、隧道与未命中的短坡不凭高程栅格直接改动。

## 从地图包重建

本版 `public/api/scenes` 已经包含补入的原图道路和地形。仅重建铺装时直接执行下面的 `run.sh build`。若还要重做延伸段，先按下一节从补图前的归档建立独立底图。同一条道路不可重复延伸。

本次输入是 2026 年 12 月 19 日的辽宁、山东、重庆三份 OpenStreetMap France 区域数据，文件名分别为 `liaoning.osm.pbf`、`shandong.osm.pbf`、`chongqing.osm.pbf`。高程目录下的 `fabdem/` 含 [13 幅参考高程](../../../docs/station-relief/fabdem.csv)。详见 [FABDEM 原始声明](../../../docs/station-relief/FABDEM-NOTICE.txt)及 [CC BY-NC-SA 4.0 许可](https://creativecommons.org/licenses/by-nc-sa/4.0/)。

站区重建需要已完成[站旁地形](../station_relief/README.md)处理、尚未铺装本版道路的原始站区文件。可传入含数字编号压缩包的目录，或含 `public/api/places/<编号>.gz` 的备份归档。请将 `before.sha256` 与对应的备份归档放在同一目录。脚本只从原件提取地图中的露天站区，遇到已经写入新路面或共边表的文件会停止。

```bash
#!/usr/bin/env bash
set -euo pipefail

sources="${METRO_SOURCE_DIR:-$HOME/MetroGo}"
maps="$sources/Geography/osmfr-20261219"
heights="$sources/Geography/terrain"
backup="$sources/Roads/before.tar"
result="$(mktemp -d "${TMPDIR:-/tmp}/metro-road-build.XXXXXXXX")"
drive_args=(build "$maps" "$heights" "$result/drive")
station_args=(build "$backup" "$maps" "$result/areas")
/bin/bash scripts/geo/road_surface/run.sh "${drive_args[@]}"
/bin/bash scripts/geo/road_surface/stations.sh "${station_args[@]}"
printf '候选地图与核查报告位于 %s\n' "$result"
```

### 从补图前的行车图复建

[extend.sh](extend.sh) 依次检查归档清单、提取未延伸的场景和 13 幅 Copernicus GLO-30 高程、从三省市地图包重读原始道路。额外需要 `zstd` 和 `shasum`。请保留归档旁的 SHA-256 清单和同名 JSON 文件。脚本在独立目录内处理行车图，复制站区和林地，复用轨道及贴图。

补路会改变绿化的可种植范围。脚本在补植后复核 [70 幅上跨公路的墩位](../bridge-decks.ts)，按更新后的林木编号生成 [铁路桥树冠避让表](../rail-bridges.ts)，再重新计算 [楼脚台地](../station_relief/aprons.ts)。桥梁计算结果保存在 `road-overpasses.json`，须与当前工程引用的同名模型一致。地图更新引起差异时，应对照柱脚和桥下车道检查变化，并在采用新墩位后重建铺装。

```bash
#!/usr/bin/env bash
set -euo pipefail

sources="${METRO_SOURCE_DIR:-$HOME/MetroGo}"
geography="$sources/Geography"
maps="$geography/osmfr-20261219"
heights="$geography/terrain"
scene_archive="$sources/Roads/before-road-extensions.tar"
terrain_archive="$geography/railway-geography-20261219.tar.zst"
result="$(mktemp -d "${TMPDIR:-/tmp}/metro-road-extend.XXXXXXXX")"
inputs=("$scene_archive" "$terrain_archive" "$maps" "$result/base")
/bin/bash scripts/geo/road_surface/extend.sh "${inputs[@]}"

export METRO_PUBLIC="$result/base/public"
export METRO_DIR="$METRO_PUBLIC/api"
export METRO_FRINGE="$result/base/sections.json"
export METRO_VEGETATION="$result/base/chongqing-vegetation.json"
drive_args=(build "$maps" "$heights" "$result/drive")
/bin/bash scripts/geo/road_surface/run.sh "${drive_args[@]}"
export METRO_PAVING="$result/drive/paving"
bun run check:street-fringe
bun run check:street-fade
bun run check:street-markings
bun run check:street-quays
```

- [fringe_inputs.py](fringe_inputs.py) 按原件清单逐份回读。[fringe_lanes.py](fringe_lanes.py) 沿 [原图编号和节点](fringe-routes.json) 接回同一条路的断口、原图岔路、分幅道路和停车区通道。沈阳四幅路以大堤路快速路两座高架桥的同侧桥头为参照，在桥头前统一出图。桥梁不会被误铺成地面道路。
- [fringe_ground.py](fringe_ground.py) 延伸地形并按已有岸线裁去江面。[fringe-levels.ts](fringe-levels.ts) 复测新道路与地块的高差。[fringe_relief.py](fringe_relief.py) 在完整里程上双向平衡挖方和填方，近轨段仍优先满足轨道、既有桥台和站区净空。重建后应同时使用同批的行车图、绿化、铺装和清单。
- [beaches.py](beaches.py) 沿重庆中坝两岸和路基共同剖分石坡。水域边界来自游戏地图。低水位便道保留原始接点，在非路口弯道内用二次曲线修圆。高程栅格在这片江滩上只记录到 168 米，裸露块石和缓坡是参考历史影像拟合的。[riprap_checks.py](riprap_checks.py) 从两块最终数据读取单精度顶点，核对接缝、重叠、反面和孔洞。

- [run.sh](run.sh) 导出线路范围、轨道限界和原始楼脚，按 OSM 共用节点与桥隧层级修复断线，按照地形和桥头约束修坡，求交并重铺路口，生成路堑、挡墙、桥柱及车流。最后按路面和实际地形放置尽端标志，按树冠最大风摆修正路侧植被，再复查整个模型。单独试做某条线路时，可在参数数组末尾添加线路编号。完整构建输出 `drive/paving`、`drive/checks`、`drive/street-canopies.json` 和 `drive/summary`。
- [stations.sh](stations.sh) 先复制完整 API 并还原 226 个露天站区，再独立求解地面、嵌轨电车和各层高架。识别隧道和有来源的支路，裁切共面区，计算护栏、桥墩、站房、楼角退让、树木及人行接道。最后复核实绘模型。输出 `areas/public/api`、`areas/docs/chongqing-vegetation.json` 和 `areas/summary`。
- [station_layers.py](station_layers.py) 保留牛角沱、铜元局、举人坝、寸滩和大剧院的多层桥跨及原图索引。更新原始地图时应对照其中的 OSM way 编号和具体路段。行车与站外图的朝向和原点不同，不能直接互换局部坐标。
- [station_approaches.py](station_approaches.py) 按 OSM 道路编号和进洞端放样。受影响的原路段保存在地块的 `stationApproaches` 字段中。[station_bores.py](station_bores.py) 生成河口两幅通道，共用竖曲线和连续洞顶，在 `stationBores` 中记录新增路段来源。改动衬砌后还要运行 `tests/road-fittings.test.ts`，核对两幅路中线及左右轮迹的净高。
- [end_sites.py](end_sites.py) 从地图包提取闭合的露天停车场和运动场。仅匹配靠近真实路端的地物。[end_grounds.py](end_grounds.py) 用 1/256 米平面坐标网格统一地形和场地交点。停车区避开车道并保留树池，运动场要有完整可用的场地。障碍或地形不允许时保留原景。候选及取舍见 `drive/driving-destinations.json` 和 `areas/station-destinations.json`，复核结果分别在两者的 `end-checks/destinations.json`。
- [turning_areas.py](turning_areas.py) 按原图节点和可用路幅选择回车半径。按同一套路面顶点绘制停车线和导流线。[court_entries.py](court_entries.py) 在斜交庭院入口对齐门洞和路缘。[traffic_signs.py](traffic_signs.py) 核对尽端标志的底座、托臂与轨道净空。[end_banks.py](end_banks.py) 顺坡回填路端，[medians.py](medians.py) 在满足净空时衔接并行道路之间的地面。
- [distant_views.py](distant_views.py) 对空间受限的远景公路洞口另外核对图块加载范围。从双向露天轨道每两米的样点出发，以七种高度和侧向偏移观察路端中间和靠近两侧的点。视线每隔最多 3 米查开挖后的地形，剩下的视线再与退让后的建筑轮廓和楼层相交检查。这是离线抽样，不含自定义机位或任意缩放。
- [quays.py](quays.py) 按 OSM 道路编号、承台轮廓和接岸位置校验寸滩港的两条服务路。路面与承台归入同一街区，引桥上的路缘逐渐收窄，停止向下生成路堤。[shore_bank.py](shore_bank.py) 从嘉陵江边短桥后的实绘路面量取高度，将砌石护岸接回岸坡，复用街区的挡墙网格。
- [quay_landing.py](quay_landing.py) 沿码头上岸引道补土坡和护面，[water_checks.py](water_checks.py) 计算道路与水面、高桩承台板面的交片。地块衔接与净空分开检查，水面仅按现有水域轮廓和标高参与。
- 青岛 13 号线西段的补图依据见[建筑数据来源及许可](../../../docs/road-network/western-source.json)。[west_atlas.py](west_atlas.py) 提取楼高和轮廓，[west_sites.py](west_sites.py) 和 [west_roofs.py](west_roofs.py) 处理街区、屋面与楼间空地，[west-footings.ts](west-footings.ts) 对齐地基。[west_checks.py](west_checks.py) 独立检查道路与楼脚。已有发布场景含这些处理结果，复测公路无需重新下载建筑图幅。

- 构建和检查均不会发布候选文件。合入通过检查的增量后，在项目根目录运行 `bun run build`。本机服务默认使用 `http://127.0.0.1:5188/`。浏览器通过游戏的真实操作入口复查行车与站区，测试使用独立存档。

## 小场景和浏览器回归

```bash
#!/usr/bin/env bash
set -euo pipefail
project="$PWD"
out="$(mktemp -d "${TMPDIR:-/tmp}/metro-road-units.XXXXXXXX")"
module="$project/scripts/geo/road_surface"
source "$module/environment.sh"
uv "${uv_args[@]}" -m unittest discover -s "$module" -p 'test_*.py'
bun test tests
bun run check:release --full
bun run check:tree-clearance
bun run check:street-trees
bun run check:traffic
bun run check:street-flow
bun run check:street-through
bun run check:street-entries
bun run check:street-markings
bun run check:street-parking
bun run check:street-fringe
bun run check:street-dividers
bun run check:street-stream
bun run check:street-stream --step=24
bun run check:street-stream --step=33
bun run check:street-distance
bun run check:street-quays
bun run check:tram-streets
bun run check:riverside
bun run check:street-camera
bun run check:street-edges
bun run check:street-links
bun run check:street-portals
bun run check:street-sections --both
bun run check:street-loading
bun run check:street-distance-browser
bun run check:street-soil
bun run check:overhead-views
bun run check:station-relief-browser --both
bun run check:stations
bun run check:relief-drives --outdoor
bun run check:relief-drives --full
bun run check:relief-drives --timing
```

[四城道路记录](../../../docs/road-network/README.md)列出了统计口径和游戏中的试驾路线。从 `check:street-camera` 到 `check:relief-drives` 均可在命令末尾加 `--report` 保存完整浏览器记录。前者比较转头前后的地景像素，`check:street-portals` 在前窗实绘帧上用 WebGL 2 遮挡查询检查双向进出洞的视线。

连续行驶分两组。`--outdoor` 在每条含露天部分的线路和独立支段上挑一个区间，正向用高画质前窗，反向用低画质车外跟随。`--full` 另跑地形专项区间及 202 路全程往返。两组均记录近景道路的逐帧加载情况并核对服务端回传的站序、车门和停站事件。

性能计时请关闭其他测试窗口，单独运行 `bun run check:relief-drives --timing --report`。它按 12 个固定区间分别记录首帧时间、主画面帧率和帧间隔分布。间隔超过 70 毫秒时，另取间隔开始前最近一份服务器快照的里程与速度，便于区分静止加载、换街区和进站。记录保存在 [performance.json](../../../docs/station-relief/performance.json)。
