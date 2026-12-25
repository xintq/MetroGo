#!/usr/bin/env bash
# 在新目录生成一套候选地图和核查记录。不会发布或写回输入地图。
set -euo pipefail

if [[ "$#" -ne 3 ]]; then
    printf '%s\n' '用法：bash scripts/geo/station_relief/rebuild.sh 原始api目录 高程目录 新输出目录' >&2
    exit 2
fi
project="$(cd "$(dirname "$0")/../../.." && pwd -P)"
source_dir="$(cd "$1" && pwd -P)"
reference_dir="$(cd "$2" && pwd -P)"
target_dir="$(cd "$(dirname "$3")" && pwd -P)/$(basename "$3")"

if [[ ! -f "$source_dir/network.json" || ! -d "$reference_dir/dem" || ! -d "$reference_dir/fabdem" ]]; then
    printf '%s\n' '需要原地图的 network.json 以及 dem 和 fabdem 两组高程。' >&2
    exit 2
fi
if [[ "$target_dir" == "$source_dir/"* || -e "$target_dir" || -L "$target_dir" ]]; then
    printf '%s\n' '请指定原地图以外尚不存在的输出目录。' >&2
    exit 2
fi
command -v uv >/dev/null
command -v bun >/dev/null
mkdir "$target_dir"
cd "$target_dir"
export METRO_DIR="$target_dir/api"
export METRO_AREA_DIR="$METRO_DIR/places" METRO_SCENES_IN="$METRO_DIR/scenes"
export METRO_PUBLIC="$target_dir/public"
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
layers="$target_dir/layers"
logs="$target_dir/logs"
reports="$target_dir/docs/station-relief"
mkdir -p "$layers" "$logs" "$reports" public docs/map-update
cp -R "$source_dir" "$METRO_DIR"
# 使用独立源码副本，生成的桥墩、街灯及人行路径只会被本轮后续步骤读取。
cp -R "$project/scripts" "$project/src" .
cp "$project/docs/dalian-pines.json" docs/
ln -s "$project/node_modules" node_modules
ln -s "$project/public/world" public/world

function run_layer() {
    local label="$1"
    shift
    local output="$logs/$label.log"
    if "$@" > "$output" 2>&1; then
        printf '已完成 %s\n' "$label"
    else
        printf '未完成 %s，详见 %s\n' "$label" "$output" >&2
        tail -n 16 "$output" >&2
        exit 1
    fi
}

uv_args=(run --no-project --python 3.13
    --with numpy==2.5.5 --with orjson==3.13.0 --with shapely==2.2.0
    --with pyproj==3.8.0 --with scipy==1.18.1 --with rasterio==1.5.2)
terrain=scripts/geo/station_relief
bake_args=("$terrain/bake.py" --source "$source_dir" --target "$METRO_DIR" --reference "$reference_dir")
run_layer bake uv "${uv_args[@]}" "${bake_args[@]}"
run_layer settle bun "$terrain/settle.ts" "$METRO_DIR"
run_layer fit bun scripts/geo/fit-buildings.ts "$METRO_DIR" --slopes
function update_maps() {
    local stage="$1" region
    shift
    local areas=()
    run_layer "$stage" uv "${uv_args[@]}" "$@"
    while IFS= read -r region; do
        [[ "$region" =~ ^([0-9]+|(cq|dl|qd|sy)[a-z0-9]+)$ ]] || { printf '地图编号错误 %s\n' "$region" >&2; exit 1; }
        areas+=("$region")
    done < "$logs/$stage.log"
    if [[ "${#areas[@]}" -gt 0 ]]; then
        run_layer "settle-$stage" bun "$terrain/settle.ts" "$METRO_DIR" "${areas[@]}"
        local fit_args=("$METRO_DIR" --slopes)
        case "$stage" in
            outer|outlines|estates|homes|edges|qinyuan) fit_args+=(--outer) ;;
        esac
        run_layer "fit-$stage" bun scripts/geo/fit-buildings.ts "${fit_args[@]}" "${areas[@]}"
    fi
}

