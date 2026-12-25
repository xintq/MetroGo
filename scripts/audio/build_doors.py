"""将经过试听的原声片段整合为一个可随机访问的音轨，保留原始时序，不合成提示音。"""
from pathlib import Path
import json
import subprocess
import sys

import numpy as np
from scipy.signal import butter, sosfiltfilt

# 每组依次是录音名、起止秒和门扇开始移动前的时间。门扇移动时乘客须已离开门区。
CUTS = {
    'dl1': [('sfxdoors', 7.57, 11.17, 1.53), ('sfxusersdl', 24.09, 29.64, 2.12)],
    'dl2': [('sfxdoors', 98.36, 100.97, .44), ('dl2a', 19.91, 26.98, 3.28)],
    'dl3': [('dl3', 1.28, 5.96, 1.22), ('dl3', 16.4, 23.08, 3.04)],
    'dl3b': [('sfxdoors', 220.66, 224.51, .25), ('sfxusersdl', 96.89, 103.02, 2.74)],
    'dl5': [('dl5', 1.04, 4.26, 1.04), ('dl5', 16.48, 22.49, 2.05)],
    'dl12': [('dl12a', .04, 3.69, .31), ('dl12a', 11.72, 18.70, 2.97)],
    'dl13': [('dl13', .75, 4.58, .36), ('dl13', 14.79, 21.37, 2.95)],
    'sy1': [('sydoors', 34.93, 38.43, .22), ('sydoors', 45.31, 51.05, 2.73)],
    'sy2': [('sydoors', 86.57, 90.75, .85), ('sy2a', 35.29, 41.10, 2.35)],
    'sy3': [('sy3a', 174.32, 178.4, .63), ('sy3', 37.05, 41.10, .96)],
    'sy4': [('sy4', .07, 3.88, .61), ('sy4', 34.28, 40.41, 2.72)],
    'sy9': [('sy9', .18, 3.77, .39), ('sy9', 16.69, 23.17, 2.94)],
    'sy10': [('sy10', 23.51, 26.67, .21), ('sy10', 60.49, 66.09, 2.27)],
    'qd1': [('sfxqdDoor', 4.77, 9.71, 1.74), ('sfxqdDoor', 22.26, 27.93, 2.11)],
    'qd2': [('sfxqdDoor', 114.13, 118.93, 1.02), ('sfxqdDoor', 130.57, 136.18, 2.04)],
    'qd3': [('sfxqdDoor', 142.45, 146.84, .45), ('sfxqdDoor', 164.44, 169.04, 1.3)],
    'qd4': [('sfxqdDoor', 202.75, 206.08, 1.09), ('sfxqdDoor', 221.16, 227.04, 1.78)],
    'qd6': [('sfxqdDoor', 233.3, 237.8, 1.24), ('sfxqdDoor', 252.93, 258.29, 1.86)],
    'qd8': [('sfxqdDoor', 265.56, 269.12, .22), ('sfxqdDoor', 291.48, 296.09, 1.52)],
    'qd11': [('sfxqdDoor', 334.57, 338.99, .61), ('sfxqdDoor', 350.92, 356.64, 2.13)],
    'qd13': [('sfxqdDoor', 359.98, 364.33, .71), ('sfxqdDoor', 376.77, 382.0, 1.87)],
}
# 重庆全网合集由画面线路与车型字幕定位，声谱中门铃的起落及机械冲击用来对齐门扇。
# 15 号线另取金童路站实录。两条有轨电车使用本线原速前方展望中的站停原声。
CUTS.update({
    'dl201': [('tram201r',273.42,276.75,.41), ('tram201r',285.28,289.13,1.58)],
    'dl202': [('tram202r',199.71,202.76,.41), ('tram202r',215.63,219.45,1.14)],
    'cq1': [('cqdoors',103.56,107.74,1.37), ('cqdoors',112.75,119.58,3.8)],
    'cq2': [('cqdoors',287.29,292.19,1.82), ('cqdoors',299.37,304.56,2.44)],
    'cq3': [('cqdoors',310.18,315.16,1.76), ('cqdoors',318.42,325.22,3.48)],
    'cq3b': [('cqdoors',391.05,395.98,1.6), ('cqdoors',400.12,406.41,3.29)],
    'cq4': [('cqdoors',452.28,456.84,1.47), ('cqdoors',461.69,467.54,2.65)],
    'cq5': [('cqdoors',497.56,501.72,1.36), ('cqdoors',507.49,514.06,3.48)],
    'cq6': [('cqdoors',519.23,524.38,1.94), ('cqdoors',527.47,533.86,3.38)],
    'cq6b': [('cqdoors',641.98,647.61,2.8), ('cqdoors',651.17,657.46,3.18)],
    'cq9': [('cqdoors',664.09,667.73,.65), ('cqdoors',673.66,679.22,2.76)],
    'cq10': [('cqdoors',709.09,713.32,1.25), ('cqdoors',720.47,726.61,2.9)],
    'cq15': [('door15F',40.21,46.54,3.1), ('door15F',56.37,63.41,3.69)],
    'cq18': [('cqdoors',759.38,763.73,1.45), ('cqdoors',768.58,775.11,3.16)],
    'cqgb': [('cqdoors',622.04,627.94,2.33), ('cqdoors',631.88,638.68,3.4)],
    'cqloop': [('cqdoors',4.93,8.94,.97), ('cqdoors',14.33,21.13,3.48)],
    'cqjt': [('cqdoors',781.18,785.42,1.39), ('cqdoors',790.03,796.32,3.29)],
    'cqbt': [('cqdoors',801.04,806.38,2.26), ('cqdoors',811.64,817.75,3.17)],
})
RATE = 24000
ROOT = Path(__file__).resolve().parents[2]


