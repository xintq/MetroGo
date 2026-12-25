"""提取起点车内影像中的真实欢迎语与方向介绍。按原片静音谷剪切，绝不拼接合成词。"""
from pathlib import Path
import json
import subprocess
import sys
import numpy as np
from scipy.io.wavfile import read
from scipy.ndimage import uniform_filter1d
from scipy.signal import butter,sosfiltfilt

# 每行分别是正向、反向。时间是原片的秒数，第四列是通用欢迎语截止时刻。
entries = {
    'dl1': [('dl1',51.36,54.1,None),('dl1classic',12.42,14.85,None)],
    'dl2': [('dl2rev',10.08,13.02,None),('dl2a',46.5,49.32,None)],
    'dl3': [('dl3',44.88,53.28,None),('dl13a',83.7,89.22,86.82)],
    'dl3b': [('dl13a',186.96,189.48,None),('sfxBranchJiuli',6.6,11.04,None)],
    'dl5': [('dl5a',13.2,19.5,16.38),('dl5a',135.18,137.76,None)],
    'dl12': [('dl12a',318.24,324.6,321.48),('dl12a',172.8,178.5,175.92)],
    # 贯通车通常报开发区。以九里为终点的游戏交路使用同系统实录的“区间列车，开往九里终点站”。
    'dl13': [('sfxBranchJiuli',46.74,51.12,None),('dl13a',135.42,138.9,None)],
    'sy1': [('sy1',44.4,52.92,48.66),('sy1',1374.42,1382.7,1378.8)],
    'sy2': [('sy2',23.16,31.74,27.84),('sy2',1308.24,1316.22,1312.74)],
    'sy3': [('sy3',1255.74,1263.6,1260.3),('sy3',18.9,26.94,23.58)],
    'sy4': [('sy4',21.36,29.28,25.92),('sy4',984.42,992.76,988.92)],
    'sy9': [('sy9',26.88,35.82,32.04),('sy9',1003.44,1011.84,1008.3)],
    'sy10': [('sy10',21.54,30.42,26.46),('sy10',989.16,998.22,994.08)],
    'qd1': [('qd1',1718.64,1725.36,1721.58),('qd1',40.92,45.48,42.72)],
    'qd2': [('qd2',1050.72,1056.9,1052.94),('qd2',42.9,47.64,44.76)],
    'qd3': [('qd3',981.96,987.24,984.18),('qd3',44.28,49.56,46.2)],
    'qd4': [('qd4',877.86,883.2,880.08),('qd4',1287.36,1292.88,1289.64)],
    'qd6': [('qd6',45.12,50.46,47.28),('qd6',888.24,892.92,890.16)],
    'qd8': [('qd8',853.62,859.68,856.08),('qd8',45.54,51.6,48.06)],
    'qd11': [('qd11',696.18,701.76,698.64),('qd11',956.16,961.56,958.56)],
    'qd13': [('qd13',43.62,49.92,46.2),('qd13',939.42,945.24,941.76)],
}
# 有些实录只报线路名，可以用于正反向与任意区间。保留完整原句，不拼读起终点。
regional = {
    'dl201': ('dl201',33.48,41.82,36.78),
    'dl202': ('dl202R',28.50,36.96,31.74),
    'cq1': ('cq1',108.35,111.76,None),
    'cq2': ('cq2',146.34,150.30,None),
    'cq3': ('cq3',151.44,154.80,None),
    'cq3b': ('cq3b',13.98,17.88,None),
    'cq4': ('cq4',11.16,14.79,None),
    'cq5': ('cq5',1647.96,1651.68,None),
    'cq6': ('cq6',25.08,28.98,None),
    'cq6b': ('cq6bAlt',1.86,5.40,None),
    'cq9': ('cq9',137.22,141.31,None),
    'cq10': ('cq10',63.36,66.90,None),
    'cq15': ('cq15',.12,3.66,None),
    'cq18': ('cq18',20.94,24.84,None),
    'cqgb': ('cqgb2',68.76,72.78,None),
    'cqloop': ('cqloop',6.54,9.21,None),
    'cqjt': ('cqjt',147.18,150.42,None),
    'cqbt': ('cqbtB',124.26,126.48,None),
}
for key,entry in regional.items():
    entries[key]=[entry,entry]
entries['dl201'][1]=('dl201',33.48,36.78,36.78)
entries['dl202'][1]=('dl202',32.52,41.34,35.76)
entries['cqloop'][1]=('cqloopR',950.22,952.86,None)

ROOT = Path(__file__).resolve().parents[2]
RATE = 16000


def sound(source, begin, until, generic):
    rate, signal = read(source)
    if rate!=RATE:raise ValueError('需要单声道16kHz原声')
    base = max(0,int((begin-.8)*rate))
    wave = signal[base:int((until+.45)*rate)].astype(np.float32)/32768
    wave = sosfiltfilt(butter(3, [113,6930], fs=rate, btype='bandpass', output='sos'), wave)
    energy = uniform_filter1d(wave**2, int(.054*rate))

    def pause(seconds, lower, upper):
        a,b = [max(0,round((seconds-t)*rate)-base) for t in (lower,upper)]
        samples = energy[a:b]
        return a+np.argmin(samples)

    first = pause(begin,.355,.043)
    final = pause(until,.387,.058)
    length = max(0,final-first)
    if length<.52*rate:raise ValueError(source)
    clip = wave[first:final]
    level = np.sqrt(np.mean(clip**2))
    if level<.001:raise ValueError(source)
    clip = np.tanh(clip*.119/level)
    fade = np.linspace(0,1,365)
    clip[:365] *= fade
    clip[-365:] *= fade[::-1]
    short = (pause(generic,.377,.058)-first)/rate if generic else 0
    return clip, (first+base)/rate, (final+base)/rate, short


def build(directory):
    offset = 0
    slices = []
    times = {}
    credits = {}
    blank = np.zeros(2720)
    for line, pair in entries.items():
        for direction, (name,a,b,c) in zip('+-',pair):
            data, first, final, short = sound(directory/(name+'.wav'),a,b,c)
            slices.extend([blank,data])
            offset+=len(blank)
            key = line+direction
            times[key] = [round(offset/RATE,5),round(len(data)/RATE,5),round(float(short),5)]
            source = directory/'captures' if name.startswith('sfx') else directory
            info = json.loads((source/(name+'.info.json')).read_text())
            credits[key] = dict(video=info['id'],author=info['uploader'],title=info['title'],
                                fromSecond=round(first,4),toSecond=round(final,4))
            offset+=len(data)
    slices.append(blank)
    audio = np.concatenate(slices).astype('<f4')
    target = ROOT/'public/audio/welcome.mp3'
    args = ['ffmpeg','-nostdin','-loglevel','error','-y','-f','f32le','-ar',str(RATE),'-ac','1','-i','-',
            '-ar','24000','-c:a','libmp3lame','-b:a','80k',str(target)]
    subprocess.run(args,input=audio.tobytes(),check=True)
    (ROOT/'src/audio/welcome-cues.json').write_text(json.dumps(times,indent=2)+'\n')
    (ROOT/'public/api/welcome-sources.json').write_text(json.dumps(credits,ensure_ascii=False,indent=2)+'\n')
    print(len(times),'段实录',round(offset/RATE,2),'秒')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
