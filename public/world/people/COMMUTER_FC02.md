# 约 11 岁的女孩乘客

这名虚构的小学生沿用 `Female_Child_02` 的橄榄绿长袖衣装、长裤和深色鞋。两版角色共用身体贴图，头部按实际网格选用。

| 文件 | 适用网格与用途 |
| --- | --- |
| `Female_Child_02-school.webp` | `Female_Child_01` 头部网格，保留自然黑发和独立发束，融入本次改绘的脸部 |
| `Female_Child_02-cn.webp` | `Female_Child_02` 原始头部网格，保留酒红色包头巾 |
| `Female_Child_02-body.webp` | `Female_Child_02` 身体网格 |
| `Female_Child_02-head.webp` | 供核对的 `Female_Child_02` 原始头部颜色与 UV 布局 |

## 来源与许可

微软 [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox/tree/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children) 模型和贴图采用 [MIT 许可](TEXTURE_SOURCES.md#上游许可原文)。`Female_Child_02` 的原始颜色贴图均为 2048 × 2048。下载后对照该版本文件清单核验了 Git 对象哈希值。

| 文件 | Git 对象 SHA-1 |
| --- | --- |
| [cf011_head_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Female_Child_02/Textures/cf011_head_color.tga) | `72953e211787f725ed047efafc8d195ae7f62dbd` |
| [cf011_body_color.tga](https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9/Assets/Avatars/Children/Female_Child_02/Textures/cf011_body_color.tga) | `8764e6f4749f9c526c909f1130fd2e54b0fef888` |

黑发版另使用项目中已有的 [Female_Child_01-cn.webp](Female_Child_01-cn.webp) 作为发型、颈部和五官开口的配准底图，来源见[原角色说明](CHILD_PASSENGERS.md)。该文件保留原样。

## 加工与配准

在原 UV 方向按 Lanczos 缩放，头部为 768 × 768，身体为 1024 × 1024。

将改绘的 1024 × 1024 头部贴图缩放至 768 × 768 后测量。原网格上的酒红色布料从头顶连续延伸到双肩，成品沿用布料原色，只对脸部应用改绘结果。

以双眼、双鼻孔、嘴缝和眉毛暗区的加权质心为控制点，使用薄板样条做局部配准。按脸颊中位色校色，在面孔边缘、眼眶、嘴缝和鼻孔处逐渐降低改绘层的不透明度，保留原始开口和接缝。颈部、独立眼球和口腔使用各自网格的底图。

两款模型正脸区域各有 467 个不同的 UV 坐标。在 768 × 768 贴图上，左右眼区双向最近点最大距离分别为 1.04 和 0.62 像素，嘴唇区域为 0.06 像素。黑发版将上一步合成的脸部按相同方法再次配准到 `Female_Child_01`。解码后两束黑发的 RGB 中位数分别为 `(31, 27, 25)` 和 `(33, 28, 26)`，与底图一致。

身体沿用原图的衣料和鞋款。根据手指及手掌对应的骨骼权重选取两个手部 UV 岛，将手部 RGB 向两版脸颊中位色的平均值调整 78%，脚部仅对肤色区域做相应校色。

## 数值校验

在解码后的头部贴图上，用左右眼、左右鼻孔和嘴缝五处暗区质心测量最大位置偏差。每版以对应的原始头部或黑发底图作基准。相关系数按五处局部灰度分别计算。锐度为正脸局部灰度拉普拉斯方差。手脸色差按手部与面颊 RGB 中位色转换至 CIELAB 后的 ΔE76 计算。

| 版本 | 最大偏差（像素） | 左右眼、左右鼻孔、嘴缝相关系数 | 正脸锐度 | 手脸色差 |
| --- | ---: | --- | ---: | ---: |
| 配准前的改绘图 | 1.075 | 0.978 / 0.978 / 0.972 / 0.973 / 0.948 | 145.0 | — |
| 原网格头巾版 | 0.071 | 0.997 / 0.997 / 0.993 / 0.992 / 0.977 | 118.7 → 105.4 | 5.61 → 2.24 |
| 普通黑发版 | 0.161 | 0.985 / 0.982 / 0.973 / 0.965 / 0.942 | 52.9 → 68.8 | 4.59 → 3.19 |

这些测量覆盖平面贴图和模型 UV，实际外观还受游戏中的头部网格、动画和光照影响。
