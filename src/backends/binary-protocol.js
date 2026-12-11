// Independent host implementation of the factual /dev/vstbridge v1 ABI.
// Protocol provenance: PrometheOS e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82,
// include/vstbridge_abi.h. No emulator or Windows plugin code is embedded here.
export const BRIDGE = Object.freeze({
  magic:0x42545356,version:1,regionBytes:9478144,channelsOffset:4202496,
  channelBytes:659456,channelControlBytes:1024,requestOffset:4096,
  inputOffset:135168,outputOffset:397312,ringFrames:8192,slots:64,
  requestBytes:2048,maxEvents:120,maxChannels:8,maxPorts:4,
  controlOffset:4096,controlRequest:4352,controlResponse:2101504,controlBytes:2097152,
  ops:Object.freeze({ping:1,load:2,describe:3,getState:4,setState:5,unload:6}),
  fields:Object.freeze({state:0,doorbell:4,requestSeq:8,responseSeq:12,generation:20,sampleRate:24,
    blockFrames:28,inPorts:32,outPorts:36,pluginLatency:40,underruns:44,skipped:48,
    lastProcessUs:52,maxProcessUs:56,fault:60,doneBlock:512,turnUs:128}),
});

const integer=(n,min,max,name)=>{if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(`Invalid ${name}`);return n;};
export function checkBridge(buffer,base=0){
  if(Object.prototype.toString.call(buffer)!=='[object SharedArrayBuffer]')throw Error('Shared emulator memory required');
  integer(base,0,buffer.byteLength,'region base');
  if(base%4||base+BRIDGE.regionBytes>buffer.byteLength)throw Error('Truncated or unaligned bridge region');
  const words=new Int32Array(buffer,base,64);
  if((Atomics.load(words,0)>>>0)!==BRIDGE.magic||Atomics.load(words,1)!==BRIDGE.version)throw Error('Unsupported emulator bridge protocol');
  if(Atomics.load(words,2)!==BRIDGE.regionBytes)throw Error('Bridge layout mismatch');
  return words;
}
export function checkConfiguration({blockFrames=256,latencyFrames=2048,sampleRate=48000}={}){
  if(![128,256,512].includes(blockFrames))throw Error('This adapter qualifies 128, 256 or 512 frame guest blocks');
  integer(sampleRate,8000,192000,'sample rate');
  integer(latencyFrames,blockFrames*2,BRIDGE.ringFrames-blockFrames*2,'latency');
  if(latencyFrames%blockFrames)throw Error('Latency must be a whole number of guest blocks');
  return {blockFrames,latencyFrames,sampleRate};
}
export class BinaryChannel{
  constructor(buffer,base,number){
    checkBridge(buffer,base);integer(number,1,BRIDGE.maxChannels,'channel');
    this.buffer=buffer;this.number=number;
    this.base=base+BRIDGE.channelsOffset+(number-1)*BRIDGE.channelBytes;
    this.control=new Int32Array(buffer,this.base,BRIDGE.channelControlBytes/4);
    this.requests=new Uint8Array(buffer,this.base+BRIDGE.requestOffset,BRIDGE.slots*BRIDGE.requestBytes);
    this.inputs=Array.from({length:8},(_,i)=>new Float32Array(buffer,this.base+BRIDGE.inputOffset+i*BRIDGE.ringFrames*4,BRIDGE.ringFrames));
    this.outputs=Array.from({length:8},(_,i)=>new Float32Array(buffer,this.base+BRIDGE.outputOffset+i*BRIDGE.ringFrames*4,BRIDGE.ringFrames));
  }
  read(field){return Atomics.load(this.control,BRIDGE.fields[field]/4);}
  done(index){return Atomics.load(this.control,BRIDGE.fields.doneBlock/4+(index%BRIDGE.slots))===index+1;}
  serviceMicros(index){return Atomics.load(this.control,BRIDGE.fields.turnUs/4+(index%BRIDGE.slots));}
}
export class BinaryRequest{
  constructor(channel){
    this.channel=channel;this.bytes=new Uint8Array(BRIDGE.requestBytes);this.view=new DataView(this.bytes.buffer);this.count=0;this.dropped=0;
  }
  reset(){this.bytes.fill(0);this.count=0;this.dropped=0;}
  event(offset,kind,index,value,a=0,b=0,c=0){
    if(this.count===BRIDGE.maxEvents){this.dropped++;return false;}
    const at=64+16*this.count++;this.view.setUint32(at,offset,true);this.view.setUint16(at+4,kind,true);
    this.view.setUint16(at+6,index,true);this.view.setFloat32(at+8,value,true);
    this.bytes[at+12]=a;this.bytes[at+13]=b;this.bytes[at+14]=c;return true;
  }
  midi(offset,status,note,velocity){return this.event(offset,1,0,0,status,note,velocity);}
  parameter(offset,index,value){return this.event(offset,2,index,value);}
  publish(index,frames,sampleRate,tempo=120,inputPorts=0){
    // Audio thread never waits: outstanding requests are bounded by both slot and PCM rings.
    if(index-this.channel.read('responseSeq')>=Math.min(BRIDGE.slots-1,BRIDGE.ringFrames/frames-2))return false;
    const v=this.view;v.setUint32(0,index,true);v.setUint32(4,frames,true);v.setUint32(8,(1<<inputPorts)-1,true);v.setUint32(12,1,true);
    v.setFloat64(16,tempo,true);v.setFloat64(24,index*frames/sampleRate*tempo/60,true);v.setFloat64(32,index*frames,true);
    v.setUint32(48,this.count,true);v.setUint32(52,this.dropped,true);
    this.channel.requests.set(this.bytes,(index%BRIDGE.slots)*BRIDGE.requestBytes);
    Atomics.store(this.channel.control,BRIDGE.fields.requestSeq/4,index+1);
    Atomics.add(this.channel.control,BRIDGE.fields.doorbell/4,1);
    Atomics.notify(this.channel.control,BRIDGE.fields.doorbell/4);return true;
  }
}

// Cheap, read-only PE header inspection. Metadata is never proof of loadability.
export function inspectWindowsBinary(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length<64)throw Error('Truncated Windows executable');
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(v.getUint16(0,true)!==0x5a4d)throw Error('Windows PE/MZ binary required');
  const at=v.getUint32(0x3c,true);
  if(at<64||at+24>bytes.length||v.getUint32(at,true)!==0x4550)throw Error('Invalid PE header');
  const machine=v.getUint16(at+4,true),sections=v.getUint16(at+6,true),optional=v.getUint16(at+20,true);
  if(sections>96||at+24+optional+sections*40>bytes.length)throw Error('Invalid PE section table');
  const architectures={0x14c:'x86-32',0x8664:'x86-64',0xaa64:'arm64'};
  const architecture=architectures[machine]||'unknown';
  return {architecture,machine,sections,bytes:bytes.length,metadataOnly:true,
    supportedByCandidate:architecture==='x86-32',
    reason:architecture==='x86-32'?'Architecture is eligible; plugin instantiation remains unverified':'This candidate emulates 32-bit x86 only'};
}
