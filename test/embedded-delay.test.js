import test from "node:test";
import assert from "node:assert/strict";
import {FX05Delay,FX05_PRESETS,fx05Pcm16} from "../src/dsp/embedded-delay.js";

test("FX-05 PCM boundary saturates and rounds ties away from zero",()=>{
  const values=[NaN,Infinity,-Infinity,0,1,-1,2,-2,.5/32768,-.5/32768,1.5/32768,-1.5/32768];
  assert.deepEqual(values.map(fx05Pcm16),[0,0,0,0,32767,-32768,32767,-32768,1,-1,2,-2]);
});
test("FX-05 bypass preserves every PCM code independently in stereo",()=>{
  const engine=new FX05Delay(),input=new Int16Array(65536*2),output=new Int16Array(input.length);
  for(let i=0;i<65536;i++){input[i*2]=i-32768;input[i*2+1]=32767-i;}
  engine.setBypass(true);engine.process(input,output);assert.deepEqual(output,input);
});
test("FX-05 independent delay times place only the intended channel impulses",()=>{
  const engine=new FX05Delay();engine.setParams({left_ms:1,right_ms:2,feedback:0,cross_feedback:0,wet:1,damping:0,input_gain:1,output_gain:1});engine.reset();
  const input=new Int16Array(400),output=new Int16Array(400);input[0]=16384;input[1]=-8192;engine.process(input,output);
  assert.equal(output[48*2],16384);assert.equal(output[96*2+1],-8192);assert.equal(output.filter(x=>x!==0).length,2);
});
test("FX-05 cross feedback produces a bounded alternating geometric echo",()=>{
  const engine=new FX05Delay();engine.setParams({left_ms:1/48,right_ms:1/48,feedback:.5,cross_feedback:1,wet:1,damping:0,input_gain:1,output_gain:1});engine.reset();
  const input=new Int16Array(40),output=new Int16Array(40);input[0]=16384;engine.process(input,output);
  for(let frame=1;frame<=15;frame++){const channel=frame%2?0:1;assert.equal(output[frame*2+channel],16384/2**(frame-1));assert.equal(output[frame*2+1-channel],0);}
  assert.equal(output[32],0);assert.equal(output[33],0);
});
test("FX-05 bypass transitions and reset discard old tails",()=>{
  const engine=new FX05Delay(),input=new Int16Array(2048),output=new Int16Array(2048);input[0]=20000;engine.process(input,output);assert.ok(engine.maximumState()>0);
  engine.setBypass(true);assert.equal(engine.maximumState(),0);engine.setBypass(false);input.fill(0);engine.process(input,output);assert.ok(output.every(x=>x===0));
  engine.setPreset(2);engine.reset();assert.equal(engine.getParams().left_ms,FX05_PRESETS[2].left_ms);
});
test("FX-05 guards rate, PCM buffer ownership and malformed controls",()=>{
  assert.throws(()=>new FX05Delay({sampleRate:44100}),/48000/);const engine=new FX05Delay();engine.setParams({feedback:Infinity,left_ms:-4,wet:2});
  const params=engine.getParams();assert.equal(params.feedback,Math.fround(FX05_PRESETS[0].feedback));assert.equal(params.left_ms,Math.fround(1/48));assert.equal(params.wet,1);
  const shared=new Int16Array(20);assert.throws(()=>engine.process(shared.subarray(0,10),shared.subarray(2,12),5),/overlap/);assert.throws(()=>engine.process(shared,new Int16Array(2),2),/bounded/);
});
test("FX-05 planar bridge contains non-finite samples without retaining invalid state",()=>{
  const engine=new FX05Delay();engine.setBypass(true);const left=Float32Array.of(NaN,Infinity,-Infinity,.5/32768,-.5/32768),right=Float32Array.of(1,-1,.25,-.25,0),outL=new Float32Array(5),outR=new Float32Array(5);
  engine.processPlanar(left,right,outL,outR);assert.deepEqual([...outL],[0,0,0,1/32768,-1/32768]);assert.deepEqual([...outR],[32767/32768,-1,.25,-.25,0]);
});
test("FX-05 sample-wise bridge retains the same tail as block processing",()=>{
  const block=new FX05Delay(),sample=new FX05Delay(),left=new Float32Array(24000),right=new Float32Array(24000),outL=new Float32Array(24000),outR=new Float32Array(24000);left[0]=.5;right[17]=-.25;
  block.processPlanar(left,right,outL,outR);for(let i=0;i<left.length;i++){sample.processSampleFloat(left[i],right[i]);assert.equal(sample.floatOutputL,outL[i]);assert.equal(sample.floatOutputR,outR[i]);}
});
