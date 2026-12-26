# 离线音频工具

从项目根目录使用 Bun 1.5.0 运行。核对母带和计算时码只需 Bun。音频编解码需要安装支持 `libmp3lame` 的 FFmpeg。所有命令都支持 `--help`，无需 Python。

## 输入和输出

| 命令 | 输入 | 产物 |
| --- | --- | --- |
| `audio:restore` | [清单](../../docs/recording-masters.json)所列的母带目录 | 默认只读校验 SHA-256。提供 `--output` 时还会解码并写入署名 |
| `audio:announcements` | WAV 目录，可跟线路编号，如 `cq1`、`dl1classic` | 分线路 MP3 和 `api/announcements.json` |
| `audio:effects` | WAV 目录 | `train.mp3` 和通用音效时码 |
| `audio:welcome` | WAV 和署名目录 | 正反向始发广播、对应时码和署名 |
| `audio:traction` | WAV 和署名目录，可跟线路编号 | 牵引、制动及走行声、对应时码和署名 |
| `audio:doors` | 车门录音目录，每个编号对应同名的 `.m4a` 与 `.json` | 车门音轨、动画提前量、时码和署名 |
| `check:shenyang-ride` | 母带目录、已发布的沈阳 3 号线广播 | 比对 26 次到站，只有加 `--report` 才会更新[报告](../../docs/shenyang-announcements.json) |

WAV 使用 16 kHz 单声道 PCM16。恢复工具把 `sfx` 开头的 `.info.json` 放在 `captures/`，其余放在 WAV 同级目录。文件中的 `id`、`title`、`uploader` 用于署名。清单中带目录的专用原片只做校验，车门工具另读车门录音目录。

## 在独立目录制作

以下示例把结果写入新目录。将 `METRO_SOURCE_DIR` 指向实际素材根目录。可在 `audio:restore` 后用 `--only cq1` 等参数单独校验指定编号，重建整条线路前需备齐时码表涉及的所有录音。

```bash
#!/usr/bin/env bash
set -euo pipefail

sources="${METRO_SOURCE_DIR:-$HOME/MetroGo}"
out="$(mktemp -d "${TMPDIR:-/tmp}/metrogo-audio.XXXXXXXX")"
bun run audio:restore "$sources/RecordingMasters" --output "$out/wav"
bun run audio:announcements "$out/wav" --output "$out/public"
bun run audio:effects "$out/wav" --output "$out"
bun run audio:traction "$out/wav" --output "$out"
bun run audio:welcome "$out/wav" --output "$out"
bun run audio:doors "$sources/DoorAudio" --output "$out"
printf '结果保存在 %s\n' "$out"
```

为兼容原来的输出约定，报站命令的 `--output` 指向静态资源目录，其他制作命令指向项目根目录。省略 `--output` 会更新项目文件。确认输出后再同步音轨与配套时码，并重新构建。启动正式服务后可执行 `bun run check:audio`，通过 Chrome 复核各片段的边界和电平。