# 对照行车和鸟瞰图后再核查接坡，最后重新计算每栋建筑与地面的真实交线。
pair_args=("$terrain/align.py" --api "$METRO_DIR" --reference "$reference_dir" --report "$reports/alignment.json")
grade_args=("$terrain/street_grades.py" --api "$METRO_DIR" --report "$reports/street-grades.json")
lots_args=("$terrain/lots.py" --api "$METRO_DIR" --reference "$reference_dir" --report "$reports/lots.json")
update_maps align "${pair_args[@]}"
update_maps streets "${grade_args[@]}"
update_maps lots "${lots_args[@]}"
# 先用完整楼栋约束配对地坪，再根据这一轮生成的错层调整道路，避免拉高相邻楼角。
paired_args=("$terrain/paired_plots.py" --api "$METRO_DIR" --reference "$reference_dir" --report "$reports/paired.json")
update_maps paired "${paired_args[@]}"
update_maps access "${paired_args[@]}" --streets
# 站外第二排建筑和露天站旁的隧道顶可能仍在视线内。依次处理残留坡地、道路误识别和大屋面。
update_maps outer "$terrain/lots.py" --outer --api "$METRO_DIR" --reference "$reference_dir" --report "$reports/outer.json"
update_maps outlines "$terrain/site_outlines.py" --api "$METRO_DIR" --report "$reports/outlines.json"
update_maps estates "$terrain/estates.py" --api "$METRO_DIR" --report "$reports/estates.json"
update_maps homes "$terrain/homes.py" --api "$METRO_DIR" --report "$reports/homes.json"
run_layer waterfront uv "${uv_args[@]}" "$terrain/waterfront.py" --api "$METRO_DIR" --report "$reports/waterfront.json"
# 外墙前留出小段缓坡。只对调整后的地图重算地基，复测另在所有建筑和站房定位完成后执行。
update_maps edges "$terrain/wall_edges.py" --api "$METRO_DIR" --apply --report "$reports/edges-before.json"
update_maps qinyuan "$terrain/qinyuan.py" --api "$METRO_DIR" --report "$reports/qinyuan.json"
run_layer podiums bun "$terrain/podiums.ts" --write --report
run_layer tram-ground bun scripts/geo/trams/ground.ts --report
run_layer zengjiayan bun "$terrain/zengjiayan.ts" --write
# 楼高、台地和树根位置变化后，重新检查换乘站各股道需要避让的具体轮廓。
run_layer projection bun scripts/geo/transfer-viaducts.ts "$layers/projection"
cp "$layers/projection/places/"*.gz "$METRO_DIR/places/"
# 上清寺路口与牛角沱住宅区支路接平后，按对应行车图分别核对车道占用时间。
run_layer traffic bun scripts/geo/traffic.ts cq2 cq3
run_layer shops bun scripts/geo/trams/streets.ts --write
ln -s ../api public/api

run_layer tram-piers bun scripts/geo/trams/bridge-piers.ts "$layers/tram-piers.json"
run_layer tram-lighting bun scripts/geo/trams/lighting.ts "$layers/tram-lighting.json"
run_layer tram-routes bun scripts/geo/tram-routes.ts "$layers/tram-routes.json"
for key in tram-piers tram-lighting tram-routes; do
    cp "$layers/$key.json" "src/world/$key.json"
done
run_layer verges bun scripts/geo/trams/verges.ts "$layers/tram-verges"
cp "$layers/tram-verges/"*.gz "$METRO_DIR/tram-verges/"
run_layer plant bun scripts/geo/chongqing/plant.ts "$layers"
cp "$layers/api/parks/"*.gz "$METRO_DIR/parks/"
cp "$layers/chongqing-vegetation.json" docs/
# 重庆的桥墩需要避开本次补植的树干。先生成新植被，避免继续沿用旧地图的避让位置。
run_layer road-overpasses bun scripts/geo/bridge-decks.ts "$layers/road-overpasses.json"
cp "$layers/road-overpasses.json" src/world/
run_layer railway bun scripts/geo/rail-bridges.ts "$layers/rail"
cp "$layers/rail/scenes/"*.gz "$METRO_DIR/scenes/"
run_layer crossing-station bun "$terrain/niujiaotuo.ts" --write
run_layer aprons bun "$terrain/aprons.ts" --write
run_layer banks bun "$terrain/banks.ts" --write
run_layer street-piers bun "$terrain/street-piers.ts" --write --report
run_layer crossing-clearance bun "$terrain/niujiaotuo.ts" --report
run_layer shade bun scripts/geo/tram-shade.ts "$layers/tram-shade"
cp "$layers/tram-shade/"*.gz "$METRO_DIR/tram-shade/"
run_layer sections bun "$terrain/sections.ts" "$METRO_DIR/ground-sections"
survey_args=("$terrain/audit.py" --api "$METRO_DIR" --baseline "$source_dir" --output "$reports" --reference "$reference_dir")
run_layer survey uv "${uv_args[@]}" "${survey_args[@]}"
cp "$reports/stations.csv" "$METRO_DIR/ground-sections/"
run_layer outer-audit uv "${uv_args[@]}" "$terrain/outer_audit.py" --api "$METRO_DIR" --baseline "$source_dir" --report "$reports/outer-audit.json"

run_layer exterior-edges uv "${uv_args[@]}" "$terrain/wall_edges.py" --api "$METRO_DIR" --report "$reports/edges.json"
run_layer wall-contacts uv "${uv_args[@]}" "$terrain/wall_contacts.py" --api "$METRO_DIR" --report "$reports/wall-contacts.json"
run_layer supports bun scripts/check-site-support.ts --report
run_layer courts bun scripts/check-roof-courts.ts --report
run_layer geometry bun scripts/check-station-relief.ts --report
run_layer buildings bun scripts/check-buildings.ts --report
run_layer geography bun scripts/check-geography.ts --report
run_layer plazas bun scripts/check-plazas.ts --report
run_layer station-streets bun scripts/check-station-streets.ts --report
run_layer rail-check bun scripts/geo/rail-bridges.ts --report
run_layer road-check bun scripts/geo/bridge-decks.ts --report
run_layer overpasses bun scripts/check-overpasses.ts --report
run_layer footbridges bun scripts/check-footbridges.ts
run_layer transfers bun scripts/geo/transfer-viaducts.ts
run_layer stations bun scripts/check-station-viaducts.ts --report
printf '候选地图已生成，等待核对报告。输出目录为 %s\n' "$target_dir"
