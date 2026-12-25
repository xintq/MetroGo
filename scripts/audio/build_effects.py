"""由实车单声道录音重建轮轨、会车、鸣笛及环境音，时码见 docs/audio-sources.json。"""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.io.wavfile import read
from scipy.ndimage import uniform_filter1d
from scipy.signal import butter, sosfilt

from build_announcements import encode, RATE, ROOT, SHEET

# 本机原始录音文件、均方根目标、带通上限。低端统一去除 55 Hz 以下的风振。
SIGNALS = {
    'open': ('sfxdlDoor', .119, 3900),
    'close': ('sfxdlDoor', .125, 3800),
    'horn': ('sfxdlhorn2', .144, 5900),
    'ambient': ('sfxdlDoor', .085, 3700),
    'passing': ('sfxdlh', .095, 5150),
    'rolling': ('sfxsy', .155, 5100),
    'rollingSlow': ('sfxdlrun', .142, 1400),
    'railBrake': ('sfxsy', .144, 5400),
    'dlPower': ('sfxdl3', .092, 2800),
    'dlBrake': ('sfxdl3', .079, 2300),
    'qdPower': ('sfxqd', .066, 2600),
    'qdBrake': ('sfxqd', .060, 2000),
    'syPower': ('sfxsy2', .080, 2650),
    'syBrake': ('sfxsy2', .066, 2250),
}


def process(kind, waveform, level, upper):
    filtered = sosfilt(butter(3, [55, upper], fs=RATE, btype='bandpass', output='sos'), waveform)
    rms = np.sqrt(1e-8+np.mean(filtered*filtered))
    if rms < .00015:
        raise ValueError(f'{kind} 原声为空')
    signal = filtered/rms*level
    if kind.endswith(('Power', 'Brake')):
        envelope = uniform_filter1d(signal**2, round(RATE*.85))**.5
        signal *= np.clip(.058/(envelope+.002), .36, 2.4)
    signal = np.tanh(signal)
    if kind in ('ambient', 'rolling', 'rollingSlow', 'railBrake'):
        n = round(.53*RATE)
        fade = np.linspace(0, 1, n)
        signal[:n] = signal[:n]*fade+signal[-n:]*(1-fade)
        return signal[:-n]
    fade = np.linspace(0, 1, 960)
    signal[:960] *= fade
    signal[-960:] *= fade[::-1]
    return signal


def build(directory, output):
    cues = {}
    chunks = []
    position = 0
    for kind, (source, level, upper) in SIGNALS.items():
        rate, samples = read(directory/(source+'.wav'))
        if rate != RATE or samples.ndim != 1 or samples.dtype != np.int16:
            raise ValueError(f'{source} 需要 16 kHz 单声道 PCM16')
        wave = samples.astype(np.float32)/32768.
        pieces = []
        for start, end in SHEET['effects'][kind]['cuts']:
            if not (0 <= start < end <= len(samples)/RATE):
                raise ValueError(f'{source} 切片超出原片长度')
            pieces.append(process(kind, wave[round(start*RATE):round(end*RATE)], level, upper))
        data = np.concatenate(pieces)
        blank = np.zeros(3600)
        chunks.extend([blank, data])
        position += len(blank)
        cues[kind] = [round(position/RATE, 5), round(len(data)/RATE, 5)]
        position += len(data)
    target = output/'public/audio'
    target.mkdir(exist_ok=True, parents=True)
    index = output/'src/audio'
    index.mkdir(exist_ok=True, parents=True)
    encode(target/'train.mp3', np.concatenate(chunks), '80k')
    (index/'train-cues.json').write_text(json.dumps(cues, indent=2)+'\n')
    print(len(cues), '段通用实车原声，时长', round(position/RATE, 2), '秒')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT)
    options = parser.parse_args()
    build(options.input, options.output)
