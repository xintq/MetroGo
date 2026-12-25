#!/usr/bin/env bash
# 仅在需要从旧行车图重做延伸段时执行。输出不会改写 public 或 dist。
set -euo pipefail

if [[ "$#" != 4 ]]; then
    printf '%s\n' '用法  bash scripts/geo/road_surface/extend.sh 补路前归档 地理归档 地图包目录 新输出目录' >&2
    exit 2
fi
project="$(cd "$(dirname "$0")/../../.." && pwd -P)"
module="$project/scripts/geo/road_surface"
archive="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
geography="$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"
maps="$(cd "$3" && pwd -P)"
out="$(cd "$(dirname "$4")" && pwd -P)/$(basename "$4")"
if [[ -e "$out" || -L "$out" || "$out" == "$project/public/"* || "$out" == "$project/dist/"* ]]; then
    printf '%s\n' '请指定尚不存在的独立输出目录。' >&2
    exit 2
fi
for tool in uv bun zstd shasum; do command -v "$tool" >/dev/null; done
hash_args=(-a 256 -c)
(cd "$(dirname "$archive")" && shasum "${hash_args[@]}" "$(basename "${archive%.tar}").sha256")
(cd "$(dirname "$geography")" && shasum "${hash_args[@]}" checksum.sha256)
(cd "$maps" && shasum "${hash_args[@]}" SHA256SUMS)

mkdir "$out"
source "$module/environment.sh"
cd "$project"
mkdir "$out/original" "$out/public" "$out/public/api"
cp public/api/tracks.json "$out/original/"
zstd -qdc "$geography" | uv "${uv_args[@]}" "$module/fringe_inputs.py" "$archive" "$out"
uv "${uv_args[@]}" "$module/sources.py" "$out/original" "$maps" "$out/source"
uv "${uv_args[@]}" "$module/fringe_lanes.py" "$out/original" "$out/source" "$out" "$out/extensions"

# 除行车图、绿化和未生成的铺装外，复用同版地铁和原有站区数据。
export METRO_PUBLIC="$out/public" METRO_DIR="$out/public/api"
export METRO_FRINGE="$out/sections.json" METRO_VEGETATION="$out/chongqing-vegetation.json"
ln -s "$project/public/world" "$METRO_PUBLIC/world"
for origin in "$project/public/api/"*; do
    case "$(basename "$origin")" in
        scenes|parks|paving) continue ;;
        # 台地重建只允许使用独立地图。站区、林地均保留原始副本。
        places|woodland) cp -R "$origin" "$METRO_DIR/" ;;
        *) ln -s "$origin" "$METRO_DIR/" ;;
    esac
done
bun "$module/fringe-levels.ts" "$out/extensions" "$METRO_DIR/scenes"
mv "$METRO_DIR/scenes/sections.json" "$METRO_FRINGE"
(cd "$out" && bun "$project/scripts/geo/chongqing/plant.ts" "$out/canopy")
for prior in "$project/public/api/parks/"[0-9]*.gz; do
    cmp "$prior" "$out/canopy/api/parks/$(basename "$prior")"
done
mv "$out/canopy/api/parks" "$METRO_DIR/parks"
mv "$out/canopy/chongqing-vegetation.json" "$METRO_VEGETATION"

# 街道延长后，路旁补植点的位置和序号可能改变。先核对公路墩位，再按本次的
# 树冠重新求交叉铁路避让表和低侧台地。不能沿用旧植被层的序号。
bun scripts/geo/bridge-decks.ts "$out/road-overpasses.json"
cmp "$out/road-overpasses.json" src/world/road-overpasses.json
bun scripts/geo/rail-bridges.ts "$out/crossings"
for crossing in "$out/crossings/scenes/"*.gz; do
    mv "$crossing" "$METRO_DIR/scenes/"
done
scene_ids=()
for scene in "$METRO_DIR/scenes/"*.gz; do
    scene_ids+=("$(basename "$scene" .gz)")
done
bun scripts/geo/station_relief/aprons.ts --write "${scene_ids[@]}"
bun scripts/geo/rail-bridges.ts
bun scripts/geo/station_relief/aprons.ts
bun scripts/geo/station_relief/banks.ts
bun scripts/geo/station_relief/street-piers.ts
bun scripts/check-geography.ts
bun scripts/check-tree-clearance.ts
printf '补图已复核，后续建图请用 METRO_DIR=%s\n' "$METRO_DIR"
