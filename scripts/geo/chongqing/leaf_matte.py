"""把重庆实拍参考生成的单张枝叶素材变成透明 WebP，向透明边缘延拓叶色。"""
from pathlib import Path
import argparse

import cv2
import numpy as np
from scipy.ndimage import distance_transform_edt


def extend_color(rgb, alpha):
    # 透明背景也写入同一簇的叶色，缩小时才不会从空白像素采出蓝边。
    outside = alpha < .5
    coords = distance_transform_edt(outside, return_distances=False, return_indices=True)
    rgb[outside] = rgb[coords[0][outside], coords[1][outside]]
    return rgb


def extract(source):
    if source.stat().st_size > 199000:
        raise ValueError('请提供不超过 199000 字节的副本')
    raw = cv2.imread(str(source), cv2.IMREAD_UNCHANGED)
    b, g, r = (raw[:, :, i].astype(np.float32)/255 for i in range(3))
    if raw.shape[-1] == 4 and np.mean(raw[:, :, 3] < 15) > .10:
        alpha = raw[:, :, 3].astype(np.float32)/255
        return raw[:, :, :3].astype(np.float32)/255, alpha
    matte = np.clip((b-.52*g-.30*r-.026)/.928, 0, 1)
    alpha = np.clip((1.-matte-.12)/.77, 0, 1)
    base = np.maximum(.11, 1.-matte)
    b = np.minimum(np.maximum(0., b-matte)/base, .87*g/base+.015)
    color = np.stack((b, g/base, r/base), axis=2).clip(0, 1)
    return color, alpha


def process(src, dst, bough):
    if dst.exists():
        raise FileExistsError(dst)
    color, alpha = extract(src)
    if bough:
        # 分叉枝的实际根点在图宽的 51%、图高的 90%，下移至约 98% 方便接干。
        shift = np.float32([[1, 0, -.01*len(alpha)], [0, 1, .08*len(alpha)]])
        dims = (alpha.shape[1], alpha.shape[0])
        color = cv2.warpAffine(color, shift, dims)
        alpha = cv2.warpAffine(alpha, shift, dims)
    premultiplied = color*alpha[:, :, None]
    for width in (832, 768, 704, 640, 576):
        a = cv2.resize(alpha, (width, width), interpolation=cv2.INTER_AREA)
        c = cv2.resize(premultiplied, (width, width), interpolation=cv2.INTER_AREA)
        c /= np.maximum(.001, a[:, :, None])
        rgb = extend_color(c, a)
        # 适度保留碎叶低分辨率下的覆盖率。
        rgba = np.dstack((rgb, np.sqrt(a)*.32+a*.68))
        pixels = np.rint(rgba.clip(0,1)*255).astype('uint8')
        for q in (88, 82, 76):
            ok, data = cv2.imencode('.webp', pixels, [cv2.IMWRITE_WEBP_QUALITY,q])
            if not ok or len(data)>199000:
                continue
            img = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)
            opaque = img[:,:,3] > 127
            assert .115 < opaque.mean() < .9
            y,x = np.where(opaque)
            sample = img[opaque, :3].astype(float)
            print('尺寸与字节',width,len(data),'覆盖率',round(opaque.mean(),3))
            print('边界',np.round([x.min()/width,x.max()/width,y.min()/width,y.max()/width],3))
            print('RGB 分位数',np.percentile(sample[:,::-1],[10,50,90],axis=0).round().astype(int).tolist())
            spill = ((sample[:,0]-np.maximum(sample[:,1],sample[:,2]))>26).mean()
            print('蓝边异常比例',round(float(spill),6))
            assert spill < .002
            with dst.open('xb') as f:
                f.write(data)
            return
    raise ValueError('无法兼顾叶片细节和文件限制')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source',type=Path)
    parser.add_argument('destination',type=Path)
    parser.add_argument('--branch',action='store_true')
    args=parser.parse_args()
    process(args.source,args.destination,args.branch)
