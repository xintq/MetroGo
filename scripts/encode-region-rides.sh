#!/usr/bin/env bash
# 按已核过站名的实拍原片时码裁切，输出纯画面。音轨跟随实时驾驶动作单独播放。
set -euo pipefail
source_dir="$1"
output="$2"
shift 2
mkdir -p "$output"
function transcode_route_video() {
  local name="$1" source="$2" start="$3" duration="$4" crop="$5" filter="$6" rate="$7" quality="$8"
  local target="$output/$name.mp4"
  if [[ -s "$target" ]]; then return; fi
  local options=(-hide_banner -loglevel error -nostdin -threads 3 -ss "$start" -i "$source_dir/$source.mp4" -t "$duration"
    -map 0:v:0 -an -map_metadata -1 -filter_threads 2 -vf "crop=$crop,scale=$filter:flags=lanczos,setsar=1,fps=$rate,format=yuv420p"
    -c:v libx264 -preset veryfast -crf "$quality" -g "$rate" -keyint_min 5 -threads 4 -movflags +faststart -pix_fmt yuv420p)
  ffmpeg "${options[@]}" "$output/$name-part.mp4"
  ffprobe -loglevel error -show_entries stream=codec_type,width,height,duration,nb_frames -of compact "$output/$name-part.mp4"
  mv "$output/$name-part.mp4" "$target"
  du -h "$target"
}
for key in "$@"; do
  case "$key" in
    sy3) transcode_route_video sy3-fangjialan captures/sy3open 45.4 690.4 '1440:580:12:244' '1440:580' 30 21 ;;
    sy3r) transcode_route_video sy3-lida captures/sy3back 0 3180.95 '1860:810:30:154' '1440:628' 24 23 ;;
    cq2) transcode_route_video cq2-yudong captures/cq2ride 26.4 481.8 '1824:630:48:158' '1568:542' 30 22 ;;
    cq2r) transcode_route_video cq2-jiaochangkou captures/cq2rider 26.1 366.6 '1568:478:176:212' '1504:458' 30 22 ;;
    cq3) transcode_route_video cq3-airport captures/cq3ride 46.5 575 '1832:776:44:190' '1568:664' 30 22 ;;
    dl201) transcode_route_video dl201-huale captures/dl201out 15.9 430 '1872:816:24:120' '1568:684' 30 22 ;;
    dl202) transcode_route_video dl202-xiaopingdao captures/dl202trip 24.9 277.6 '1824:752:48:124' '1568:646' 30 22 ;;
    dl201r) transcode_route_video dl201-xinggong movie201R 0 3015 '1860:714:30:110' '1344:516' 24 24 ;;
    dl202r) transcode_route_video dl202-xinggong movie202R 0 3005 '1824:742:48:202' '1344:548' 24 24 ;;
    *) echo "未配置 ${key} 的转码参数" >&2; exit 1 ;;
  esac
done
