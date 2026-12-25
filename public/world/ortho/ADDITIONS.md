# 轨道交通沿线地表影像增补

2026 年 12 月 18 日新增 1,155 张第 15 级沿线地表瓦片，含线路外缘的 57 张。12 月 19 日为重庆轨道交通 9 号线土湾站补充 3 张，累计新增 1,158 张。大连两条有轨电车线路还复用了 20 张原有瓦片。下表为这两次增补的范围。

| 地区 | 沿线所需张数 | 新增张数 | 新增瓦片 X 列号 | 新增瓦片 Y 行号 |
| --- | ---: | ---: | ---: | ---: |
| 重庆 | 1,100 | 1,100 | 26035–26109 | 13534–13592 |
| 大连 | 78 | 58 | 27443–27460 | 12530–12541 |

表中索引范围仅表示沿线新增瓦片的最小值和最大值。文件名 `X-Y.jpg` 使用 Web Mercator（EPSG:3857）投影下的 XYZ 第 15 级索引，列号 X 向东递增，行号 Y 向南递增。

## 2026 年 12 月 21 日补齐道路外缘

跨街区的公路需要新增 33 块行车地形，涉及 32 个不同的索引。复用 9 张原有影像，另补重庆 13 张、大连 9 张、青岛 1 张。连同[最早的 919 张](SOURCE.md)及上表中的 1,158 张，本目录现有 2,100 张 JPEG。

这次使用 19 张第 14 级父瓦片，其中 12 张复用已有原图，7 张从 EOX WMTS 补取。[瓦片明细](../../../docs/road-network/fringe-ortho.csv)列出每张新图所用的原件、线路、校验值和原件地址。

## 影像来源与处理

EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)

沿线地表采用 [EOxCloudless 2016](https://cloudless.eox.at/license-non-commercial) 的 Sentinel-2 自然色镶嵌影像，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可署名使用。影像反映 2016 至 2017 年的地表状况，可能缺少后来修建的轨道、车站和楼宇。

12 月 18 日至 19 日的两地影像共使用 370 张第 14 级父瓦片，其中 295 张复用本地原图，75 张补自 [EOX WMTS](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml)。服务请求中行号 Y 在前，列号 X 在后。

```text
https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/14/{Y}/{X}.jpg
```

每张父瓦片经 Lanczos 重采样至 512 × 512 像素，按沿线所需的第 15 级索引裁切出 256 × 256 像素的区域，保存为质量 90、4:4:4 采样的 JPEG。[原始可见光波段](https://cloudless.eox.at/documentation/source-platform-description) 的空间分辨率约为 10 米，重采样不会增加实测细节。游戏从本地加载这些瓦片。
