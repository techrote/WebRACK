import test from 'node:test';
import assert from 'node:assert/strict';
import {BRIDGE,BinaryChannel} from '../src/backends/binary-protocol.js';
let Stream;
globalThis.sampleRate=48000;
globalThis.currentFrame=0;
globalThis.AudioWorkletProcessor=class{constructor(){this.port={messages:[],postMessage(m){this.messages.push(m)},onmessage:null};}};
globalThis.registerProcessor=(name,Processor)=>{assert.equal(name,'webrack-emulated-vst');Stream=Processor;};
await import('../src/backends/binary-worklet.js');
function setup({blockFrames=128,latencyFrames=256,contextFrame=0}={}){
 globalThis.currentFrame=contextFrame;
 const b=new SharedArrayBuffer(BRIDGE.regionBytes),h=new Int32Array(b,0,64);h[0]=BRIDGE.magic;h[1]=1;h[2]=BRIDGE.regionBytes;
 const ch=new BinaryChannel(b,0,1);ch.control[BRIDGE.fields.state/4]=2;ch.control[BRIDGE.fields.generation/4]=1;
 const s=new Stream({processorOptions:{buffer:b,base:0,channel:1,blockFrames,latencyFrames,inputPorts:1}});
 const process=s.process.bind(s);s.process=(inputs,outputs)=>{const active=process(inputs,outputs);globalThis.currentFrame+=outputs[0][0].length;return active;};
 return {s,ch};
}
test('worklet mutes missing guest output and counts actual underruns without waiting',()=>{
 const {s}=setup(),out=[[new Float32Array(128),new Float32Array(128)]];
 for(let i=0;i<3;i++)assert.equal(s.process([[]],out),true);
 assert.equal(s.underrunFrames,128);assert.equal(s.underrunBlocks,1);assert.ok(out[0][0].every(x=>x===0));
});
test('worklet rejects non-finite input and output and guards replaced generations',()=>{
 const {s,ch}=setup(),a=new Float32Array(128);a.fill(NaN);const out=[[new Float32Array(128),new Float32Array(128)]];
 s.process([[a,a]],out);assert.ok(ch.inputs[0].subarray(0,128).every(x=>x===0));
 ch.outputs[0].fill(NaN,0,128);ch.outputs[1].fill(Infinity,0,128);Atomics.store(ch.control,BRIDGE.fields.doneBlock/4,1);
 s.process([[]],out);s.process([[]],out);assert.equal(s.nonfinite,256);assert.ok(out[0].every(c=>c.every(x=>x===0)));
 Atomics.store(ch.control,BRIDGE.fields.generation/4,2);assert.equal(s.process([[]],out),false);assert.equal(s.port.messages.at(-1).type,'fault');
});
test('stalled emulator cannot cause unbounded queueing or ring overwrite',()=>{
 const {s}=setup(),out=[[new Float32Array(128),new Float32Array(128)]];
 let result=true;for(let i=0;i<100&&result;i++)result=s.process([[]],out);
 assert.equal(result,false);assert.equal(s.running,false);assert.match(s.port.messages.at(-1).reason,/backlog/);
});
test('control flood stays bounded, timestamps are sorted, and distant events are rejected',()=>{
 const {s}=setup();for(let i=0;i<1000;i++)s.port.onmessage({data:{type:'note',note:60,on:true}});
 assert.equal(s.pending,256);assert.equal(s.droppedEvents,744);
 const {s:t}=setup();t.port.onmessage({data:{type:'note',note:60,on:true,frame:100}});t.port.onmessage({data:{type:'note',note:60,on:false,frame:1}});t.port.onmessage({data:{type:'note',note:60,on:true,frame:200000}});
 assert.equal(t.pending,2);assert.equal(t.droppedEvents,1);assert.equal(t.queueFrames[t.queueHead],1);
});
test('155-parameter restoration is batched and acknowledged after guest completion',()=>{
 const {s,ch}=setup(),out=[[new Float32Array(128),new Float32Array(128)]];
 const values=Array.from({length:155},(_,i)=>i/154);s.port.onmessage({data:{type:'parameters',id:7,values}});
 let parameters=0;
 for(let block=0;block<5;block++){
   s.process([[]],out);
   const at=ch.base+BRIDGE.requestOffset+(block%BRIDGE.slots)*BRIDGE.requestBytes;
   const header=new DataView(ch.buffer,at,BRIDGE.requestBytes),count=header.getUint32(48,true);
   assert.ok(count<=32);
   for(let i=0;i<count;i++){
     const event=64+i*16,index=parameters+i;
     assert.equal(header.getUint16(event+4,true),2);assert.equal(header.getUint16(event+6,true),index);
     assert.equal(header.getFloat32(event+8,true),Math.fround(values[index]));
   }
   parameters+=count;
   Atomics.store(ch.control,BRIDGE.fields.doneBlock/4+(block%BRIDGE.slots),block+1);
   Atomics.store(ch.control,BRIDGE.fields.responseSeq/4,block+1);
 }
 assert.equal(parameters,155);assert.equal(s.port.messages.some(m=>m.type==='parameters-restored'),false);
 s.process([[]],out);assert.deepEqual(s.port.messages.find(m=>m.type==='parameters-restored'),{type:'parameters-restored',id:7,count:155});
 assert.equal(s.droppedEvents,0);
});
test('timestamped notes produce an impulse at the exact AudioContext frame for each guest block size',()=>{
 for(const B of [128,256,512]){
   const origin=100000,L=2048,target=origin+L+537;
   const {s,ch}=setup({blockFrames:B,latencyFrames:L,contextFrame:origin});
   s.port.onmessage({data:{type:'note',note:60,on:false,contextFrame:target+500}});
   s.port.onmessage({data:{type:'note',note:60,on:true,contextFrame:target}});
   const out=[[new Float32Array(128),new Float32Array(128)]];let handled=0,first=null;
   for(let quantum=0;quantum<32;quantum++){
     const frame=currentFrame;s.process([[]],out);
     for(let i=0;i<128;i++)if(out[0][0][i]!==0&&first===null)first=frame+i;
     while(handled<ch.read('requestSeq')){
       const at=ch.base+BRIDGE.requestOffset+(handled%BRIDGE.slots)*BRIDGE.requestBytes;
       const view=new DataView(ch.buffer,at,BRIDGE.requestBytes),count=view.getUint32(48,true);
       for(const output of ch.outputs)for(let i=0;i<B;i++)output[(handled*B+i)%BRIDGE.ringFrames]=0;
       for(let i=0;i<count;i++){
         const e=64+i*16,offset=view.getUint32(e,true),kind=view.getUint16(e+4,true);
         if(kind===1&&view.getUint8(e+12)===0x90)ch.outputs[0][(handled*B+offset)%BRIDGE.ringFrames]=1;
       }
       Atomics.store(ch.control,BRIDGE.fields.doneBlock/4+(handled%BRIDGE.slots),handled+1);
       Atomics.store(ch.control,BRIDGE.fields.responseSeq/4,handled+1);handled++;
     }
   }
   assert.equal(first,target);assert.equal(s.lateEventCount,0);assert.equal(s.droppedEvents,0);
 }
});
test('late event accounting and panic are bounded and silence buffered output',()=>{
 const origin=40000,{s,ch}=setup({contextFrame:origin});
 s.port.onmessage({data:{type:'note',note:60,on:true,contextFrame:origin+256-37}});
 const out=[[new Float32Array(128),new Float32Array(128)]];s.process([[]],out);
 assert.equal(s.lateEventCount,1);assert.equal(s.maxLateFrames,37);
 s.port.onmessage({data:{type:'note',note:67,on:true,contextFrame:origin+2000}});
 s.port.onmessage({data:{type:'all-notes-off'}});assert.equal(s.pending,0);assert.equal(s.sequence,false);
 s.process([[]],out);assert.ok(out[0].every(c=>c.every(v=>v===0)));
 const view=new DataView(ch.buffer,ch.base+BRIDGE.requestOffset+BRIDGE.requestBytes,BRIDGE.requestBytes);
 assert.equal(view.getUint32(48,true),32);
});
