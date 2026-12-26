# 行车公路和站区路面检查

在项目根目录用 Bun 1.5.0 执行 `bun install --frozen-lockfile`。两项网格检查直接读取随项目提供的地图，调用与游戏相同的 Three.js 建模函数。无需启动游戏、浏览器或下载原始地图包。

## 复测当前安装

```bash
#!/usr/bin/env bash
set -euo pipefail
result="$(mktemp -d "${TMPDIR:-/tmp}/metro-road-check.XXXXXXXX")"
printf '核查输出位于 %s\n' "$result"
bun run check:streets "$result/drive"
bun run check:station-road-mesh "$result/areas"
```

要缩小范围，可以只运行 `bun run check:streets "$result/sample" dl12 dl202`。不指定线路时，命令会核对线路表和场景清单，再检查全部 26 条露天线路。站区检查始终覆盖全部 226 个露天站区。

输出目录的父目录必须存在，目标目录必须是发布目录和输入目录以外的新目录。全网检查会写入数 GB 的临时网格。检测到异常时命令以非零状态退出，保留已经生成的报告供定位。复核其他完整地图时可将 `METRO_DIR` 指向对应的 API 根目录，默认值为 `public/api`。

| 检查 | 数据与报告 |
| --- | --- |
| 行车 | 从 `scenes/`、`paving/` 读取线路与铺装。逐线报告在 `drive/checks/`，洞口、构件、车身分别见 `portal-checks/`、`members/`、`bodies/`。 |
| 站区 | 从 `places/` 和配套植被图层读取站区。逐站报告在 `areas/verify/`，汇总见 `areas/summary/station-network.json` 和同名 CSV。另查站区道路、广场、高架和地基。 |
| 路端 | 两项检查各自的 `end-checks/destinations.json` 记录停车区、运动场和连接步道的检测结果。 |

## 行车网格与通行空间

[verify.ts](verify.ts) 从 Three.js 实际生成的单精度路面取值。按公路中心线、路口接线、车道中心和左右轮迹与每个三角面的交叠区间检查连续性。两次取样之间的短缺口也计入检查，同一处上跨和下穿道路按标高分层。[lane-audit.ts](lane-audit.ts) 另查每个断面的接地高度，换到另一条车道时分开统计，避免跨车道误连。车身、桥墩、轨道和路缘另做空间相交检查。

`bun run check:streets "$result/drive"` 含高低两档画质及远景。[rendered.ts](rendered.ts) 用 `--low` 另画低画质模型，[low-detail.ts](low-detail.ts) 比较两档的线路清单、地块和每个路面顶点，再独立检查低画质的侧墙、桥板、护栏和立柱。对应输出为 `low-detail.json`。外圈封边与车道的交叠记录在 `distant-walls.json`。

[street-profile.ts](street-profile.ts) 对同一条路相邻且各长至少 1 米的两段，统计纵坡相差超过 10 个百分点的位置。[street-joins.ts](street-joins.ts) 配对不同道路编号的相邻端点，对双行道路按实际行进方向比较纵坡。数值用于定位游戏内的折角。

### 分幅、合流和地图外缘

- 铺装数据只在同名、同层、对向且有足够路宽的干道上收窄内侧路肩。外侧路缘不动。两边均从原中心线放样，在 1/256 米网格上取整一次。[divider-checks.ts](divider-checks.ts) 对照前后路缘多边形和实际车道宽度，另用浏览器精度的三角网复查收窄处的原中心点。偏差上限为半个网格的对角线，约 2.76 毫米。
- 根据同向三车道主路的里程和实际宽度绘制合流区虚线。沈阳大堤路快速路反向主路中间换过一次原图编号，虚线相位差在合流区内平摊。重庆通江大道、红锦大道分别用各自线路图里的断面。合流处的车道线直接画入坡面材质。
- [fade-contacts.ts](fade-contacts.ts) 按实际宽度、方向和高度核对出图道路与横街、另一幅车道的关系。[edge-fade.ts](edge-fade.ts) 在路口每个三角形内部按重心坐标补采样，防止三个顶点都在主路外的三角形把透明区域带到主路中央。桥底、路缘、立柱和车道同步淡出。
- [check-street-fringe.ts](../../check-street-fringe.ts) 在补图清单的每段和每次地块切换处重新查询实绘铺装，同时检查其余路口及弯道的实色范围。[check-street-dividers.ts](../../check-street-dividers.ts) 用 Chrome 逐帧读取分幅和合流路的像素。近景检查黄线、虚线及边线，远景不显示细标线，按相同位置核对连续的沥青。

