#!/usr/bin/env bash
# 离线重建或验收。只写入用户指定的新目录，不修改原图和当前发布目录。
set -euo pipefail

function usage() {
    printf '%s\n' '重建用法  bash scripts/geo/road_surface/run.sh build 地图包目录 高程目录 新输出目录 [线路...]' >&2
    printf '%s\n' '验收用法  bash scripts/geo/road_surface/run.sh check 铺装目录 新输出目录 [线路...]' >&2
    printf '%s\n' '长平段复核  bash scripts/geo/road_surface/run.sh grades 高程目录 新输出目录' >&2
    exit 2
}

[[ "$#" -ge 3 ]] || usage
operation="$1"
shift
case "$operation" in
    build)
        [[ "$#" -ge 3 ]] || usage
        maps="$(cd "$1" && pwd -P)"
        heights="$(cd "$2" && pwd -P)"
        shift 2
        ;;
    check)
        plans="$(cd "$1" && pwd -P)"
        shift
        ;;
    grades)
        [[ "$#" -eq 2 ]] || usage
        heights="$(cd "$1" && pwd -P)"
        shift
        ;;
    *) usage ;;
esac
out="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
shift
project="$(cd "$(dirname "$0")/../../.." && pwd -P)"
if [[ -e "$out" || -L "$out" || "$out" == "$project/public/"* || "$out" == "$project/dist/"* ]]; then
    printf '%s\n' '输出必须为尚不存在的新目录。' >&2
    exit 2
fi
cd "$project"
command -v uv >/dev/null
command -v bun >/dev/null
if [[ -n "${METRO_DIR:-}" ]]; then
    METRO_DIR="$(cd "$METRO_DIR" && pwd -P)"
else
    METRO_DIR="$project/public/api"
