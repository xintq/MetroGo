/** 离线报站比对。保留原始时码表使用的 16 kHz 采样率、5 ms 帧移和 25 Hz 频率间隔。 */
import { RATE } from './audio-tools'

const hop=80
const windowSize=560
const fftSize=640
const lowBin=10
const bands=148
const blockSize=1024
const firstFrame=3

// 反复处理同长度的数据，只计算一次倒序索引和旋转因子。
function makeTransform(size:number) {
  const reverse=new Uint16Array(size)
  const cos=new Float64Array(size/2)
  const sin=new Float64Array(size/2)
  for(let i=1;i<size;i++)reverse[i]=(reverse[i>>1]>>1)|((i&1)*size/2)
  for(let i=0;i<size/2;i++) {
    cos[i]=Math.cos(2*Math.PI*i/size)
    sin[i]=Math.sin(2*Math.PI*i/size)
  }
  return (real:Float64Array,imag:Float64Array,inverse=false)=>{
    for(let i=0;i<size;i++) {
      const j=reverse[i]
      if(i>=j)continue
      const a=real[i],b=imag[i]
      real[i]=real[j]
      imag[i]=imag[j]
      real[j]=a
      imag[j]=b
    }
    for(let half=1;half<size;half*=2) {
      const step=size/(2*half)
      for(let begin=0;begin<size;begin+=2*half) {
        for(let i=begin,k=0;i<begin+half;i++,k+=step) {
          const j=i+half
          const s=inverse?sin[k]:-sin[k]
          const a=real[j]*cos[k]-imag[j]*s
          const b=real[j]*s+imag[j]*cos[k]
          real[j]=real[i]-a
          imag[j]=imag[i]-b
          real[i]+=a
          imag[i]+=b
        }
      }
    }
    if(inverse)for(let i=0;i<size;i++) {
      real[i]/=size
      imag[i]/=size
    }
  }
}

const transform128=makeTransform(128)
const transformBlock=makeTransform(blockSize)
const hann=Float64Array.from({length:windowSize},(_,i)=>(1-Math.cos(2*Math.PI*i/windowSize))/windowSize)
const gaussian=Float64Array.from({length:97},(_,i)=>Math.exp(-.5*((i-48)/12)**2))
const sum=gaussian.reduce((a,b)=>a+b)
for(let i=0;i<gaussian.length;i++)gaussian[i]/=sum

// 每个频带减去标准差为 12 帧的局部均值，两端按半采样点对称延拓。
function removeBackground(row:Float64Array) {
  const radius=(gaussian.length-1)/2
  const padded=new Float64Array(row.length+2*radius)
  padded.set(row,radius)
  for(let i=0;i<radius;i++) {
    padded[radius-1-i]=row[i]
    padded[row.length+radius+i]=row[row.length-1-i]
  }
  for(let i=0;i<row.length;i++) {
    let mean=0
    for(let j=0;j<radius;j++)mean+=(padded[i+j]+padded[i+2*radius-j])*gaussian[j]
    row[i]-=mean+row[i]*gaussian[radius]
  }
}

// 640 点短时傅里叶变换拆成五组 128 点变换，只合并 250 到 3925 Hz 的频带。
const factors=Array.from({length:5},(_,group)=>({
  cos:Float64Array.from({length:bands},(_,i)=>Math.cos(2*Math.PI*group*(i+lowBin)/fftSize)),
  sin:Float64Array.from({length:bands},(_,i)=>Math.sin(2*Math.PI*group*(i+lowBin)/fftSize)),
}))

