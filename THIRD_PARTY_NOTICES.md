# 第三方许可与署名

[GPL-3.0-only](LICENSE) 适用于 MetroGo 的原创程序代码，包括游戏逻辑、渲染、界面、工具脚本和测试。第三方代码、字体、数据和美术素材沿用各自的许可。将数据写入源码或转换为游戏格式不会改变数据本身的授权。

## 公开分发前需要核实的内容

以下资料记录了来源，现有记录尚未确认其公开再分发权。发布仓库或游戏包前，请取得相应授权，或移除、替换有关内容。

- [百度街景](public/world/street/SOURCE.md)包含 717 张全景图。[塔河湾站修复版](public/world/refined-street/SOURCE.md)另有 1 张，制作记录注明仅用于本机游戏。
- [沈阳 3 号线沿线照片](public/world/rail-views/SOURCE.md)包括从第三方作品截取的 5 帧画面。另请核实[重庆 9 号线车头](public/world/fleet-hd/CQ9.md)等未明确标注开放许可的车辆贴图。
- [四城运营商标志](public/world/operators/SOURCE.md)的权利归各自权利人。MetroGo 的游戏名称和[游戏标志](public/brand/)也不随代码授予商标权。
- [线网数据](public/api/network.json)含由高德地图地铁线网资料转换的站序、站名和坐标，请核实上游数据使用条款。

## 地图与地形

