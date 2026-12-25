#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v bun >/dev/null 2>&1; then
  printf '%s\n' '未找到 Bun。请先安装 Bun，再打开这个启动文件。'
  read -r -p '按回车退出。' answer
  exit 1
fi
export METRO_PORT="${METRO_PORT:-5188}"
base_url="http://127.0.0.1:$METRO_PORT"
if curl -fsS --max-time 2 "$base_url/api/health" 2>/dev/null | grep -q '"service":"metro-driver"'; then
  /usr/bin/open "$base_url/"
  exit 0
fi
if [[ ! -s dist/index.html ]]; then
  if [[ ! -d node_modules ]]; then bun install --frozen-lockfile; fi
  bun run build
fi
args=(scripts/serve.ts --open)
exec bun "${args[@]}"