def extract(file_path, start, end, isolate):
    cmd = ['ffmpeg', '-nostdin', '-loglevel', 'error', '-ss', str(start), '-i', str(file_path),
           '-t', str(round(end - start, 4)), '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-']
    raw = np.frombuffer(subprocess.check_output(cmd), dtype='<f4')
    assert abs(len(raw) / RATE - (end - start)) < .01, file_path
    # 去除低频风噪和压缩高频杂质。13 号线开门时带报站，只保留后半段原始门铃及滑门频带。
    data = sosfiltfilt(butter(3, [76, 8600], fs=RATE, btype='bandpass', output='sos'), raw)
    if isolate:
        ring = sosfiltfilt(butter(6, [2840, 3190], fs=RATE, btype='bandpass', output='sos'), raw)
        noise = sosfiltfilt(butter(4, [90, 275], fs=RATE, btype='bandpass', output='sos'), raw)
        fade = np.clip((np.arange(len(raw)) / RATE - 1.03) / .16, 0, 1)
        data = data * (1 - fade) + (ring + noise * .25) * fade
    rms = np.sqrt(np.mean(data ** 2))
    assert rms > .0001, file_path
    gain = min(.109 / rms, 1.64 / np.max(np.abs(data)))
    data = np.tanh(data * gain)
    n = round(.047 * RATE)
    fade = np.linspace(0, 1, n)
    data[:n] *= fade
    data[-n:] *= fade[::-1]
    return data


def write_json(file_path, data):
    file_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def build(recordings):
    index = {}
    credits = {}
    chunks = []
    total = 0
    silence = np.zeros(round(RATE * .175))
    for line, pair in CUTS.items():
        index[line] = {}
        credits[line] = {}
        for verb, (name, start, end, lead) in zip(('open', 'close'), pair):
            info = json.loads((recordings / (name + '.json')).read_text())
            file_path = recordings / (name + '.m4a')
            data = extract(file_path, start, end, line == 'dl13' and verb == 'open')
            chunks.extend([silence, data])
            total += len(silence)
            index[line][verb] = dict(offset=round(total / RATE, 5), seconds=round(len(data) / RATE, 5), lead=lead)
            total += len(data)
            # AAC 数据包切点可能带来几毫秒差值，记录已解码样本的实际末端。
            credits[line][verb] = dict(**info, start=start, end=round(start+len(data)/RATE,5))
    chunks.append(silence)
    audio = np.concatenate(chunks).astype('<f4')
    dest = ROOT / 'public/audio/doors.mp3'
    cmd = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'f32le', '-ac', '1', '-ar', str(RATE),
           '-i', '-', '-codec:a', 'libmp3lame', '-b:a', '96k', str(dest)]
    subprocess.run(cmd, check=True, input=audio.tobytes())
    write_json(ROOT / 'src/audio/door-cues.json', index)
    write_json(ROOT / 'public/api/door-sources.json', credits)
    print(f'{len(index)} 条线路，{len(index)*2} 段门声，音轨总长 {total/RATE:.2f} 秒')


if __name__ == '__main__':
    build(Path(sys.argv[1]).expanduser())
