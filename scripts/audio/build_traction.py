"""整理实车牵引、制动及行车录音。切片只做频段、响度、淡入淡出及无缝循环处理。"""
from pathlib import Path
import json
import sys
import subprocess
import numpy as np
from scipy.io.wavfile import read
from scipy.signal import butter,sosfiltfilt
from scipy.ndimage import uniform_filter1d

ROOT = Path(__file__).resolve().parents[2]
RATE = 16000
# 拾音线圈的窄带分量比车厢内录音响亮，混入的目标电平要更低。
RECORDINGS = {
    'dl1': [('Power','MotorDl1',125.91,147.85,.042),('Brake','MotorDl1',198.28,215.57,.041)],
    'dl2': [('Power','MotorDl2',86.56,106.98,.034),('Brake','MotorDl2',146.66,160.19,.035)],
    'dl3': [('Power','dl3',121.55,142.54,.043),('Brake','dl3',258.63,272.13,.043),
            ('Cruise','dlrun',62.8,84.6,.119),('Slow','dlrun',216.4,222.36,.097)],
    # 九里支线同属大连 3 号线，采用同系列 FG0037 的另一组车厢内录音。
    'dl3b':[('Power','MotorDl3b',2.3,25.91,.094),('Brake','MotorDl3b',203.89,222.72,.092),
            ('Cruise','MotorDl3b',47.32,68.96,.120)],
    'dl5': [('Power','MotorDl5',145.62,165.86,.040),('Brake','MotorDl5',179.11,196.0,.046),
            ('Cruise','Cab5',120.5,141.51,.113)],
    'dl12':[('Power','Segment12',9.83,33.6,.105),('Brake','Segment12',165.91,184.84,.113),
            ('Cruise','Segment12',105.73,127.59,.135),('Slow','Segment12',20.91,28.76,.116)],
    'dl13':[('Power','MotorDl13',42.17,64.16,.104),('Brake','MotorDl13',339.24,357.26,.084),
            ('Cruise','MotorDl13',468.33,493.48,.13)],
    'sy1':[('Power','MotorSy1',17.72,37.25,.049),('Brake','MotorSy1',96.25,111.92,.043)],
    'sy2':[('Power','sy2',.065,23.71,.045),('Brake','sy2',108.65,123.67,.045)],
    'sy3':[('Power','MotorSy3out',19.67,39.88,.085),('Brake','MotorSy3b',14.18,33.84,.086),
           ('Cruise','MotorSy3',89.62,111.42,.112)],
    'sy4':[('Power','MotorSy4b',48.75,71.22,.096),('Brake','MotorSy4b',16.12,36.73,.096),
           ('Cruise','MotorSy4',46.45,69.34,.112)],
    'sy9':[('Power','MotorSy9',19.69,37.19,.093),('Brake','MotorSy9b',186.71,206.72,.088),
           ('Cruise','MotorSy9b',131.52,150.83,.117)],
    'sy10':[('Power','MotorSy10',1.45,22.72,.049),('Brake','MotorSy10',90.32,107.67,.041)],
    'qd1':[('Power','MotorQd1',33.16,56.15,.038),('Brake','MotorQd1',106.23,121.41,.033)],
    'qd2':[('Power','MotorQd2out',5.21,24.88,.09),('Brake','MotorQd2alt',9.39,29.52,.089),
           ('Cruise','MotorQd2',47.69,66.51,.114)],
    'qd3':[('Power','MotorQd3',34.17,56.78,.036),('Brake','MotorQd3',110.9,133.12,.036)],
    'qd4':[('Power','qd',25.31,46.388,.036),('Brake','qd',81.8,96.84,.036)],
    'qd6':[('Power','MotorQd6coil',5.45,27.56,.038),('Brake','MotorQd6coil',76.49,95.25,.04),
           ('Cruise','MotorQd6',49.32,70.54,.104)],
    'qd8':[('Power','MotorQd8coil',6.85,29.54,.041),('Brake','MotorQd8coil',88.19,110.53,.042),
           ('Cruise','MotorQd8',185.72,210.39,.115)],
    'qd11':[('Power','MotorQd11',7.27,29.24,.033),('Brake','MotorQd11',120.89,144.48,.033)],
    'qd13':[('Power','MotorQd13b',5.26,27.38,.037),('Brake','MotorQd13b',91.88,112.76,.04),
            ('Cruise','MotorQd13',53.38,70.67,.106)],
}


