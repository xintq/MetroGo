# 山地卫星影像

EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)

沿线山地使用 [EOxCloudless 2016](https://cloudless.eox.at/license-non-commercial) 的 Sentinel-2 自然色镶嵌影像，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可署名使用。影像反映拍摄时的地表状况，植被和建筑可能与现状有差异。

## 坐标与瓦片

每张 JPEG 纹理为 256 × 256 像素。文件名 `z-X-Y.jpg` 使用 Web Mercator（EPSG:3857）投影下的 XYZ 索引。`z` 是缩放级别，`X` 是列号，`Y` 是行号。索引从西北角的 (0, 0) 开始，向东列号增大，向南行号增大。

| 缩放级别 | 用途 | 瓦片数 |
| --- | --- | ---: |
| 12 | 远山 | 186 |
| 13 | 坡地 | 124 |

这些瓦片于 2026 年 12 月 18 日从 [EOX WMTS](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) 下载，保留了原始 JPEG 编码和像素尺寸。请求地址中的行号在列号之前。

```text
https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{Y}/{X}.jpg
```

游戏从本地加载这些瓦片。有关缓存与画面署名的说明见 [EOX 使用说明](https://cloudless.eox.at/documentation/faq)。
