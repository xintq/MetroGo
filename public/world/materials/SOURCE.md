# 路面与地表纹理

五张可平铺的漫反射贴图来自 [Poly Haven](https://polyhaven.com/license)，按 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 发布。表中的边长表示原始材质平铺一次大约覆盖的实景长度，供设定贴图比例时参考。项目使用通用实景材质模拟轨道沿线的地表。

| 文件 | 用途 | 原始素材 | 作者 | 边长 |
| --- | --- | --- | --- | ---: |
| `road.webp` | 沥青路面 | [Asphalt 02](https://polyhaven.com/a/asphalt_02) | Rob Tuytel | 3 米 |
| `gravel-road.webp` | 未铺装路面和砂石乡道 | [Gravel Road](https://polyhaven.com/a/gravel_road) | Amal Kumar | 2 米 |
| `slope.webp` | 草地与岩石混合边坡 | [Aerial Grass Rock](https://polyhaven.com/a/aerial_grass_rock) | Rob Tuytel | 15 米 |
| `forest.webp` | 林下土壤与碎石 | [Forest Ground 04](https://polyhaven.com/a/forest_ground_04) | Rob Tuytel 拍摄和处理，Rico Cilliers 微调 | 3.15 米 |
| `rock.webp` | 裸地与岩石 | [Aerial Ground Rock](https://polyhaven.com/a/aerial_ground_rock) | Rob Tuytel | 20 米 |

从 Poly Haven 文件接口选取每款材质的 `Diffuse → 1k → jpg`，对照接口提供的 MD5 校验下载文件。使用 cwebp 1.6.0 转为 WebP，保留原始 1024 × 1024 像素范围，不裁切或调色。加载时应按 sRGB 颜色贴图处理。
