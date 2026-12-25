#!/usr/bin/env bash
# 从未铺装的站区图构建独立候选版或复核现有安装，绝不覆盖输入和发布目录。
set -euo pipefail

function station_usage() {
    printf '%s\n' '重建  bash scripts/geo/road_surface/stations.sh build 原始站区目录或备份包 地图包目录 新输出目录' >&2
    printf '%s\n' '复核  bash scripts/geo/road_surface/stations.sh check API目录 新输出目录' >&2
    exit 2
}

[[ "$#" -ge 3 ]] || station_usage
project="$(cd "$(dirname "$0")/../../.." && pwd -P)"
module="$project/scripts/geo/road_surface"
relief="$project/scripts/geo/station_relief"
mode="$1"
case "$mode" in
    build)
        [[ "$#" -eq 4 ]] || station_usage
        if [[ -d "$2" ]]; then
            original="$(cd "$2" && pwd -P)"
        else
            [[ -f "$2" ]] || station_usage
            original="$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"
        fi
        maps="$(cd "$3" && pwd -P)"
        for region in liaoning shandong chongqing; do
            [[ -s "$maps/$region.osm.pbf" ]] || station_usage
        done
        target="$4"
        ;;
    check)
        [[ "$#" -eq 3 ]] || station_usage
        api="$(cd "$2" && pwd -P)"
        target="$3"
        ;;
    *) station_usage ;;
esac
out="$(cd "$(dirname "$target")" && pwd -P)/$(basename "$target")"
if [[ -e "$out" || -L "$out" || "$out" == "$project/public/"* || "$out" == "$project/dist/"* ]]; then
    printf '%s\n' '输出必须是发布目录以外尚不存在的新目录。' >&2
    exit 2
fi
command -v uv >/dev/null
command -v bun >/dev/null
mkdir "$out"
cd "$out"
source "$module/environment.sh"
function run_station_data() {
    local file_name="$1"
    shift
    uv "${uv_args[@]}" "$module/$file_name.py" "$@"
}

if [[ "$mode" == build ]]; then
    mkdir public docs
    api="$out/public/api"
    cp -R "$project/public/api" "$api"
    run_station_data station_inputs "$original" "$api"
    run_station_data sources "$api" "$maps" "$out/source"
    run_station_data end_sites "$api" "$maps" "$out/source"
fi
export METRO_DIR="$api" METRO_AREA_DIR="$api/places" METRO_SCENES_IN="$api/scenes"
if [[ "$mode" == build ]]; then
    run_station_data station_build "$api" "$out/ground"
    run_station_data station_grade "$out/ground" "$out/bed"
    run_station_data station_lift "$out/bed" "$out/source" "$out/lift"
    run_station_data station_assemble "$out/bed" "$out/source" "$out/assembly" --spans "$out/lift"
    stations=()
    changed=()
    gardens=()
    while read -r n flag; do
        [[ "$n" =~ ^[0-9]+$ ]]
        stations+=("$n")
        if [[ "$flag" == yes ]]; then changed+=("$n"); fi
        if [[ -f "$api/parks/$n.gz" ]]; then gardens+=("$n"); fi
    done < <(bun -e 'for(const [n,r] of Object.entries(await Bun.file("bed/base.json").json())) console.log(n,r.terrain?"yes":"no")')
    files=("$out/assembly/places/"*.gz)
    [[ "${#stations[@]}" -eq 226 && "${#files[@]}" -eq "${#stations[@]}" && "${#gardens[@]}" -eq 114 ]]
    cp "${files[@]}" "$api/places/"
    bun "$relief/settle.ts" "$api" "${changed[@]}"
    bun "$project/scripts/geo/chongqing/plant.ts" "$out/gardens" "${gardens[@]}"
    bun "$module/station-plants.ts" "$out/gardens" "$out"
    bun "$relief/aprons.ts" --write "${stations[@]}"
    run_station_data station_fronts "$api" "$out/fronts"
    replacements=("$out/fronts/places/"*.gz)
    cp "${replacements[@]}" "$api/places/"
    run_station_data end_views "$api" "$out/source" "$api/places" "$out/destinations"
    grounds=("$out/destinations/"*.gz)
    cp "${grounds[@]}" "$api/places/"
    bun "$project/scripts/geo/chongqing/plant.ts" --verify
    bun "$relief/aprons.ts"
fi
run_station_data end_checks "$api" "$api/places" "$out/end-checks"
run_station_data station_verify "$api" "$api/places" "$out/verify" --railwork --scenery
run_station_data station_report "$api" "$out/verify" "$out/summary"
bun "$project/scripts/check-station-streets.ts"
bun "$project/scripts/check-plazas.ts"
bun "$project/scripts/check-station-viaducts.ts"
bun "$project/scripts/check-buildings.ts"
printf '核查结果保存在 %s\n' "$out/summary"