地图制作时对照最终铺装、楼基、轨道限界和接道，找出分隔带前单独退让过早的路缘。只恢复低路缘，隔离栏保持原来的开口。[kerb-ends.ts](kerb-ends.ts) 按平面格点和毫米高程配对跨块边墙。降缘时保持车道一侧的整条共边，只在路缘石上增加断面。这样，长坐标的单精度取整不会把新顶点挤进车道。

[street-profile.ts](street-profile.ts) 按 OSM 节点复核来自不同道路的同层接缝。[clearance.ts](clearance.ts) 检查侧墙和铺装的交叠区。[street-supports.ts](street-supports.ts) 复核盖梁、门架、桥台和标志的支撑位置。[surface-audit.ts](surface-audit.ts) 检查挖方地形、分层道路、轨道净空和水面交片。

用两条 OSM 通道编号定位牛角沱的明洞和引道，在 2、3、10 号线各自的坐标中限制实际铺装的纵横坡。[滨江路检查](../../check-riverside.ts) 用当前地图的调坡数据、转弯和变速排班，检查每辆车从进洞前 20 米到出洞后 20 米的接缝。

[bends.ts](bends.ts) 以不超过 0.55 米的间隔试算轮迹与车身前后悬。在方向变化快的地方将间隔再缩小十倍，选定能沿整股车道通过的车型和转向取样距离，反推提前减速的起点。[body-checks.ts](body-checks.ts) 独立以不超过 0.5 米的间隔重新计算排程车辆的最大外形、轮轴落点和弯道速度曲线。超出可用路宽的车型不进入该车道。连微型车也无法通过的急弯只保留铺装。

[flow-routes.ts](flow-routes.ts) 按行驶方向、限速、车道数量、路面宽度和路肩收窄量拼接无岔的连续路线。桥头改名时增加连续标线检查。长路线中有车辆无法通过的急弯时，按道路接头拆开，独立试算两端。浏览器按地块取路面，各段共用同一车型、颜色、时刻与累计里程。[接缝检查](../../check-street-through.ts) 读取真实车辆实例，逐车道比较接头两侧的位置和可见度。

[member-checks.ts](member-checks.ts) 读取双向站房、轨道结构及可见隧道的实际网格。[portal-checks.ts](portal-checks.ts) 再从发布格式读回每个街区的土坡、翼墙、廊道、桥墩和补植点。两者检查路面上方 4.2 米的车行空间。竖直挡墙的水平投影没有面积，另按边线量取和沥青的高差。露天列车限界、洞内拱肩和楼脚分别核对。

[terminal-checks.ts](terminal-checks.ts) 验收大连 201、202 路两端实际接线。改图后须同步核对 `src/world/tram-terminals.json`、相应的铺装数据和车流路径。

[行车队列检查](../../check-street-stream.ts) 调用游戏正在使用的 [StreetStream](../../../src/world/street-stream.ts)。低、高画质的近景半径分别为 725 米和 1,060 米，列车移动 64 米后重排，旧地块多保留 140 米。道路接续面、桥板和相邻街区准备好后同帧换入。[首帧检查](../../check-street-loading.ts)按 661 米核对两档画质，切换驾驶室、车外和前窗。区间和出站检查另按帧核对 400 米内的道路。

行进中的密集街区分三帧准备。第一帧放地形和建筑，第二帧铺路，第三帧放植被，完成后再换入。前两帧继续检查车窗里实际保留的旧街区。[楼影队列](../../../src/world/ground-shade.ts)在空闲帧为近景外最多六块地形预先绘制楼影，启用时才把越界的部分接到邻块。[进站和进洞预备](../../../src/world/cab-reflections.ts)按帧编译前窗反射和无日照地景要用的材质。

[上跨桥实绘](../../check-overhead-views.ts)按公路与轨道交叉的具体里程取样。每幅公路各取中心和左右半幅的 55%、94% 处，用铺装三角形计算横坡面上的高度。浏览器按实际提交的三角形索引再测一次，同帧的五点均在对应路层且高度误差小于 8 毫米才计数。人行桥另查主梁实例的中心、宽度和厚度。

[近远景路面核对](../../check-street-distance.ts) 逐点比较两套网格的铺装面。用 `--walls=新目录` 可导出外围侧墙和梁底，交给 [distant-walls.ts](distant-walls.ts) 与实际铺装逐面裁切。验收脚本会自动执行这两步。[桥头实绘](../../check-street-distance-browser.ts) 在 Chrome 中跟踪桥头的铺装位置和光照。[地面接缝实绘](../../check-street-soil.ts) 用同一机位分别采集启用与禁用航片边缘过渡时的颜色，只保留数值。每组在接缝两侧各 8 厘米处取 241 对样点，比较三个颜色通道差值绝对值的平均数。

## 站区与路端

