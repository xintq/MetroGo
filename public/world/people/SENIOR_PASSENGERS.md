# 老年乘客贴图

两位虚构的中国老年乘客使用 [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox/tree/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults) 的成人基模。原始贴图采用 MIT 许可，版权信息及许可全文见 [TEXTURE_SOURCES.md](./TEXTURE_SOURCES.md#上游许可原文)。

| 角色 | 外观与服装 | 模型 |
| --- | --- | --- |
| 爷爷，约 72 岁 | 银灰短发，较直的灰眉，额纹和眼尾纹，深橄榄色短袖与蓝灰色长裤 | `Male_Adult_11` |
| 奶奶，约 68 岁 | 灰白头发，眉梢柔和，有眼尾笑纹和法令纹，暗梅色长袖衣装 | `Female_Adult_11` |

## 文件与来源

游戏加载 `-cn.webp` 作为头部贴图，`-head.webp` 保留未经改绘的原始头部供核对。身体和头部贴图均为 1024 × 1024，奶奶的透明发片和睫毛共用一张 928 × 928 的 RGBA 贴图。爷爷的短发位于头部贴图内。所有尺寸均按原 UV 等比缩放，沿用游戏的 `flipY=false` 设置。

| 游戏目录文件 | 字节 | 上游源文件 |
| --- | ---: | --- |
| [`Male_Adult_11-cn.webp`](./Male_Adult_11-cn.webp) | 197616 | [m001_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults/Male_Adult_11/Textures/m001_head_color.tga) |
| [`Male_Adult_11-head.webp`](./Male_Adult_11-head.webp) | 177714 | [m001_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults/Male_Adult_11/Textures/m001_head_color.tga) |
| [`Male_Adult_11-body.webp`](./Male_Adult_11-body.webp) | 181512 | [m001_body_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults/Male_Adult_11/Textures/m001_body_color.tga) |
| [`Female_Adult_11-cn.webp`](./Female_Adult_11-cn.webp) | 194356 | [f011_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults/Female_Adult_11/Textures/f011_head_color.tga) |
| [`Female_Adult_11-head.webp`](./Female_Adult_11-head.webp) | 149986 | [f011_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults/Female_Adult_11/Textures/f011_head_color.tga) |
| [`Female_Adult_11-body.webp`](./Female_Adult_11-body.webp) | 183004 | [f011_body_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults/Female_Adult_11/Textures/f011_body_color.tga) |
| [`Female_Adult_11-opacity.webp`](./Female_Adult_11-opacity.webp) | 195472 | [f011_opacity_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Adults/Female_Adult_11/Textures/f011_opacity_color.tga) |

## 编辑与配准

两名角色的原始贴图均按上游文件大小和 Git 对象哈希校验。头部纹理的改绘分辨率为 1024 × 1024。

用原贴图的眼缝、鼻孔、嘴缝和下颌作为参照，通过局部模板匹配和薄板样条变形修正新增纹理的位置。在眼缝、鼻孔和嘴缝处融合部分原图，保留独立眼球、口腔和颈部。根据 FBX 模型上同一顶点两侧的 UV 对应关系调整头发接缝。奶奶的发髻与透明发片分别调灰，使用眼睑骨骼权重分离睫毛。发片输出的透明通道与 928 像素副本逐像素一致。

服装在原有纹理和光影上调色。通过手指、手掌和面颊的骨骼权重及 UV 分区提取肤色，缩小手部与面颊的色差，同时保留局部明暗。

### 游戏目录文件的数值检查

| 检查项 | 爷爷 | 奶奶 |
| --- | ---: | ---: |
| 配准后眼、鼻、嘴的最大单轴位移 | 1 像素 | 1 像素 |
| 13 处局部匹配的最低归一化相关系数 | 0.939 | 0.965 |
| 原图与成品的额头局部锐度 | 3.61 → 21.15 | 3.50 → 10.16 |
| 面颊 RGB 中位数 | 234, 167, 136 | 208, 153, 113 |
| 手部 RGB 中位数 | 231, 163, 133 | 203, 150, 111 |
| 头顶头发 RGB 中位数 | 148, 146, 145 | 158, 156, 154 |

位移和相关系数以 1024 × 1024 原头部贴图为基准，分别对照两眼的眼角和眼缝、两侧鼻孔，以及嘴角和嘴缝。锐度为额头区域的灰度拉普拉斯方差，取样范围为横坐标 438 至 586、纵坐标 174 至 225，先以 0.72 像素标准差进行高斯平滑。以上为数值验证，角色的年龄感与神态仍需在游戏场景中目视判断。
