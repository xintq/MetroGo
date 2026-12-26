/** Butterworth 滤波器按二阶节串联。每节的直流增益均为零。 */
interface Section {
  gain:number
  b1:number
  b2:number
  a1:number
  a2:number
}

function filter(samples:Float64Array,sections:Section[],steady:boolean) {
  let initial=steady?samples[0]:0
  for(const {gain,b1,b2,a1,a2} of sections){
    let x1=initial,x2=initial,y1=0,y2=0
    for(let i=0;i<samples.length;i++){
      const x=samples[i]
      const y=gain*(x+b1*x1+b2*x2)-a1*y1-a2*y2
      samples[i]=y
      x2=x1
      x1=x
      y2=y1
      y1=y
    }
    initial=0
  }
  return samples
}

/** 报站录音的三阶高通。保留单向滤波带来的相位和时序。 */
export function highpass(samples:Float64Array,rate:number,cutoff:number) {
  const w=Math.tan(Math.PI*cutoff/rate)
  const scale=1+w+w*w
  return filter(samples,[
    {gain:1/(1+w),b1:-1,b2:0,a1:(w-1)/(w+1),a2:0},
    {gain:1/scale,b1:-2,b2:1,a1:2*(w*w-1)/scale,a2:(1-w+w*w)/scale},
  ],false)
}

function bandSections(rate:number,low:number,high:number,order:number) {
  if(!(0<low && low<high && high<rate/2 && Number.isInteger(order) && order>0))throw new Error('带通参数无效')
  const lower=Math.tan(Math.PI*low/rate)
  const upper=Math.tan(Math.PI*high/rate)
  const width=upper-lower
  const product=lower*upper
  const center=2*Math.atan(Math.sqrt(product))
  const sections:Section[]=[]
  // 奇数阶原型有一个实极点，带通变换后正好得到一个二阶节。
  if(order%2){
    const scale=1+width+product
    sections.push({gain:width/scale,b1:0,b2:-1,a1:2*(product-1)/scale,a2:(1-width+product)/scale})
  }
  // 共轭极点只计算一侧。对每个低通极点 p 解 s²-width*p*s+product=0，
  // 再以 z=(1+s)/(1-s) 映射到数字域，按中心频率归一化。
  for(let i=0;i<Math.floor(order/2);i++){
    const angle=Math.PI*(2*i+1)/(2*order)
    const real=-Math.sin(angle)*width/2
    const imag=Math.cos(angle)*width/2
    const a=real*real-imag*imag-product
    const b=2*real*imag
    const modulus=Math.hypot(a,b)
    const rootReal=Math.sqrt(Math.max(0,(modulus+a)/2))
    const rootImag=-Math.sqrt(Math.max(0,(modulus-a)/2))
    for(const sign of [-1,1]){
      const x=real+sign*rootReal
      const y=imag+sign*rootImag
      const divisor=(1-x)**2+y*y
      const a1=-2*(1-x*x-y*y)/divisor
      const a2=((1+x)**2+y*y)/divisor
      const gain=Math.hypot((1+a2)*Math.cos(center)+a1,(1-a2)*Math.sin(center))/(2*Math.sin(center))
      sections.push({gain,b1:0,b2:-1,a1,a2})
    }
  }
  return sections
}

export function bandpass(samples:Float64Array,rate:number,low:number,high:number,order=3,zeroPhase=true) {
  const sections=bandSections(rate,low,high,order)
  if(!zeroPhase)return filter(samples.slice(),sections,false)
  // 双向滤波以端点为中心做奇对称延拓，避免片段起止处产生额外脉冲。
  const pad=3*(2*sections.length+1)
  if(samples.length<=pad)throw new Error('录音片段过短，无法双向滤波')
  const extended=new Float64Array(samples.length+2*pad)
  extended.set(samples,pad)
  const last=samples.length-1
  for(let i=1;i<=pad;i++){
    extended[pad-i]=2*samples[0]-samples[i]
    extended[pad+last+i]=2*samples[last]-samples[last-i]
  }
  filter(extended,sections,true)
  filter(extended.reverse(),sections,true)
  return extended.reverse().subarray(pad,pad+samples.length)
}