function features(samples:Int16Array) {
  const frames=Math.ceil(samples.length/hop)+1
  if(frames<48)throw new Error('录音太短，无法计算报站特征')
  const rows=Array.from({length:bands},()=>new Float64Array(frames))
  const real=new Float64Array(128),imag=new Float64Array(128)
  const re=new Float64Array(bands),im=new Float64Array(bands)
  for(let frame=0;frame<frames;frame++) {
    const start=frame*hop-windowSize/2
    re.fill(0)
    im.fill(0)
    for(let g=0;g<5;g++) {
      const {cos,sin}=factors[g]
      real.fill(0)
      imag.fill(0)
      for(let i=g;i<windowSize;i+=5)real[(i-g)/5]=(samples[start+i]??0)*hann[i]/32768
      transform128(real,imag)
      for(let i=0;i<bands;i++) {
        const k=(i+lowBin)%128
        re[i]+=real[k]*cos[i]+imag[k]*sin[i]
        im[i]+=imag[k]*cos[i]-real[k]*sin[i]
      }
    }
    for(let i=0;i<bands;i++)rows[i][frame]=Math.log1p(Math.sqrt(re[i]**2+im[i]**2)*4500)
  }
  for(const row of rows)removeBackground(row)
  for(let i=0;i<frames;i++) {
    let mean=0
    for(const row of rows)mean+=row[i]
    mean/=bands
    let power=0
    for(const row of rows) {
      row[i]-=mean
      power+=row[i]**2
    }
    const norm=Math.sqrt(power)+2
    for(const row of rows)row[i]/=norm
  }
  return rows
}

// 分块处理 42 秒的窗口。每个模板只做一次频域变换，所有车站复用待测窗口的频谱。
function spectrum(rows:Float64Array[],start:number) {
  const real=new Float64Array(blockSize),imag=new Float64Array(blockSize)
  const output=new Float32Array(bands*(blockSize+2))
  let index=0
  for(const row of rows) {
    real.fill(0)
    imag.fill(0)
    real.set(row.subarray(start,start+blockSize))
    transformBlock(real,imag)
    for(let i=0;i<=blockSize/2;i++) {
      output[index++]=real[i]
      output[index++]=imag[i]
    }
  }
  return output
}

export function template(name:string,samples:Int16Array) {
  // 只比较开头近一秒，后面的通用乘车提醒不能区分站名。
  const rows=features(samples).map(row=>row.subarray(firstFrame,200))
  return {name,frames:rows[0].length,spectrum:spectrum(rows,0)}
}

export function rank(samples:Int16Array,templates:ReturnType<typeof template>[],start:number) {
  const rows=features(samples)
  const stride=blockSize-Math.max(...templates.map(t=>t.frames))+1
  const scores=templates.map(({name})=>({name,score:-Infinity,second:0}))
  const real=new Float64Array(blockSize),imag=new Float64Array(blockSize)
  for(let offset=0;offset<rows[0].length;offset+=stride) {
    const segment=spectrum(rows,offset)
    for(const [index,cue] of templates.entries()) {
      const valid=Math.min(stride,rows[0].length-offset-cue.frames+1)
      if(valid<=0)continue
      real.fill(0)
      imag.fill(0)
      // 互相关对应乘以模板的共轭。先跨频带求和，每站只需一次逆变换。
      let j=0
      for(let band=0;band<bands;band++) {
        for(let i=0;i<=blockSize/2;i++) {
          real[i]+=segment[j]*cue.spectrum[j]+segment[j+1]*cue.spectrum[j+1]
          imag[i]+=segment[j+1]*cue.spectrum[j]-segment[j]*cue.spectrum[j+1]
          j+=2
        }
      }
      for(let i=1;i<blockSize/2;i++) {
        real[blockSize-i]=real[i]
        imag[blockSize-i]=-imag[i]
      }
      transformBlock(real,imag,true)
      const best=scores[index]
      for(let i=0;i<valid;i++) {
        const score=real[i]/cue.frames
        if(score>best.score) {
          best.score=score
          best.second=start+(offset+i-firstFrame)*hop/RATE
        }
      }
    }
  }
  return scores.sort((a,b)=>b.score-a.score || (a.name<b.name?1:-1))
}
