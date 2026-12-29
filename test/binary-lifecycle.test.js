import test from 'node:test';
import assert from 'node:assert/strict';
import {EmulatedVST} from '../src/backends/binary.js';

class FakeNode{
  constructor(){
    this.disconnected=false;
    this.port={messages:[],closed:false,postMessage(m){this.messages.push(m);},close(){this.closed=true;},onmessage:null};
  }
  disconnect(){this.disconnected=true;}
}
globalThis.AudioWorkletNode=FakeNode;
const context={sampleRate:48000,audioWorklet:{async addModule(){}}};
function fixture(){
  const a=new EmulatedVST();a.description={name:'Fixture',inPorts:[],outPorts:[{}],latency:0};
  a.sampleRate=48000;a.blockFrames=256;a.buffer=new SharedArrayBuffer(1024);
  return a;
}
test('late worklet messages cannot revive a disposed emulator or retain its buffer',async()=>{
  const a=fixture(),node=await a.createAudioNode(context),late=node.port.onmessage;
  a.dispose();assert.doesNotThrow(()=>late({data:{type:'stats',frames:128}}));
  assert.equal(a.state,'disabled');assert.equal(a.buffer,null);assert.equal(a.channel,null);
  assert.equal(node.disconnected,true);assert.equal(node.port.closed,true);
});
test('processor failure disconnects and mutes the stream and rejects pending restore',async()=>{
  const a=fixture(),node=await a.createAudioNode(context),restore=a.restoreParameters([.1,.2]);
  node.onprocessorerror();await assert.rejects(restore,/AudioWorklet stopped/);
  assert.equal(node.disconnected,true);assert.equal(node.port.closed,true);assert.equal(a.node,null);assert.equal(a.state,'failed');
});
test('disposal while addModule waits prevents creation of a new stream',async()=>{
  let finish;const blocked={sampleRate:48000,audioWorklet:{addModule:()=>new Promise(resolve=>{finish=resolve;})}};
  const a=fixture(),promise=a.createAudioNode(blocked);a.dispose();finish();
  await assert.rejects(promise,/cancelled/);assert.equal(a.node,null);assert.equal(a.state,'disabled');
});
test('parameter restore waits for the matching guest completion receipt',async()=>{
  const a=fixture(),node=await a.createAudioNode(context),promise=a.restoreParameters([.2,.7]);
  const request=node.port.messages.at(-1);assert.equal(request.type,'parameters');
  node.port.onmessage({data:{type:'parameters-restored',id:request.id+1,count:2}});
  assert.equal(a.parameterRestore.id,request.id);
  node.port.onmessage({data:{type:'parameters-restored',id:request.id,count:2}});
  assert.deepEqual(await promise,{parameters:2});assert.equal(a.parameterRestore,null);a.dispose();
});
