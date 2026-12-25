# 天气天空贴图

六张贴图来自 [Poly Haven](https://polyhaven.com/) 的 Pure Sky 系列。原素材采用 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/deed.zh-hans) 公共领域贡献声明，详见 [Poly Haven 授权说明](https://polyhaven.com/license)。

| 游戏文件 | 原素材 | 作者与分工 |
| --- | --- | --- |
| `clear.webp` | [Kloofendal 43d Clear](https://polyhaven.com/a/kloofendal_43d_clear_puresky) | Greg Zaal |
| `grey.webp` | [Kloofendal Overcast](https://polyhaven.com/a/kloofendal_overcast_puresky) | Greg Zaal |
| `mist.webp` | [Kloofendal 28d Misty](https://polyhaven.com/a/kloofendal_28d_misty_puresky) | Jenelle van Heerden 摄影，Greg Zaal 后期 |
| `dusk.webp` | [Qwantani Dusk 1](https://polyhaven.com/a/qwantani_dusk_1_puresky) | Greg Zaal 摄影，Jarod Guest 后期 |
| `night.webp` | [Qwantani Night](https://polyhaven.com/a/qwantani_night_puresky) | Greg Zaal 摄影，Jarod Guest 后期 |
| `snow.webp` | [Snow Field](https://polyhaven.com/a/snow_field_puresky) | Sergej Majboroda 原作，Jarod Guest 处理天空 |

## 处理方式

按素材页网址末尾的标识符查询 `https://api.polyhaven.com/files/{id}`，下载 `tonemapped.url` 指向的官方色调映射 JPG，使用 `tonemapped.md5` 校验原文件。先将 2∶1 全景图等比压缩为不超过 199,000 字节的 WebP 副本，再保留副本上半幅。左右各 12 像素做渐变混合以减轻环绕接缝。保留素材原有色调和水平方向。

成品为采用等距柱状投影的 sRGB WebP。夜空星点较多，为在单张 199,000 字节以内保留细节，`night.webp` 使用 3072 × 768，其余五张使用 4096 × 1024。水平方向覆盖 360°，左右循环。垂直方向从顶边的天顶（仰角 90°）到下边的地平线（仰角 0°），不包含下半球。
