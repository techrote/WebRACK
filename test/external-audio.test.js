import test from "node:test";
import assert from "node:assert/strict";
import {makeNode,cable,compileProject} from "../src/graph.js";
import {RackDSP} from "../src/dsp/core.js";
const source=(id,latencySamples=0)=>({id,type:"external",backend:"usb-audio",params:{},enabled:true,ports:{inputs:[],outputs:[{id:"out",kind:"audio",channels:2}]},latencySamples});
const project=(nodes,edges)=>({version:2,name:"External qualification",tempo:120,steps:Array(16).fill(null),nodes,edges,automation:[]});
test("external PCM follows actual cables through the native filter",()=>{
  const filter=makeNode("filter","filter");filter.params.cutoff=700;
  const p=project([source("hardware"),filter,makeNode("out","master")],[cable("hardware","filter"),cable("filter","out")]);
  const dsp=new RackDSP(p,48000,{transport:false,externalInputs:["hardware"]}),l=new Float32Array(128),r=new Float32Array(128),input=new Float32Array(128);input[0]=1;
  dsp.render(l,r,128,0,[[input,input]]);assert.equal(dsp.nodes[0].left[0],1);assert.ok(dsp.nodes[1].left[0]>0&&dsp.nodes[1].left[0]<.01);assert.ok(l.some(x=>x!==0));
});
test("missing, unplugged and disabled external inputs yield silence",()=>{
  for(const disabled of [false,true]){
    const s=source("hardware");s.enabled=!disabled;const p=project([s,makeNode("out","master")],[cable("hardware","out")]);
    const dsp=new RackDSP(p,48000,{transport:false,externalInputs:["hardware"]}),l=new Float32Array(128),r=new Float32Array(128);
    dsp.render(l,r,128,0,disabled?[[new Float32Array(128).fill(1)]]:[]);assert.equal(l.some(x=>x!==0),false);assert.equal(r.some(x=>x!==0),false);
  }
});
test("external PCM finite guards preserve stereo and duplicate mono explicitly",()=>{
  const p=project([source("in"),makeNode("out","master")],[cable("in","out")]);
  const dsp=new RackDSP(p,48000,{transport:false,externalInputs:["in"]}),l=new Float32Array(128),r=new Float32Array(128),input=new Float32Array(128).fill(.1);input[8]=NaN;
  dsp.render(l,r,128,0,[[input]]);assert.equal(dsp.stats.nonFinite,1);assert.ok(l.every(Number.isFinite));assert.deepEqual(l,r);
});
test("declared parallel transport latency is compensated by actual fixed delay lines",()=>{
  const mix=makeNode("mix","mixer");mix.params.level=1;
  const p=project([source("fast"),source("slow",32),mix,makeNode("out","master")],[cable("fast","mix"),cable("slow","mix"),cable("mix","out")]),plan=compileProject(p);
  const dsp=new RackDSP(p,48000,{transport:false,externalInputs:["fast","slow"],compensation:plan.compensation});
  const a=new Float32Array(128),b=new Float32Array(128),l=new Float32Array(128),r=new Float32Array(128);a[0]=1;b[32]=1;
  dsp.render(l,r,128,0,[[a,a],[b,b]]);const output=dsp.nodes[dsp.byId.get("mix")].left;
  assert.equal(output.subarray(0,32).some(x=>x!==0),false);assert.ok(Math.abs(output[32]-Math.SQRT2)<1e-7);assert.equal(output.subarray(33).some(x=>x!==0),false);
});
test("external adapter and compensation storage are bounded before processing",()=>{
  const p=project([source("in"),makeNode("out","master")],[cable("in","out")]);
  assert.throws(()=>new RackDSP(p,48000,{externalInputs:Array.from({length:17},(_,i)=>String(i))}),/limit/);
  assert.throws(()=>new RackDSP(p,48000,{compensation:[{from:"in",to:"out",input:"in",output:"out",delaySamples:192001}]}),/storage/);
});
test("five-hertz DC rejection preserves the low bass band",()=>{
  function gain(frequency){
    const p=project([source("in"),makeNode("out","master")],[cable("in","out")]),dsp=new RackDSP(p,48000,{transport:false,externalInputs:["in"]});
    const input=new Float32Array(128),l=new Float32Array(128),r=new Float32Array(128);let outEnergy=0,inEnergy=0;
    for(let block=0;block<750;block++){
      for(let i=0;i<128;i++)input[i]=Math.sin(2*Math.PI*frequency*(block*128+i)/48000)*.1;
      dsp.render(l,r,128,block*128,[[input,input]]);
      if(block>=375)for(let i=0;i<128;i++){outEnergy+=l[i]*l[i];inEnergy+=input[i]*input[i];}
    }return Math.sqrt(outEnergy/inEnergy)/.3;
  }
  assert.ok(gain(1)<.22);assert.ok(gain(20)>.95);
});
