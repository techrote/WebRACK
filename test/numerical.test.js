import test from "node:test";
import assert from "node:assert/strict";
import {makeNode,cable,defaultProject} from "../src/graph.js";
import {RackDSP,renderOffline,encodeWav,MAX_EVENTS,MAX_VOICES,MAX_BLOCK} from "../src/dsp/core.js";

function fixture(type,params={}){
  const source=makeNode("source","synth"),effect=makeNode("effect",type),master=makeNode("out","master");
  Object.assign(effect.params,params);
  return {version:2,name:"Numerical fixture",tempo:120,steps:Array(16).fill(null),nodes:[source,effect,master],edges:[cable("source","effect"),cable("effect","out")],automation:[]};
}
// Supply an independent signal at the voice boundary. Everything from the
// processor input through its real DSP implementation is exercised unchanged.
function effectRender(type,params,signal,length=48000,blockSize=128){
  const dsp=new RackDSP(fixture(type,params),48000,{transport:false});let sample=0;
  dsp.synth=(d,i)=>{const x=signal(sample++);d.left[i]=typeof x==="number"?x:x[0];d.right[i]=typeof x==="number"?x:x[1];};
  const left=new Float32Array(blockSize),right=new Float32Array(blockSize),result=new Float32Array(length),stereo=new Float32Array(length),node=dsp.nodes[dsp.byId.get("effect")];
  for(let at=0;at<length;at+=blockSize){const n=Math.min(blockSize,length-at);dsp.render(left,right,n);result.set(node.left.subarray(0,n),at);stereo.set(node.right.subarray(0,n),at);}
  return {left:result,right:stereo,dsp};
}
const rms=(a,begin=0,end=a.length)=>{let sum=0;for(let i=begin;i<end;i++)sum+=a[i]*a[i];return Math.sqrt(sum/(end-begin));};
const peak=a=>{let p=0;for(const x of a)p=Math.max(p,Math.abs(x));return p;};

