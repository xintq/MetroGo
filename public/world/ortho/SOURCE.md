# 沿线地表卫星影像

EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)

本游戏使用 [EOxCloudless 2016](https://cloudless.eox.at/license-non-commercial) 的 Sentinel-2 自然色镶嵌影像，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可署名使用。影像反映拍摄时的地表状况，部分区域与现有线路及新建城区可能存在时间差。[原始可见光波段](https://cloudless.eox.at/documentation/source-platform-description) 的空间分辨率约为 10 米，重采样不会增加实测细节。

## 空间范围与处理

本目录收录 919 张地表纹理，按 Web Mercator（EPSG:3857）投影配准。文件名为 `X-Y.jpg`，采用 XYZ 第 15 级索引，原点在西北角，X 向东递增，Y 向南递增。

2026 年 12 月 18 日从 [EOX WMTS](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) 读取线路附近的第 14 级父瓦片。下方模板的行号在前，列号在后。

```text
https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/14/{Y}/{X}.jpg
```

每张父瓦片经 Lanczos 重采样至 512 × 512 像素，再按沿线需要裁切为 256 × 256 像素的 JPEG 地表纹理。游戏从本地加载这些纹理。[EOX 使用说明](https://cloudless.eox.at/documentation/faq) 列出了公共服务的缓存建议及画面署名要求。
