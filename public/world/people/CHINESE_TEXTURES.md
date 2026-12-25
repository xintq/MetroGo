# 中国乘客头部贴图

以下记录首批贴图的制作过程。当前乘客与司机以[四城通勤人物](LOCAL_CAST.md)为准。旧版 `Male_Adult_12` 已停止加载。

这批头部贴图沿用 [Microsoft Rocketbox 原角色](TEXTURE_SOURCES.md)的 UV 布局。游戏使用 768 × 768 的 WebP 文件，角色均为虚构人物。旧版角色 Female_Adult_10 已停用。

## 角色与文件

| 原始头部贴图 | 改绘贴图 |
| --- | --- |
| `Female_Adult_01-head.webp` | `Female_Adult_01-cn.webp` |
| `Female_Adult_04-head.webp` | `Female_Adult_04-cn.webp` |
| `Female_Adult_07-head.webp` | `Female_Adult_07-cn.webp` |
| `Female_Adult_10-head.webp` | `Female_Adult_10-cn.webp` |
| `Male_Adult_01-head.webp` | `Male_Adult_01-cn.webp` |
| `Male_Adult_05-head.webp` | `Male_Adult_05-cn.webp` |
| `Male_Adult_08-head.webp` | `Male_Adult_08-cn.webp` |
| `Male_Adult_12-head.webp` | `Male_Adult_12-cn.webp` |

## 图像编辑与配准

头部纹理在原 UV 布局上改绘。将 1024 × 1024 的改绘图按原贴图的眼缝、鼻孔和嘴缝局部配准，匹配脸颊颜色，并保留原贴图的独立眼球和口腔区域。`Male_Adult_05` 的原始嘴缝较宽，该处融合了原贴图。
