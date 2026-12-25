# 中国小学生乘客贴图

这两位虚构乘客分别是 10 岁男孩和 9 岁女孩。游戏中用 `-cn.webp` 作为头部材质，用 `-body.webp` 作为身体材质。`-head.webp` 保留未经改绘的头部颜色与原始 UV 布局，便于核对。头发和脸共用头部材质，两个角色均没有独立的 `opacity` 贴图。

## 来源与许可

原始模型和颜色贴图来自 [Microsoft Rocketbox 的儿童角色](https://github.com/microsoft/Microsoft-Rocketbox/tree/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children)，版权归 Microsoft 所有，项目附有 [MIT 许可原文](TEXTURE_SOURCES.md#上游许可原文)。

| 角色 | 头部 | 身体 |
| --- | --- | --- |
| `Male_Child_01` | [cm001_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Male_Child_01/Textures/cm001_head_color.tga) | [cm001_body_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Male_Child_01/Textures/cm001_body_color.tga) |
| `Female_Child_01` | [cf001_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Female_Child_01/Textures/cf001_head_color.tga) | [cf001_body_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Female_Child_01/Textures/cf001_body_color.tga) |

## 处理方法

下载后按上游的 Git 对象哈希值校验四份 TGA。沿用原图方向和 UV 布局，以 Lanczos 重采样生成头部 768 × 768、身体 1024 × 1024 的 WebP 副本。

两名角色的头部贴图均在原 UV 布局上改绘。

将 1024 × 1024 的改绘图缩放至 768 × 768 进行配准。取两处眼缝、两处鼻孔和一处嘴缝的暗区质心，以薄板样条做局部变形。接缝和开口融合原始像素，颈部、耳后、独立眼球和口腔沿用源贴图。脸颊按原图中位数还原肤色，头发保留明暗细节并降低红棕色偏色。

身体贴图保留两套长袖上衣、长裤和鞋的原始 UV 与布料明暗。男孩沿用蓝色上衣和灰蓝色长裤。女孩的上衣从高饱和洋红调整为柔和的玫瑰粉色，灰白袖子和浅蓝色长裤沿用原色。根据 FBX 的 `Hand`、`Finger` 顶点组筛选手部 UV 岛。手部以面颊中位色的 60% 和颈部中位色的 40% 为目标，保留关节纹理和掌心的明暗变化。

## 校验结果

下表使用解码后的游戏贴图。最大位置偏差指五个质心到原图对应位置的最大欧氏距离，在 768 × 768 贴图上以像素计。眼部、鼻部和嘴唇的结构相关性是与原图相同区域的灰度皮尔逊相关系数。锐度为正脸局部灰度的拉普拉斯方差。手脸色差为手部与面颊 RGB 中位色转换至 CIELAB 后的 ΔE76，越小表示两者越接近。

| 角色 | 最大位置偏差（改绘后 → 配准后） | 眼部 / 鼻部 / 嘴唇相关性 | 正脸锐度（原图 → 成品） | 手脸色差（校色前 → 校色后） |
| --- | --- | --- | --- | --- |
| 男孩 | 1.83 → 0.12 | 0.959 / 0.951 / 0.962 | 57.7 → 60.8 | 10.15 → 2.34 |
| 女孩 | 0.70 → 0.19 | 0.998 / 0.998 / 0.996 | 55.0 → 51.3 | 11.75 → 2.68 |

女孩原图右下方两束头发分别属于独立 UV 岛。成品的头顶和两束头发的 RGB 中位数分别为 `(35, 30, 27)`、`(31, 27, 25)` 和 `(33, 28, 26)`。

上述校验只覆盖平面纹理的几何与颜色，角色穿着和外观还需结合游戏中的模型与光照判断。
