# 重庆轨道交通与大连有轨电车沿线卫星影像补充记录

2026 年 12 月 18 日共新增 367 张瓦片，其中重庆轨道交通新增 365 张，大连有轨电车新增 2 张。大连两条有轨电车线路共用到 38 张瓦片，其中 17 张远山瓦片和 19 张站外地表瓦片沿用已有影像。相邻车站共用的瓦片只计一次。

| 地区 | 用途 | 缩放级别 | 新增张数 | 新增瓦片 X 列号 | 新增瓦片 Y 行号 |
| --- | --- | ---: | ---: | ---: | ---: |
| 重庆 | 沿线远山 | 12 | 92 | 3253–3264 | 1690–1700 |
| 重庆 | 站外地表 | 14 | 273 | 13017–13054 | 6767–6796 |
| 大连 | 沿线远山 | 12 | 1 | 3433 | 1567 |
| 大连 | 站外地表 | 14 | 1 | 13723 | 6270 |

表中范围表示实际瓦片索引的最小值和最大值，游戏仅收录沿线与站点附近用到的瓦片。文件名 `z-X-Y.jpg` 使用 Web Mercator（EPSG:3857）投影下的 XYZ 索引。远山瓦片存放在本目录，站外地表瓦片存放在 [places](../places/) 目录。每张图片保留原始 JPEG 编码和 256 × 256 像素尺寸，游戏从本地加载。

## 来源与许可

EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)

[EOxCloudless 2016](https://cloudless.eox.at/license-non-commercial) 使用 Sentinel-2 自然色镶嵌影像，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可署名使用。影像反映 2016 至 2017 年的地表状况，可能缺少当时尚未建成的车站、轨道和建筑。

[EOX WMTS](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) 请求先写行号 Y，再写列号 X。

```text
https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{Y}/{X}.jpg
```

原有瓦片的范围和署名见[山地影像说明](SOURCE.md)和[站外地表影像说明](../places/SOURCE.md)。