[station-verify.ts](station-verify.ts) 通过 [station-mesh.ts](station-mesh.ts) 调用游戏的站区建模函数。每段机动车道校验中心线和两侧偏移 28% 路宽的轮迹，共用端点另比较各段实际交会处的高程。漏面超过 6 毫米、错台超过 16 毫米、长度超过 3 厘米的局部轮迹纵坡超过 20% 均记为异常。[站区断面检查](station-audit-lines.ts) 另以每段 9 个中心点和 18 个路缘点复核纵横坡。毫米级误差反映模型的数值精度，不能用作真实道路实测值。

[end-checks.ts](end-checks.ts) 不依赖原始地图包。将停车区、球场及相连的步道换成浏览器实际使用的单精度坐标，检查三角面朝向、重叠、路缘间距、楼脚和树干。与地形求交后，逐个交叠多边形检查高差极值，同时检查下面的地形支承，区分分块插值产生的亚毫米细缝和真正的缺面。接道两端单独取高并检查中心线全程覆盖。

- 复核报告中 `links[].meters` 是两端中心实测高差的较大值，`peak` 是铺装边线的局部最大坡度。
- [车场复核](../../check-street-parking.ts) 再读取实际小客车网格，核对轮胎、后视镜和车体是否落在车场与车位内。
- [faces.ts](faces.ts) 的裁切兼容两个顶点方向，避免遗漏 WebGL 朝上而在 XZ 平面上顺时针的面。[bank-signature.ts](bank-signature.ts) 按游戏解码顺序校对顶点、索引和植物落点。

## 长平段复核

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

[flat-sections.ts](flat-sections.ts) 追踪连续至少 60 米、纵坡低于 0.2% 的地面道路。把同层直行接缝两侧的短平段按方向串起来，遇到第三支路、反向单行道或桥面即停止。每个窗口取中心和左右 7 米三条线上各 7 个点。三条线同向变化且高程差均超过 1.5 米、中位高差超过 2 米、地形坡度在 1.5% 到 12% 之间、与线性趋势的最大偏差小于 1.6 米时列入复核。桥梁、隧道与未命中的短坡不凭高程栅格直接改动。

## 地图来源与处理记录

当前仓库提供已生成的道路、[站旁地形](../station_relief/README.md)及复测工具。从原始地图包重建底图、铺装和地形的离线工具另行保存。行车与站外图的朝向和原点不同，不能直接互换局部坐标。

本次输入是 2026 年 12 月 19 日的辽宁、山东、重庆三份 OpenStreetMap France 区域数据，文件名分别为 `liaoning.osm.pbf`、`shandong.osm.pbf`、`chongqing.osm.pbf`。高程目录下的 `fabdem/` 含 [13 幅参考高程](../../../docs/station-relief/fabdem.csv)。详见 [FABDEM 原始声明](../../../docs/station-relief/FABDEM-NOTICE.txt)及 [CC BY-NC-SA 4.0 许可](https://creativecommons.org/licenses/by-nc-sa/4.0/)。

- 延伸段沿[原图编号和节点](fringe-routes.json)连接断口、岔路、分幅道路和停车区通道。[fringe-levels.ts](fringe-levels.ts) 复测道路与地块的高差。补路会改变绿化的可种植范围。补植后需复核 [70 幅上跨公路的墩位](../bridge-decks.ts)，按更新后的林木编号生成 [铁路桥树冠避让表](../rail-bridges.ts)，再重新计算 [楼脚台地](../station_relief/aprons.ts)。桥梁计算结果保存在 `road-overpasses.json`，须与当前工程引用的同名模型一致。地图更新引起差异时，应对照柱脚和桥下车道检查变化，并在采用新墩位后重建铺装。
- 重庆中坝两岸的水域边界来自游戏地图。高程栅格在这片江滩上只记录到 168 米，裸露块石和缓坡参考历史影像拟合。
- 站区引道按 OSM 道路编号和进洞端放样。受影响的原路段保存在 `stationApproaches` 字段中。河口两幅通道共用竖曲线和连续洞顶，在 `stationBores` 中记录新增路段来源。改动衬砌后还要运行 `bun test tests/road-fittings.test.ts`。
- 青岛 13 号线西段的补图依据见[建筑数据来源及许可](../../../docs/road-network/western-source.json)。[west-footings.ts](west-footings.ts) 对齐地基。已有发布场景含这些处理结果，复测公路无需重新下载建筑图幅。

## 小场景和浏览器回归

单元测试可单独运行。浏览器回归需要本机 Chrome，请先执行 `bun run build` 和 `bun run start`，再在另一个终端运行检查。

```bash
#!/usr/bin/env bash
set -euo pipefail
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
