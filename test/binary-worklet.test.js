import test from 'node:test';
import assert from 'node:assert/strict';
import {BRIDGE,BinaryChannel} from '../src/backends/binary-protocol.js';
let Stream;
globalThis.sampleRate=48000;
globalThis.AudioWorkletProcessor=class{constructor(){this.port={messages:[],postMessage(m){this.messages.push(m)},onmessage:null};}};
globalThis.registerProcessor=(name,Processor)=>{assert.equal(name,'webrack-emulated-vst');Stream=Processor;};
await import('../src/backends/binary-worklet.js');
function setup(){
 const b=new SharedArrayBuffer(BRIDGE.regionBytes),h=new Int32Array(b,0,64);h[0]=BRIDGE.magic;h[1]=1;h[2]=BRIDGE.regionBytes;
 const ch=new BinaryChannel(b,0,1);ch.control[BRIDGE.fields.state/4]=2;ch.control[BRIDGE.fields.generation/4]=1;
 const s=new Stream({processorOptions:{buffer:b,base:0,channel:1,blockFrames:128,latencyFrames:256,inputPorts:1}});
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
test('control flood stays bounded and out-of-order or distant timestamps are dropped',()=>{
 const {s}=setup();for(let i=0;i<1000;i++)s.port.onmessage({data:{type:'note',note:60,on:true}});
 assert.equal(s.pending,256);assert.equal(s.droppedEvents,744);
 const {s:t}=setup();t.port.onmessage({data:{type:'note',note:60,on:true,frame:100}});t.port.onmessage({data:{type:'note',note:60,on:false,frame:1}});t.port.onmessage({data:{type:'note',note:60,on:true,frame:200000}});
 assert.equal(t.pending,1);assert.equal(t.droppedEvents,2);
});
