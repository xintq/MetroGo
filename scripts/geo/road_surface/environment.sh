#!/usr/bin/env bash
# 两种地图共用的离线计算环境，游戏服务器本身只需 Bun。
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 RAYON_NUM_THREADS=2
export NUMBA_CACHE_DIR="$out/compiler" PYTHONPYCACHEPREFIX="$out/bytecode"
export PYTHONPATH="$project/scripts/geo/station_relief:$project/scripts/geo/road_surface"
uv_args=(run --no-project --python 3.13
    --with numpy==2.5.5 --with orjson==3.13.0 --with shapely==2.2.0
    --with pyproj==3.8.0 --with scipy==1.18.1 --with rasterio==1.5.2
    --with osmium==4.4.0 --with triangle==20250106 --with numba==0.68.1
    --with clarabel==0.11.1)
