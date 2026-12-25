"""离线核对沈阳 3 号线反向视频中的广播。游戏运行不依赖此脚本或母带。"""
from pathlib import Path
import argparse
import hashlib
import json
import subprocess

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import fftconvolve, stft

ROOT = Path(__file__).resolve().parents[2]
RATE = 16000
HOP = 80
MARGIN = 1.45


def decode(filename):
    result = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-i", str(filename), "-map", "0:a:0",
         "-vn", "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"],
        check=True, stdout=subprocess.PIPE,
    )
    return np.frombuffer(result.stdout, dtype="<i2")


def features(samples):
    # 取 250 到 3925 Hz。减去每个频带的平缓变化，减轻设备频响和持续轮轨声的影响。
    _, _, audio = stft(samples.astype(np.float32) / 32768, RATE, nperseg=560,
                       noverlap=560 - HOP, nfft=640)
    energy = np.log1p(np.abs(audio[10:158]) * 4500)
    detail = energy - gaussian_filter1d(energy, 12, axis=1)
    detail -= detail.mean(axis=0, keepdims=True)
    return detail / (np.linalg.norm(detail, axis=0, keepdims=True) + 2.)


def rank(signal, templates, arrival):
    # 同一窗口内比较全线各站，不将预期站名传入检索函数。
    start = arrival - 40
    sample = signal[round(start * RATE):round((arrival + 2) * RATE)]
    match = features(sample)
    scores = []
    for name, cue in templates.items():
        corr = fftconvolve(match, cue[:, ::-1], mode="valid", axes=1)
        values = corr.sum(axis=0) / cue.shape[1]
        peak = int(np.argmax(values))
        second = start + (peak - 3) * HOP / RATE
        scores.append((float(values[peak]), name, second))
    return sorted(scores, reverse=True)


def check(archive):
    masters = json.loads((ROOT / "docs/recording-masters.json").read_text())
    film = json.loads((ROOT / "docs/ride-masters.json").read_text())["sy3-lida"]
    voice = masters["Timing/sy3back"]
    if film["video"] != voice["video"]:
        raise ValueError("录音与画面的原片标识不一致")
    original = archive / voice["file"]
    with original.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != voice["sha256"]:
            raise ValueError("原片音轨与母带索引不符")
    audio = decode(original)
    library = decode(ROOT / "public/audio/sy3.mp3")
    stations = next(line["stations"] for line in json.loads(
        (ROOT / "public/api/network.json").read_text()) if line["id"] == "sy3")
    arrivals = json.loads((ROOT / "public/api/announcements.json").read_text())["sy3"]["arrival"]
    if len(film["clips"]) != len(stations) - 1:
        raise ValueError("视频区间数与站序不一致")
    templates = {}
    for i, stop in enumerate(stations):
        offset, duration = arrivals[str(i)][:2]
        clip = library[round(offset * RATE):round((offset + duration) * RATE)]
        # 只比较开头近一秒，后面的通用乘车提醒不能区分站名。
        templates[stop["name"]] = features(clip)[:, 3:200]
    rows = []
    for i, (_, arrival) in enumerate(film["clips"]):
        expected = stations[film["first"] - i - 1]["name"]
        scores = rank(audio, templates, arrival)
        best, match, second = scores[0]
        ratio = best / max(scores[1][0], 1e-8)
        accepted = match == expected and ratio > MARGIN
        rows.append({
            "station": expected,
            "estimatedStopSeconds": arrival,
            "firstMatch": match,
            "ratioToSecond": round(ratio, 2),
            "announcementSeconds": round(second, 2) if accepted else None,
        })
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("masters", type=Path, help="本地 RecordingMasters 归档目录")
    parser.add_argument("--report", action="store_true", help="更新 docs/shenyang-announcements.json")
    args = parser.parse_args()
    checks = check(args.masters.expanduser().resolve(strict=True))
    weak = [row["station"] for row in checks if row["announcementSeconds"] is None]
    print(f"核对 {len(checks)} 次到站，{len(checks)-len(weak)} 次符合声音比较条件")
    if weak:
        print("需要按站牌和停车画面复核的站点为", "、".join(weak))
    if args.report:
        target = ROOT / "docs/shenyang-announcements.json"
        target.write_text(json.dumps(checks, ensure_ascii=False, indent=2) + "\n")
