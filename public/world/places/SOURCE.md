# 站外地表卫星影像

EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)

游戏使用 [EOxCloudless 2016](https://cloudless.eox.at/license-non-commercial) 的 Sentinel-2 自然色镶嵌影像，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可署名使用。影像反映 2016 至 2017 年的地表状况，可能缺少后来修建的车站、道路和建筑。[可见光波段的空间分辨率](https://cloudless.eox.at/documentation/source-platform-description) 约为 10 米，适合表现街区、绿地和水体的分布。

## 覆盖范围

本目录收录 510 张车站周边的 JPEG 瓦片。相邻车站可共享同一瓦片。下表给出各城所用瓦片的索引范围，仅保存车站周边需要的部分。

| 城市 | 张数 | X 列号 | Y 行号 |
| --- | ---: | ---: | ---: |
| 大连 | 148 | 13704–13744 | 6236–6273 |
| 沈阳 | 148 | 13795–13819 | 6084–6104 |
| 青岛 | 214 | 13639–13688 | 6406–6452 |

## 坐标与来源

本地文件名为 `14-X-Y.jpg`，采用 Web Mercator 投影（EPSG:3857）和 XYZ 第 14 级索引。原点在西北角，X 向东递增，Y 向南递增。每张瓦片为 256 × 256 像素。

2026 年 12 月 18 日整理自 [EOX WMTS](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml)。保留原始 JPEG 字节，未裁切或重采样。服务请求中 Y 行号在前，X 列号在后。

```text
https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/14/{Y}/{X}.jpg
```

游戏从本地加载瓦片。[EOX 使用说明](https://cloudless.eox.at/documentation/faq) 列出了公共服务的缓存建议及画面署名要求。
