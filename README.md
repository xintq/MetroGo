# 地铁出发！ MetroGo! v1.0.0

MetroGo 是一款在浏览器中运行的 3D 城市轨道交通驾驶模拟游戏。玩家可以驾驶地铁、有轨电车和跨座式单轨列车。游戏收录了大连、沈阳、青岛和重庆的 39 条线路及支段，覆盖 737 座车站。

[![MetroGo 游戏实机预览，点击观看 90 秒完整版](docs/trailer/preview.gif)](docs/trailer/metrogo.mp4?raw=true)

[▶ 观看 90 秒有声宣传片](docs/trailer/metrogo.mp4?raw=true) · 1080p MP4 · 配乐由游戏里的车门提示音、鸣笛和轮轨声采样编成。

## 项目功能

- **线路规划**　选择起终点、行驶方向和中途停靠站。
- **列车驾驶**　控制牵引、惰行、制动和车门，支持辅助停车与自动驾驶。
- **车队调度**　同时管理最多 12 列车，可切换驾驶、暂停运营或撤车。
- **三维场景**　切换驾驶室、车厢、站台和车外等视角，模拟昼夜、季节、雨雪和乘客上下车。
- **本地存档**　浏览器自动保存行程和设置。使用同一浏览器和访问地址即可继续游戏。

## 本地开发

项目使用 TypeScript、Vite 和 Three.js。请安装 [Bun](https://bun.sh/)（项目指定版本为 1.4.5），建议使用支持 WebGL 2 且已开启硬件加速的 Chrome。

在项目根目录安装依赖并启动开发服务。

```bash
bun install --frozen-lockfile
bun run dev
```

打开 [http://127.0.0.1:5188/](http://127.0.0.1:5188/)。Vite 提供热更新，开发服务同时运行列车模拟。在另一个终端执行 `bun test tests/train.test.ts` 可检查线路、驾驶和调度逻辑。

## 构建与部署

在已安装依赖的项目根目录执行以下命令。如果开发服务正在运行，先按 `Ctrl+C` 释放默认端口。

```bash
bun run build
bun run start
```

构建命令会检查 TypeScript 类型，将前端和静态资源输出到 `dist/`。Bun 服务默认监听 `127.0.0.1:5188`，通过 WebSocket 端点 `/simulation` 同步行车状态。部署时需保留服务端代码和运行依赖，仅托管 `dist/` 无法运行列车模拟。

- **修改端口**　用 `METRO_PORT=5189 bun run start` 启动，访问 `http://127.0.0.1:5189/`。
- **macOS 启动**　安装 Bun 后可双击 [启动地铁.command](启动地铁.command)。首次启动会自动安装依赖并构建，更新代码后请重新构建并重启服务。

分发构建产物时，请按 [GPL-3.0-only](LICENSE) 提供对应源码，并核对[第三方资源的许可与署名](THIRD_PARTY_NOTICES.md)。
