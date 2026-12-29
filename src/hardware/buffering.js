/** Bounded, nonblocking PCM experiment. Not a claimed physical transport. */
export class PcmRing {
  constructor({capacityFrames=4096,channels=2}={}){
    if(!Number.isInteger(capacityFrames)||capacityFrames<2||capacityFrames>192000||!Number.isInteger(channels)||channels<1||channels>8)throw Error("Invalid PCM ring capacity");
    this.capacity=capacityFrames;this.channels=channels;this.data=new Float32Array(capacityFrames*channels);this.readIndex=0;this.writeIndex=0;this.frames=0;
    this.stats={acceptedFrames:0,droppedFrames:0,underrunFrames:0,nonFiniteSamples:0,highWaterFrames:0};
  }
  push(input,frames=input.length/this.channels){
    if(!(input instanceof Float32Array)||!Number.isInteger(frames)||frames<0||frames*this.channels>input.length)throw Error("Invalid PCM input");
    const accepted=Math.min(frames,this.capacity-this.frames);
    for(let f=0;f<accepted;f++){
      const to=((this.writeIndex+f)%this.capacity)*this.channels,from=f*this.channels;
      for(let c=0;c<this.channels;c++){const value=input[from+c];if(!Number.isFinite(value))this.stats.nonFiniteSamples++;this.data[to+c]=Number.isFinite(value)?Math.max(-1,Math.min(1,value)):0;}
    }
    this.writeIndex=(this.writeIndex+accepted)%this.capacity;this.frames+=accepted;
    this.stats.acceptedFrames+=accepted;this.stats.droppedFrames+=frames-accepted;this.stats.highWaterFrames=Math.max(this.stats.highWaterFrames,this.frames);return accepted;
  }
  pull(output,frames=output.length/this.channels){
    if(!(output instanceof Float32Array)||!Number.isInteger(frames)||frames<0||frames*this.channels>output.length)throw Error("Invalid PCM output");
    const available=Math.min(frames,this.frames);
    for(let f=0;f<frames;f++)for(let c=0;c<this.channels;c++)output[f*this.channels+c]=f<available?this.data[((this.readIndex+f)%this.capacity)*this.channels+c]:0;
    this.readIndex=(this.readIndex+available)%this.capacity;this.frames-=available;this.stats.underrunFrames+=frames-available;return available;
  }
  clear(){this.readIndex=0;this.writeIndex=0;this.frames=0;this.data.fill(0);}
}

/** A least-squares clock observation, not automatic physical clock synchronization. */
export class ClockDriftEstimator {
  constructor({sampleRate=48000,capacity=64}={}){
    if(!Number.isFinite(sampleRate)||sampleRate<8000||sampleRate>192000||!Number.isInteger(capacity)||capacity<4||capacity>1024)throw Error("Invalid clock observer configuration");
    this.sampleRate=sampleRate;this.capacity=capacity;this.hostMs=new Float64Array(capacity);this.sampleFrames=new Float64Array(capacity);this.reset();
  }
  reset(){this.count=0;this.head=0;this.previousCounter=null;this.previousHost=null;this.unwrapped=0;this.epoch=(this.epoch||0)+1;}
  observe(hostMs,counter){
    if(!Number.isFinite(hostMs)||!Number.isInteger(counter)||counter<0||counter>0xffffffff)throw Error("Invalid clock sample");
    if(this.previousHost!==null&&hostMs<=this.previousHost)throw Error("Host clock must advance monotonically");
    if(this.previousCounter!==null){
      const delta=(counter-this.previousCounter)>>>0;
      if(delta>0x7fffffff)throw Error("Device clock reset; begin a new epoch");
      this.unwrapped+=delta;
    }
    this.previousHost=hostMs;this.previousCounter=counter;this.hostMs[this.head]=hostMs;this.sampleFrames[this.head]=this.unwrapped;
    this.head=(this.head+1)%this.capacity;this.count=Math.min(this.count+1,this.capacity);return this.estimate();
  }
  estimate(){
    if(this.count<4)return {ready:false,observations:this.count,epoch:this.epoch};
    let meanX=0,meanY=0;
    for(let i=0;i<this.count;i++){meanX+=this.hostMs[i];meanY+=this.sampleFrames[i];}meanX/=this.count;meanY/=this.count;
    let xx=0,xy=0;
    for(let i=0;i<this.count;i++){const x=this.hostMs[i]-meanX;xx+=x*x;xy+=x*(this.sampleFrames[i]-meanY);}
    if(xx===0)return {ready:false,observations:this.count,epoch:this.epoch};
    const framesPerMs=xy/xx;let residual=0;
    for(let i=0;i<this.count;i++){const d=this.sampleFrames[i]-(meanY+(this.hostMs[i]-meanX)*framesPerMs);residual+=d*d;}
    return {ready:true,observations:this.count,epoch:this.epoch,sampleRate:framesPerMs*1000,ppm:(framesPerMs*1000/this.sampleRate-1)*1e6,residualFramesRms:Math.sqrt(residual/this.count)};
  }
}

export function pcmPayloadBudget({sampleRate=48000,channels=2,bitsPerSample=16,duplex=false}={}){
  if(!Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>192000||!Number.isInteger(channels)||channels<1||channels>32||![16,24,32].includes(bitsPerSample))throw Error("Invalid PCM format");
  const oneWayBytesPerSecond=sampleRate*channels*bitsPerSample/8;
  return {oneWayBytesPerSecond,totalBytesPerSecond:oneWayBytesPerSecond*(duplex?2:1),framingAndBusOverheadIncluded:false};
}
