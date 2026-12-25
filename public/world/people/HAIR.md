# 成人乘客的发片贴图

以下两个模型的发片原为金棕色。为与各自 `-cn.webp` 的后脑发色衔接，加载 `opacity` 材质时改用下表中的贴图。两张原始 `-opacity.webp` 均保留，来源和许可见 [TEXTURE_SOURCES.md](TEXTURE_SOURCES.md) 和 [LICENSE.md](LICENSE.md)。

| 模型 | 替换贴图 | 发片 RGB 中位数（原始 → 调整后） | 文件大小（字节） |
| --- | --- | --- | ---: |
| `Female_Adult_01` | `Female_Adult_01-hair.webp` | (154, 115, 78) → (30, 25, 21) | 192012 |
| `Female_Adult_04` | `Female_Adult_04-hair.webp` | (198, 158, 108) → (32, 25, 22) | 194338 |

`Female_Adult_07`、`Male_Adult_01`、`Male_Adult_05` 和 `Male_Adult_08` 的发片已有深色，沿用原贴图。已停用的 `Female_Adult_10` 的 `opacity` 仅用于睫毛，`Male_Adult_12` 无该材质。

## 区域和颜色校验

从 GLB 的 `opacity` 网格中排除受眼球或眼睑骨骼影响的三角形，再选取三个顶点的 `Bip01 Head` 权重均大于 0.5 的三角形。按 `TEXCOORD_0` 投影到 512 × 512 的原贴图，两款分别得到 460 和 894 个发片三角形，均排除了 208 个睫毛三角形。

表中统计发片 UV 内 Alpha ≥ 125 的像素，对应游戏的 `alphaTest = 0.49`。以原发丝的亮度为输入，分段映射到后脑发色的阴影、中间调和高光。向 UV 边界外延伸 12 像素，再用 4 像素渐变衔接，减少缩小时的金色边缘。`Female_Adult_04` 在此范围内清除了与可见像素不相邻的全透明像素的隐藏颜色，以控制文件大小。

两张贴图均以无损 WebP 编码。解码后逐像素比对原图，整张图的 Alpha、睫毛及其周围 20 像素的 RGBA，以及发片 UV 外距边界至少 16 像素处的 RGBA 均保持不变。