test("factory render is exactly invariant to 128/256/512 sample partitioning",()=>{
  const project=defaultProject();const reference=renderOffline(project,{seconds:1.123,blockSize:128});
  for(const blockSize of [256,512]){const actual=renderOffline(project,{seconds:1.123,blockSize});assert.deepEqual(actual.left,reference.left);assert.deepEqual(actual.right,reference.right);assert.equal(actual.stats.nonFinite,0);}
  assert.ok(peak(reference.left)>.001);assert.ok(peak(reference.left)<=.95);
});
test("all native effects preserve true silence",()=>{
  for(const type of ["filter","delay","reverb","chorus","drive","mixer"]){const r=effectRender(type,{},()=>0,16000);assert.equal(peak(r.left),0,type);assert.equal(peak(r.right),0,type);assert.equal(r.dsp.stats.nonFinite,0);}
});
test("delay impulse arrives at configured frame with geometric bounded feedback",()=>{
  const r=effectRender("delay",{time:.02,mix:1,feedback:.5},i=>i===0?1:0,4000);
  assert.equal(peak(r.left.subarray(0,960)),0);assert.equal(r.left[960],1);assert.equal(r.left[1920],.5);assert.equal(r.left[2880],.25);assert.equal(r.left[3840],.125);assert.deepEqual(r.left,r.right);
});
test("delay dry path is immediate and feedback state survives block boundaries",()=>{
  const a=effectRender("delay",{time:.023,mix:.5,feedback:.75},i=>i===0?1:0,8000,128),b=effectRender("delay",{time:.023,mix:.5,feedback:.75},i=>i===0?1:0,8000,512);assert.equal(a.left[0],.5);assert.deepEqual(a.left,b.left);
});
test("resonant low-pass attenuates a high-frequency sine without altering stereo order",()=>{
  const low=effectRender("filter",{cutoff:1000,q:Math.SQRT1_2},i=>Math.sin(i*2*Math.PI*100/48000));
  const high=effectRender("filter",{cutoff:1000,q:Math.SQRT1_2},i=>Math.sin(i*2*Math.PI*10000/48000));
  assert.ok(rms(low.left,4000)>.69);assert.ok(rms(high.left,4000)/rms(low.left,4000)<.02);assert.deepEqual(low.left,low.right);
});
test("filter remains finite at its high-resonance limits under a sweep",()=>{
  const r=effectRender("filter",{cutoff:18000,q:16},i=>Math.sin(2*Math.PI*(20*i/48000+19000*(i/48000)**2/2)),48000);assert.equal(r.dsp.stats.nonFinite,0);assert.ok(r.left.every(Number.isFinite));assert.ok(peak(r.left)<40);
});
test("reverb has a stereo tail that decays after the input ends",()=>{
  const r=effectRender("reverb",{size:.55,damping:.5,mix:1},i=>i===0?1:0,96000);assert.ok(rms(r.left,1000,12000)>.0001);assert.ok(rms(r.left,72000,96000)<rms(r.left,1000,12000)*.05);assert.notDeepEqual(r.left,r.right);assert.equal(r.dsp.stats.nonFinite,0);
});
test("saturator is odd-symmetric, continuous and bounded",()=>{
  const positive=effectRender("drive",{amount:1,mix:1},()=>.75,512),negative=effectRender("drive",{amount:1,mix:1},()=>-.75,512);assert.ok(peak(positive.left)<=.25);for(let i=0;i<512;i++)assert.equal(positive.left[i],-negative.left[i]);
});
test("mixer hard pan isolates the intended channel",()=>{
  const l=effectRender("mixer",{level:1,pan:-1},()=>1,512),r=effectRender("mixer",{level:1,pan:1},()=>1,512);assert.equal(l.left[0],1);assert.ok(Math.abs(l.right[0])<1e-15);assert.equal(r.right[0],1);assert.ok(Math.abs(r.left[0])<1e-15);
});
test("non-finite processor input is counted and contained",()=>{
  const r=effectRender("filter",{},i=>i%31===0?NaN:i%47===0?Infinity:.01,2048);assert.ok(r.dsp.stats.nonFinite>0);assert.ok(r.left.every(Number.isFinite));assert.ok(r.right.every(Number.isFinite));
});
test("sample-indexed live events do not sound before their frame",()=>{
  const p=fixture("mixer"),dsp=new RackDSP(p,48000,{transport:false});dsp.enqueue("on","source",60,.7,257);
  const a=new Float32Array(512),b=new Float32Array(512);dsp.render(a,b,512);assert.equal(peak(a.subarray(0,257)),0);assert.ok(peak(a.subarray(257))>0);assert.equal(dsp.events.count,0);
});
test("out-of-order timestamped events and queue pressure stay bounded",()=>{
  const p=fixture("mixer"),dsp=new RackDSP(p,48000,{transport:false});assert.ok(dsp.enqueue("on","source",60,.7,500));assert.ok(dsp.enqueue("off","source",60,0,510));assert.ok(dsp.enqueue("on","source",64,.7,100));
  assert.deepEqual([...dsp.events.frame.subarray(0,3)],[100,500,510]);for(let i=3;i<MAX_EVENTS;i++)assert.ok(dsp.enqueue("on","source",60,.5,1000+i));assert.equal(dsp.enqueue("on","source",60,.5,2000),false);assert.equal(dsp.stats.eventDrops,1);assert.equal(dsp.events.count,MAX_EVENTS);dsp.allNotesOff();assert.equal(dsp.events.count,0);
});
test("polyphony has a fixed voice cap and panic releases held notes",()=>{
  const dsp=new RackDSP(fixture("mixer"),48000,{transport:false});for(let note=24;note<80;note++)dsp.enqueue("on","source",note,.7,0);
  const a=new Float32Array(128),b=new Float32Array(128);dsp.render(a,b);assert.equal(dsp.stats.voices,MAX_VOICES);dsp.allNotesOff();for(let i=0;i<750;i++)dsp.render(a,b);assert.equal(dsp.stats.voices,0);assert.ok(peak(a)<1e-8);
});
test("unknown or disabled instruments stay silent instead of using a substitute",()=>{
  for(const mutation of [n=>n.enabled=false,n=>n.backend="esp32s3",n=>n.backend="boxedwine"]){const p=fixture("mixer");p.steps[0]=60;mutation(p.nodes[0]);const r=renderOffline(p,{seconds:.1});assert.equal(peak(r.left),0);assert.equal(peak(r.right),0);}
});
test("automation affects the rendered signal and survives project restoration",()=>{
  const p=fixture("mixer");p.steps=Array(16).fill(60);p.automation=[{id:"mix",nodeId:"effect",param:"level",enabled:true,values:[0,0,1,1,0,0,1,1,0,0,1,1,0,0,1,1]}];
  const a=renderOffline(p,{seconds:.5}),b=renderOffline(JSON.parse(JSON.stringify(p)),{seconds:.5});assert.deepEqual(a.left,b.left);assert.ok(rms(a.left,4000,12000)<rms(a.left,14000,23000)*.05);
});
test("oversized callback is muted and counted instead of overrunning fixed storage",()=>{
  const dsp=new RackDSP(defaultProject()),a=new Float32Array(MAX_BLOCK+1).fill(1),b=new Float32Array(MAX_BLOCK+1).fill(1);dsp.render(a,b);assert.equal(peak(a),0);assert.equal(dsp.stats.oversizedBlocks,1);
});
test("PCM WAV headers and interleaving describe actual samples",()=>{
  const buffer=encodeWav({left:new Float32Array([0,1,-1,NaN]),right:new Float32Array([.5,-.5,Infinity,0]),sampleRate:48000}),v=new DataView(buffer),text=(at,n)=>new TextDecoder().decode(new Uint8Array(buffer,at,n));assert.equal(text(0,4),"RIFF");assert.equal(text(8,4),"WAVE");assert.equal(v.getUint32(24,true),48000);assert.equal(v.getUint16(22,true),2);assert.equal(v.getUint32(40,true),16);assert.equal(v.getInt16(46,true),16384);assert.equal(v.getInt16(48,true),32767);assert.equal(v.getInt16(52,true),-32767);assert.equal(v.getInt16(54,true),0);assert.equal(v.getInt16(56,true),0);
});
