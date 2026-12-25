"""由已校过站名和时码的真实录音重建站名广播。输入为 16 kHz 单声道 PCM16 文件。"""
import argparse
from functools import lru_cache
import json
from pathlib import Path
import subprocess

import numpy as np
from scipy.io.wavfile import read
from scipy.signal import butter, sosfilt

ROOT = Path(__file__).resolve().parents[2]
RATE = 16000
SHEET = json.loads((ROOT/'docs/audio-sources.json').read_text())
SOURCES = SHEET['sources']


@lru_cache(maxsize=3)
def recording(directory, name):
    rate, signal = read(directory/(name+'.wav'))
    if rate != RATE or signal.ndim != 1 or signal.dtype != np.int16:
        raise ValueError(f'{name} 请提供 16 kHz 单声道 16 位录音')
    signal = signal.astype(np.float32)/32768.
    return sosfilt(butter(3, 105, fs=RATE, btype='high', output='sos'), signal).astype(np.float32)


def cut(directory, source, start, end):
    signal = recording(directory, source)
    if start < 0 or end <= start or end*RATE > len(signal):
        raise ValueError(f'{source} {start}–{end} 的区间越界')
    data = signal[round(start*RATE):round(end*RATE)].copy()
    level = np.sqrt(np.mean(data*data))
    if level < .00015:
        raise ValueError(f'{source} {start}–{end} 的录音是静音')
    data *= .117/max(.008, level)
    data = np.tanh(data*1.12)*.97
    fade = np.linspace(0, 1, min(320, len(data)//2))
    data[:len(fade)] *= fade
    data[-len(fade):] *= fade[::-1]
    return data


def encode(target, samples, bitrate='72k'):
    raw = (np.clip(samples, -.97, .97)*32767).astype('<i2').tobytes()
    temp = target.with_suffix('.next.mp3')
    args = ['ffmpeg', '-loglevel', 'error', '-nostdin', '-y', '-f', 's16le', '-ar', str(RATE),
            '-ac', '1', '-i', '-', '-codec:a', 'libmp3lame', '-ar', '24000', '-b:a', bitrate,
            '-write_xing', '1', '-map_metadata', '-1', str(temp)]
    subprocess.run(args, input=raw, check=True)
    temp.replace(target)


def build(directory, line, recording_plan, stops, output):
    result = {**SOURCES[recording_plan['main']], 'next': {}, 'arrival': {}, 'long': {}}
    parts = []
    position = 0
    used = []

    def add(source, start, end, kind, i, near=False):
        nonlocal position
        clip = cut(directory, source, start, end)
        if source not in used:
            used.append(source)
        parts.append(np.zeros(2800, dtype=np.float32))
        position += 2800
        cue = [round(position/RATE, 4), round(len(clip)/RATE, 4)]
        if near:
            cue.append(1)
        result[kind][str(i)] = cue
        parts.extend([clip, np.zeros(2300, dtype=np.float32)])
        position += len(clip)+2300

    for item in recording_plan['cuts']:
        i = item['i']
        if item['name'] != stops[i]['name']:
            raise ValueError(f'{line} 第 {i+1} 站与时码表不符，请检查站序')
        add(item['source'], item['start'], item['end'], item['kind'], i, item.get('near', False))
        if 'long' in item:
            add(*item['long'], 'long', i)
    for key in ('arrival', 'next'):
        if len(result[key]) != len(stops):
            raise ValueError(f'{line} {key} 缺少片段')
    result['sources'] = [SOURCES[key] for key in used]
    encode(output/'audio'/(line+'.mp3'), np.concatenate(parts))
    print(line, '已输出', len(stops), '站，', len(result['long']), '段长版', flush=True)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('lines', nargs='*')
    parser.add_argument('--output', type=Path, default=ROOT/'public')
    args = parser.parse_args()
    network = {row['id']: row['stations'] for row in json.loads((ROOT/'public/api/network.json').read_text())}
    catalog = json.loads((ROOT/'public/api/announcements.json').read_text())
    (args.output/'audio').mkdir(parents=True, exist_ok=True)
    (args.output/'api').mkdir(parents=True, exist_ok=True)
    for key in args.lines or SHEET['entries']:
        stations = network['dl1' if key == 'dl1classic' else key]
        catalog[key] = build(args.input, key, SHEET['entries'][key], stations, args.output)
    (args.output/'api/announcements.json').write_text(json.dumps(catalog, ensure_ascii=False, separators=(',', ':'))+'\n')