fi
export METRO_DIR
export METRO_SCENES_IN="$METRO_DIR/scenes"
module=scripts/geo/road_surface
lines=("$@")
if [[ "$#" -eq 0 ]]; then
    for file_name in "$METRO_DIR"/scenes/*.gz; do
        lines+=("$(basename "$file_name" .gz)")
    done
fi
trams=()
for id in "${lines[@]}"; do
    if [[ ! "$id" =~ ^(cq|sy|qd|dl)[a-z0-9]+$ || ! -s "$METRO_DIR/scenes/$id.gz" ]]; then
        printf '找不到露天线路 %s\n' "$id" >&2
        exit 2
    fi
    if [[ "$id" == dl201 || "$id" == dl202 ]]; then trams+=("$id"); fi
done
mkdir "$out"
source "$module/environment.sh"
if [[ "$operation" == grades ]]; then
    uv "${uv_args[@]}" "$module/flat_sections.py" "$METRO_DIR" "$heights" "$out/flat-sections.json"
    printf '结果保存在 %s\n' "$out/flat-sections.json"
    exit 0
fi
mkdir "$out/source" "$out/drawn" "$out/checks"
if [[ "$operation" == build ]]; then
    plans="$out/paving"
    uv "${uv_args[@]}" "$module/sources.py" "$METRO_DIR" "$maps" "$out/source"
    uv "${uv_args[@]}" "$module/end_sites.py" "$METRO_DIR" "$maps" "$out/source"
    for layer in bounds ground; do
        bun "$module/$layer.ts" "$out/source" "${lines[@]}"
    done
    bun "$module/substructure.ts" --base "$out/source" "${lines[@]}"
fi
for layer in corridors structures tunnel-sections; do
    bun "$module/$layer.ts" "$out/source" "${lines[@]}"
done
if [[ "$operation" == build ]]; then
    uv "${uv_args[@]}" "$module/build.py" "$METRO_DIR" "$out/source" "$heights" "$out" "${lines[@]}"
    # 先读取不带标志的实际路缘和桥下构件。按整车能通过的弯道和车型编排车流。
    mv "$plans" "$out/unrouted"
    for layer in rendered substructure; do
        bun "$module/$layer.ts" "$out/unrouted" "$out/drawn" "${lines[@]}"
    done
    bun "$module/bends.ts" "$out/unrouted" "$out/drawn" "$out/unsigned" "${lines[@]}"
    bun scripts/geo/traffic.ts --paving "$out/unsigned" "${lines[@]}"
    uv "${uv_args[@]}" "$module/traffic_signs.py" "$METRO_DIR" "$out/source" "$out/unsigned" "$out/drawn" "$plans" "${lines[@]}"
fi
city_lines=()
for id in "${lines[@]}"; do
    if [[ "$id" == cq* ]]; then city_lines+=("$id"); fi
done
if [[ "${#city_lines[@]}" -gt 0 ]]; then
    if [[ "$operation" == build ]]; then
        # 只补充最终铺装侵入的树冠索引。重建时不更改原植被层。
        mv "$plans" "$out/signed"
        bun scripts/check-tree-clearance.ts --paving "$out/signed" --setbacks "$plans" "${city_lines[@]}"
        for id in "${lines[@]}"; do
            if [[ "$id" != cq* ]]; then cp "$out/signed/$id.gz" "$plans/"; fi
        done
    fi
    bun scripts/check-tree-clearance.ts --paving "$plans" "${city_lines[@]}"
fi
for layer in rendered substructure lanes; do
    bun "$module/$layer.ts" "$plans" "$out/drawn" "${lines[@]}"
done
if [[ "$operation" == build ]]; then
    # 只有路缘、标志和楼基退让都已完成，才能安全放置路端场地。
    mv "$plans" "$out/streets"
    uv "${uv_args[@]}" "$module/end_views.py" "$METRO_DIR" "$out/source" "$out/streets" "$plans" "${lines[@]}" --drive --source "$out/source" --drawn "$out/drawn"
    # 步道落点确定后才有路缘开口。用最终的收边模型复测，不沿用开口前的网格。
    bun "$module/rendered.ts" "$plans" "$out/drawn" "${lines[@]}"
fi
if [[ "${#trams[@]}" -gt 0 ]]; then
    terminals="$project/src/world/tram-terminals.json"
    if [[ "$operation" == build ]]; then
        # 终点坡面以已经修完路缘和街角的实绘公路为准。重排车流只在新候选目录内操作。
        bun "$module/terminal-sections.ts" "$out/source"
        uv "${uv_args[@]}" "$module/terminal_build.py" "$METRO_DIR" "$out" "$plans" "$out/termini" "${trams[@]}"
        terminals="$out/termini/tram-terminals.json"
        METRO_TRAM_TERMINALS="$terminals" bun scripts/geo/traffic.ts --paving "$out/termini/paving" "${trams[@]}"
        for id in "${trams[@]}"; do cp "$out/termini/paving/$id.gz" "$plans/"; done
        bun "$module/rendered.ts" "$plans" "$out/drawn" "${trams[@]}"
        bun "$module/lanes.ts" "$plans" "$out/drawn" "${trams[@]}"
    fi
    bun "$module/terminal-draw.ts" "$plans" "$out/drawn" "$terminals" "${trams[@]}"
    uv "${uv_args[@]}" "$module/terminal_checks.py" "$METRO_DIR" "$out" "$plans" "${trams[@]}"
fi
if [[ "$operation" == build ]]; then
    # 终点和人行通道已确定，按最后的齐边墙范围闭合外挑路缘。重绘后再验算边坡。
    mv "$plans" "$out/curb-input"
    uv "${uv_args[@]}" "$module/median_curbs.py" "$METRO_DIR" "$out/source" "$out/drawn" "$out/curb-input" "$out/open-curbs" "${lines[@]}"
    bun "$module/kerb-ends.ts" "$out/open-curbs" "$out/finished-curbs" "${lines[@]}"
    # 只沿同层实铺面调整地图外缘的可见度，保持原有楼基、道路标高及设施退距。
    bun "$module/edge-fade.ts" "$out/finished-curbs" "$plans" "${lines[@]}"
    bun "$module/rendered.ts" "$plans" "$out/drawn" "${lines[@]}"
    # 以最后一次实绘的公路为准。洞口覆土、跨路廊道及支座不能修改路面或立交标高。
    mv "$plans" "$out/roads"
    uv "${uv_args[@]}" "$module/portal_pack.py" "$METRO_DIR" "$out/source" "$out/drawn" "$out/roads" "$plans" "$out/portal-terrain" "${lines[@]}"
fi
bun "$module/kerb-ends.ts" "$plans" --verify "${lines[@]}"
uv "${uv_args[@]}" "$module/divider_checks.py" "$METRO_DIR" "$plans" "$out/dividers.json" "${lines[@]}"
bun "$module/edge-fade.ts" "$plans" --verify "${lines[@]}"
uv "${uv_args[@]}" "$module/portal_checks.py" "$out/source" "$out/drawn" "$plans" "$out/portal-checks" "${lines[@]}"
uv "${uv_args[@]}" "$module/end_checks.py" "$METRO_DIR" "$plans" "$out/end-checks" "${lines[@]}" --drawn "$out/drawn"
uv "${uv_args[@]}" "$module/verify.py" "$METRO_DIR" "$out/source" "$plans" "$out/drawn" "$out/checks" "${lines[@]}"
bun "$module/rail-members.ts" "$out/drawn" "${lines[@]}"
uv "${uv_args[@]}" "$module/member_checks.py" "$out/drawn" "$out/members" "${lines[@]}"
bun "$module/body-checks.ts" "$plans" "$out/drawn" "$out/bodies" "${lines[@]}"
# 外圈单独绘制梁底和道路边墙。桥下和相邻的近景车道同样需要留足通行空间。
METRO_PAVING="$plans" bun scripts/check-street-distance.ts "--walls=$out/distant" "${lines[@]}"
uv "${uv_args[@]}" "$module/distant_walls.py" "$out/drawn" "$out/distant" "$out/distant-walls.json"
# 低画质会将护栏替换为实体侧墙。必须独立绘制、核对车道与轨道，不能只比较铺装。
mkdir "$out/low"
bun "$module/rendered.ts" "$plans" "$out/low" --low "${lines[@]}"
uv "${uv_args[@]}" "$module/low_detail.py" "$out" "$out/low" "$out/low-detail.json"
if [[ "$operation" == build && "$#" -eq 0 ]]; then
    bun "$module/report.ts" "$out" "$out/summary"
    uv "${uv_args[@]}" "$module/stream_coverage.py" "$METRO_DIR" "$out/source" "$out/drawn" "$out/summary/tile-coverage.json"
    uv "${uv_args[@]}" "$module/distant_views.py" "$METRO_DIR" "$out" "$out/summary/distant-views.json"
    bun "$module/background-blocks.ts" "$out"
    uv "${uv_args[@]}" "$module/distant_views.py" "$METRO_DIR" "$out" "$out/summary/background-views.json" --background "$out/background-blocks.json"
fi
printf '结果保存在 %s\n' "$out"