| 来源 | 适用范围及条款 |
| --- | --- |
| [© OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright) | [轨迹](public/api/tracks.json)、路网与部分[绿化数据](public/world/foliage/CHONGQING.md)使用 OSM 数据。相关数据库适用 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)，公开使用或分发时须遵守署名和衍生数据库共享要求。 |
| [GlobalBuildingAtlas](https://github.com/zhu-xlab/GlobalBuildingAtlas) | [青岛 13 号线西段数据清单](docs/road-network/western-source.json)区分 ODbL 1.0 建筑轮廓和采用 [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) 的补充轮廓及楼高。 |
| [Copernicus DEM](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM) 与 [FABDEM V1-2](https://data.bris.ac.uk/datasets/s5hqmjcdj8yo2ibzi9b4ew3sn/) | 布里斯托大学的 FABDEM 数据及相应的坡面、断面改编采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。请保留[原始声明](docs/station-relief/FABDEM-NOTICE.txt)和[高程数据清单](docs/station-relief/fabdem.csv)。 |
| [ESA WorldCover](https://esa-worldcover.org/) | 沿线林地和灌丛分布参考土地覆盖数据。使用时请保留所用版本的署名及 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 声明。 |

[沿线](public/world/ortho/SOURCE.md)、[山体](public/world/mountains/SOURCE.md)和[站外](public/world/places/SOURCE.md)的卫星纹理使用经重采样的 EOxCloudless 影像，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 署名。

> EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)

## 模型、材质与照片

- [乘客模型与动作](public/world/people/LOCAL_CAST.md)基于 Microsoft Rocketbox。保留 [Microsoft 的 MIT 许可与版权声明](public/world/people/LICENSE.md)及[纹理来源](public/world/people/TEXTURE_SOURCES.md)。
- Poly Haven 提供的[植被](public/world/foliage/SOURCE.md)、[地表纹理](public/world/materials/SOURCE.md)和[天空贴图](public/world/weather/SOURCE.md)采用 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。
- [车站照片索引](public/world/station-photos/SOURCE.md)逐张列出作者、原图、处理方式和许可版本。请保留署名、来源、许可链接及修改说明，分享改编作品时遵循相应的相同方式共享条款。
- [沈阳 9 号线车头](public/world/coachwork/SOURCE.md)使用 YuDiao1118 的照片，采用 CC BY 4.0。下表列出其他维基共享资源原图。[重庆列车](public/world/fleet-hd/CHONGQING.md)和[大连电车](public/world/fleet-hd/TRAMS.md)的对应贴图经过裁切、透视校正或清晰度修复，沿用表中的许可。

| 线路 | 实拍原图 | 作者 | 授权 |
| --- | --- | --- | --- |
| 重庆 1 号线 | [CRT01017-Shuangbei.jpg](https://commons.wikimedia.org/wiki/File:CRT01017-Shuangbei.jpg) | YuDiao1118 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 重庆 2 号线 | [CRT2 8编车车头.jpg](https://commons.wikimedia.org/wiki/File:CRT2_8%E7%BC%96%E8%BD%A6%E8%BD%A6%E5%A4%B4.jpg) | TNLHK | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 重庆 2 号线侧身参考 | [L2 Train (CCD3012 02062) entering Yuanjiagang Station, Chongqing Rail Transit 20250419.jpg](https://commons.wikimedia.org/wiki/File:L2_Train_(CCD3012_02062)_entering_Yuanjiagang_Station%2C_Chongqing_Rail_Transit_20250419.jpg) | Tim Wu | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 重庆 3 号线与空港线 | [03013 entering Huaxinjie (20191224141919).jpg](https://commons.wikimedia.org/wiki/File:03013_entering_Huaxinjie_(20191224141919).jpg) | N509FZ | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 重庆 4 号线 | [CCD5061.jpg](https://commons.wikimedia.org/wiki/File:CCD5061.jpg) | YuDiao1118 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 重庆 5 号线 | [CCD5070.jpg](https://commons.wikimedia.org/wiki/File:CCD5070.jpg) | YuDiao1118 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 重庆 6 号线、东站段与国博线 | [Chongqing Rail Transit Line 6 Train at Grand Theater Station (Feb 2026).jpg](https://commons.wikimedia.org/wiki/File:Chongqing_Rail_Transit_Line_6_Train_at_Grand_Theater_Station_(Feb_2026).jpg) | 珠城铁路迷 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| 重庆 10 号线 | [Chongqing Rail Transit DKZ108-10066 leaving Changhe Station (Feb 2026).jpg](https://commons.wikimedia.org/wiki/File:Chongqing_Rail_Transit_DKZ108-10066_leaving_Changhe_Station_(Feb_2026).jpg) | zhip | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| 重庆 15 号线 | [Chongqing Rail Transit 15006 leaving Jingkou Station (Nov 2026).png](https://commons.wikimedia.org/wiki/File:Chongqing_Rail_Transit_15006_leaving_Jingkou_Station_(Nov_2026).png) | class begin | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| 重庆 18 号线 | [CCD5060.jpg](https://commons.wikimedia.org/wiki/File:CCD5060.jpg) | YuDiao1118 | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 重庆环线 | [Chongqing Rail Transit DKZ101-00566 arriving Luojiaba Station (Feb 2026).jpg](https://commons.wikimedia.org/wiki/File:Chongqing_Rail_Transit_DKZ101-00566_arriving_Luojiaba_Station_(Feb_2026).jpg) | zhip | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| 江跳线 | [JT015 at MetroTrans 2022 (20230427113828).jpg](https://commons.wikimedia.org/wiki/File:JT015_at_MetroTrans_2022_(20230427113828).jpg) | N509FZ | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 大连 201 路 | [DL3000 Tram.jpg](https://commons.wikimedia.org/wiki/File:DL3000_Tram.jpg) | Samson Ng . D201@EAL | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| 大连 202 路 | [Dalian Tram 202 FG4.jpg](https://commons.wikimedia.org/wiki/File:Dalian_Tram_202_FG4.jpg) | Chihyuen | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |

## 软件与字体

依赖版本以 [bun.lock](bun.lock) 为准。分发包含下列组件的构建产物时，请附上对应版本的版权及许可原文。安装依赖后可在以下位置找到它们。

| 组件 | 许可 | 许可文件 |
| --- | --- | --- |
| Three.js | MIT | `node_modules/three/LICENSE` |
| Lucide 图标及其中源自 Feather 的图标 | ISC、MIT | `node_modules/lucide/LICENSE` |
| Barlow 和 Barlow Condensed 字体 | SIL Open Font License 1.1 | `node_modules/@fontsource/barlow/LICENSE`、`node_modules/@fontsource/barlow-condensed/LICENSE` |
| ws（开发服务器） | MIT | `node_modules/ws/LICENSE` |
| Flatbush（道路网格空间索引） | ISC | `node_modules/flatbush/LICENSE` |
| polygon-clipping（地形和水域裁切） | MIT | `node_modules/polygon-clipping/LICENSE.md` |