# 新增媒体使用 mcr*、tram* 原片名，既有的 sfx* 母带仍按原来的文件名读取。
# 相同车辆在同一系列的独立支线运行，保留主线录制的原声。
regional = {
    # 201 采用 DL3000 实车运转录音，避免把乘客说话和刷卡提示放入循环。
    'dl201':[('Power','dl201wood',11.92,31.72,.101),('Brake','dl201wood',163.35,177.94,.104),
             ('Slow','dl201wood',12.23,20.36,.083),('Cruise','dl201wood',202.71,215.18,.109)],
    'dl202':[('Power','mcrFG',112.23,129.56,.045),('Brake','mcrFG',231.64,251.62,.041),
             ('Slow','tram202r',183.46,192.65,.098),('Cruise','tram202r',273.3,287.54,.114)],
    'cq1':[('Power','mcr1p',8.62,23.96,.084),('Brake','mcr1',15.84,29.03,.095)],
    'cq2':[('Power','mcr2',.08,19.96,.041),('Brake','mcr2',83.29,102.5,.044),
           ('Cruise','mcr2wide',24.28,41.53,.031)],
    'cq3':[('Power','mcr3',12.15,32.14,.051),('Brake','mcr3',79.67,99.82,.047),
           ('Cruise','mcr3',39.86,50.43,.042)],
    'cq4':[('Power','mcr4a',29.66,47.51,.045),('Brake','mcr4a',146.19,168.98,.039)],
    'cq5':[('Power','mcr5',16.65,38.93,.041),('Brake','mcr5',107.77,129.63,.045)],
    'cq6':[('Power','mcr6a',22.96,41.86,.043),('Brake','mcr6a',67.32,86.24,.043)],
    'cq6b':[('Power','mcr6b',19.12,38.62,.045),('Brake','mcr6b',95.92,119.54,.044)],
    'cq9':[('Power','mcr9',18.21,34.4,.079),('Brake','mcr9',73.02,84.63,.083)],
    'cq10':[('Power','mcr10b',26.46,46.84,.077),('Brake','mcr4',46.29,60.89,.044)],
    'cq15':[('Power','mcr15',34.8,61.87,.041),('Brake','mcr15',145.29,180.13,.043)],
    'cq18':[('Power','mcr18',36.74,58.74,.043),('Brake','mcr18',95.48,119.56,.042)],
    'cqloop':[('Power','mcrloop',1.85,20.44,.082),('Brake','mcrloop',78.48,94.82,.084)],
    'cqjt':[('Power','mcrjt2',35.32,58.56,.042),('Brake','mcrjt2',144.23,167.82,.044),
            ('Cruise','mcrjt',96.18,115.91,.094)],
    'cqbt':[('Power','mcrbt',15.43,37.86,.041),('Brake','mcrbt',127.65,153.4,.042)],
}
regional['cq3b']=regional['cq3']
regional['cqgb']=regional['cq6']
RECORDINGS.update(regional)


def prepare(clip,level,loop):
    cutoff = 4200 if level>.06 else 2750
    data = sosfiltfilt(butter(3,[54,cutoff],btype='bandpass',fs=RATE,output='sos'),clip)
    envelope = np.sqrt(np.maximum(0,uniform_filter1d(data**2,round(RATE*.69))))
    rms = np.sqrt(np.mean(data**2))
    if rms<.00015:
        raise ValueError('录音有效电平不足')
    data = data * np.clip(level/(envelope*.66+rms*.34), .25*level/rms, 2.3*level/rms)
    data = np.tanh(data)
    if loop:
        size = round(.72*RATE)
        ramp = np.linspace(0,1,size)
        data[:size] = data[:size]*ramp+data[-size:]*(1-ramp)
        return data[:-size]
    fade_in = np.linspace(0,1,int(.135*RATE))
    fade_out = np.linspace(1,0,int(.62*RATE))
    data[:len(fade_in)] *= fade_in
    data[-len(fade_out):] *= fade_out
    return data


def build(directory, selected=()):
    index=ROOT/'src/audio/traction-cues.json'
    sources=ROOT/'public/api/traction-sources.json'
    if set(selected)-set(RECORDINGS):
        raise ValueError('没有匹配的牵引录音')
    credits=json.loads(sources.read_text()) if selected else {}
    cues=json.loads(index.read_text()) if selected else {}
    blank=np.zeros(3200)
    folder=ROOT/'public/audio/traction'
    folder.mkdir(exist_ok=True)
    duration=0
    for line, events in RECORDINGS.items():
        if selected and line not in selected:continue
        total=0
        pieces=[]
        cues[line]={}
        credits[line]={}
        for action,title,start,end,level in events:
            key=title if line in regional else 'sfx'+title
            sr,raw=read(directory/(key+'.wav'),mmap=True)
            assert sr==RATE
            if start < 0 or end <= start or end*RATE > len(raw):
                raise ValueError(f'{line} {action} 的原始录音时码超出范围')
            clip=raw[round(start*RATE):round(end*RATE)].astype(np.float32)/32768
            data=prepare(clip,level,action in ('Slow','Cruise'))
            pieces.extend([blank,data])
            total+=len(blank)
            cues[line][action]=[round(total/RATE,5),round(len(data)/RATE,5)]
            total+=len(data)
            info=directory if line in regional else directory/'captures'
            meta=json.loads((info/(key+'.info.json')).read_text())
            credits[line][action]=dict(id=meta['id'],title=meta['title'],author=meta['uploader'],start=start,end=end)
        pieces.append(blank)
        duration+=total
        target=folder/(line+'.partial.mp3')
        args=['ffmpeg','-loglevel','error','-nostdin','-y','-f','f32le','-ar',str(RATE),'-ac','1','-i','-',
              '-ar','24000','-c:a','libmp3lame','-b:a','80k',str(target)]
        subprocess.run(args,input=np.concatenate(pieces).astype('<f4').tobytes(),check=True)
        target.replace(folder/(line+'.mp3'))
    index.write_text(json.dumps(cues,indent=2)+'\n')
    sources.write_text(json.dumps(credits,ensure_ascii=False,indent=2)+'\n')
    ready=selected or cues.keys()
    print(len(ready),'条线路',sum(len(cues[k]) for k in ready),'段，',round(duration/RATE,2),'秒')


if __name__ == '__main__':
    build(Path(sys.argv[1]),sys.argv[2:])
