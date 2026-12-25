# 男孩乘客 Male_Child_02

这位虚构的中国小学生约 10 岁，留自然黑色短发，穿原模型的橙棕色短袖上衣、深灰褐色短裤和鞋。头发和脸共用一张贴图。

| 文件 | 用途 | 尺寸 | 字节数 |
| --- | --- | --- | ---: |
| `Male_Child_02-cn.webp` | 游戏头部 | 768 × 768 | 125382 |
| `Male_Child_02-body.webp` | 游戏身体 | 1024 × 1024 | 185338 |
| `Male_Child_02-head.webp` | 原始头部颜色与 UV 核对 | 768 × 768 | 120032 |

## 来源与许可

角色和原始漫反射贴图来自 [Microsoft Rocketbox 的 Male_Child_02](https://github.com/microsoft/Microsoft-Rocketbox/tree/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Male_Child_02)。版权归 Microsoft 所有，项目附有 [MIT 许可原文](TEXTURE_SOURCES.md#上游许可原文)。此模型的上游文件前缀是 `cm012`。下载后按上游 Git 对象哈希校验，两份原件均为 12,582,956 字节。

| 上游文件 | Git blob SHA-1 |
| --- | --- |
| [cm012_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Male_Child_02/Textures/cm012_head_color.tga) | `899fac07d89cf85696beb33ee0b782a6056420f3` |
| [cm012_body_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Male_Child_02/Textures/cm012_body_color.tga) | `11e5406d5270364089ed7489f1497c994ad7cf81` |

## 加工步骤

1. 用 Lanczos 重采样生成 WebP 副本，保留原始方向和 UV。读取 `Male_Child_02.glb` 中的 `TEXCOORD_0`、三角形索引、关节与权重，按连通性区分脸、眼球、口腔、衣服和四肢。
2. 将改绘的 1024 × 1024 头部贴图等比缩放至 768 × 768，供配准使用。
3. 用局部灰度模板匹配两处眼缝、两个鼻孔和嘴缝，以薄板样条插值校正位置。保留改绘后的眉形、短发和脸部色彩，在五官开口处融合原图亮度细节。头部 UV 外缘和颈部用原纹理校色衔接，眼球、口腔独立区域沿用原图。比较六档 WebP 编码的暗区质心偏差，选择偏差最小的一档。
4. 对身体贴图的颈部、手臂、手、小腿和足部皮肤做分段颜色映射。给各 UV 岛外缘留出采样余量，避免衣物染色。保留衣服、鞋底与鞋面原始纹理。

## 数值校验

在 768 × 768 的贴图上，取各处灰度低于局部第 35 百分位的像素，以灰度差的平方为权重求暗区质心。对照原始头部副本，五个质心的最大偏移从改绘后的 6.96 像素降至成品的 0.12 像素。眼部、鼻部和嘴缝区域的灰度皮尔逊相关系数分别为 0.998、0.996 和 0.999。正脸区域灰度拉普拉斯方差从原图的 96.4 变为成品的 160.1。

头发、面颊和手部的 RGB 中位数分别为 `(25, 23, 21)`、`(195, 143, 113)` 和 `(189, 137, 110)`。按 `Hand` 和 `Finger` 关节权重定位手部，再把手部与面颊的 RGB 中位色转换至 CIELAB。相对成品面颊的手部 ΔE76 从 35.61 降至 2.64。颈部接缝附近 17 对采样点的头部和身体两侧 RGB 中位数分别为 `(173, 125, 98)` 和 `(173, 123, 96)`。上衣和短裤区域校色前后的灰度相关系数分别为 0.9996 和 0.9988。

检查范围为解码后的 WebP 和模型的几何数据，未做目视审核。
