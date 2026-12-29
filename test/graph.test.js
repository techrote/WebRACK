import test from "node:test";
import assert from "node:assert/strict";
import {defaultProject,validateProject,importProject,makeNode,cable,noteHz,compileProject,portSpecs,projectLimits} from "../src/graph.js";
const basic=()=>({version:2,name:"Fixture",tempo:120,steps:[60,...Array(15).fill(null)],nodes:[makeNode("s1","synth"),makeNode("f1","filter"),makeNode("d1","delay"),makeNode("out","master")],edges:[cable("s1","f1"),cable("f1","d1"),cable("d1","out")],automation:[]});
const legacy=()=>({version:1,tempo:112,steps:[48,...Array(15).fill(null)],nodes:[{id:"s1",type:"synth",backend:"web-audio",params:{level:.23,decay:.16,wave:1}},{id:"f1",type:"filter",backend:"web-audio",params:{cutoff:1800,q:.9}},{id:"d1",type:"delay",backend:"web-audio",params:{time:.25,feedback:.28,mix:.24}},{id:"out",type:"master",backend:"web-audio",params:{level:.25}}],edges:[cable("s1","f1"),cable("f1","d1"),cable("d1","out")]});
const external=()=>({id:"vst",type:"plugin",backend:"boxedwine",name:"Missing test instrument",enabled:true,params:{gain:.4},ports:{inputs:[],outputs:[{id:"out",kind:"audio",channels:2}]},state:{format:"opaque",payload:"AAEC/w==",vendor:{build:42}},latencySamples:2048});

test("factory graph is typed, deterministic and round-trips",()=>{
  const p=defaultProject(),order=validateProject(p);assert.equal(order.at(-1),"out");assert.ok(order.indexOf("mod1")<order.indexOf("f1"));assert.deepEqual(importProject(JSON.stringify(p)),p);assert.deepEqual(validateProject(p),order);
});
test("foundation projects migrate while preserving exact musical values",()=>{
  const p=legacy(),q=importProject(JSON.stringify(p));assert.equal(q.version,2);assert.equal(q.nodes[0].params.level,.23);assert.equal(q.nodes[0].params.wave,1);assert.deepEqual(q.edges,p.edges);assert.deepEqual(q.steps,p.steps);assert.deepEqual(validateProject(p),["s1","f1","d1","out"]);
});
test("missing backend is retained losslessly and identified in plan",()=>{
  const p=basic();p.nodes.push(external());p.edges.push(cable("vst","out"));const q=importProject(JSON.stringify(p));assert.deepEqual(q.nodes.at(-1),p.nodes.at(-1));assert.deepEqual(compileProject(q).unavailable,["vst"]);assert.deepEqual(q.edges,p.edges);
});
test("known module on uninstalled backend is never silently changed",()=>{
  const p=basic();p.nodes[0].backend="native-bridge";assert.equal(importProject(JSON.stringify(p)).nodes[0].backend,"native-bridge");assert.deepEqual(compileProject(p).unavailable,["s1"]);
});
test("duplicate and dangling identities rejected",()=>{
  const p=basic();p.nodes.push(p.nodes[0]);assert.throws(()=>validateProject(p),/duplicate/);p.nodes.pop();p.edges[0].to="absent";assert.throws(()=>validateProject(p),/dangling/);
});
test("typed connections reject MIDI/audio and CV/audio confusions",()=>{
  const p=defaultProject();p.edges[0].kind="audio";assert.throws(()=>validateProject(p),/Incompatible/);p.edges[0].kind="midi";p.edges.at(-1).input="in";assert.throws(()=>validateProject(p),/Incompatible/);
});
test("continuous cutoff accepts CV while waveform enum does not",()=>{
  assert.ok(portSpecs(makeNode("filter","filter"),"inputs").some(p=>p.id==="cv:cutoff"));assert.ok(!portSpecs(makeNode("s","synth"),"inputs").some(p=>p.id==="cv:wave"));
});
test("duplicate cables rejected without accidental counter drift",()=>{
  const p=basic();p.edges.push({...p.edges[0]});assert.throws(()=>validateProject(p),/Duplicate cable/);
});
test("external audio and control cycles are rejected",()=>{
  const p=basic();p.edges=[cable("f1","d1"),cable("d1","f1"),cable("d1","out")];assert.throws(()=>validateProject(p),/Feedback/);
});
test("fan-in restricted to summing inputs",()=>{
  const p=basic();p.nodes.push(makeNode("s2","synth"));p.edges.push(cable("s2","f1"));assert.throws(()=>validateProject(p),/limit/);p.edges.pop();p.edges.push(cable("s2","out"));assert.doesNotThrow(()=>validateProject(p));
});
test("channel layout changes require an explicit adapter",()=>{
  const p=basic(),n=external();n.ports.outputs[0].channels=1;p.nodes.push(n);p.edges.push(cable("vst","out"));assert.throws(()=>validateProject(p),/layout/);
});
test("parallel latency plan aligns shorter paths but is not an execution claim",()=>{
  const p=basic();p.nodes.push(external());p.edges.push(cable("vst","out"));const plan=compileProject(p);assert.equal(plan.outputLatencySamples,2048);assert.equal(plan.compensation.find(e=>e.from==="d1").delaySamples,2048);assert.equal(plan.compensation.find(e=>e.from==="vst").delaySamples,0);
});
test("feedback, non-finite and discrete parameter domains enforced",()=>{
  const p=basic();p.nodes[2].params.feedback=1;assert.throws(()=>validateProject(p));p.nodes[2].params.feedback=.2;p.nodes[0].params.wave=1.5;assert.throws(()=>validateProject(p));p.nodes[0].params.wave=1;p.nodes[1].params.cutoff=NaN;assert.throws(()=>validateProject(p));assert.throws(()=>makeNode("x","constructor"));
});
test("tempo and chord bounds enforced",()=>{
  const p=basic();p.tempo=0;assert.throws(()=>validateProject(p));p.tempo=112;p.nodes[0].pattern=[[60,64,67],...Array(15).fill(null)];assert.doesNotThrow(()=>validateProject(p));p.nodes[0].pattern[0]=Array(9).fill(60);assert.throws(()=>validateProject(p));p.nodes[0].pattern[0]=[127];assert.throws(()=>validateProject(p));
});
test("automation round-trips and rejects missing targets/duplicate lanes",()=>{
  const p=basic(),lane={id:"filter-rise",nodeId:"f1",param:"cutoff",enabled:true,values:Array.from({length:16},(_,i)=>100+i*300)};p.automation=[lane];assert.deepEqual(importProject(JSON.stringify(p)).automation,[lane]);p.automation.push({...lane,id:"other"});assert.throws(()=>validateProject(p),/automation/);p.automation=[{...lane,nodeId:"gone"}];assert.throws(()=>validateProject(p),/automation/);
});
test("opaque state is bounded portable JSON without prototype keys",()=>{
  const p=basic(),n=external();p.nodes.push(n);n.state=JSON.parse('{"__proto__":{"x":1}}');assert.throws(()=>validateProject(p),/unsafe/);n.state="x".repeat(projectLimits.opaqueBytes+1);assert.throws(()=>validateProject(p),/size/);n.state={value:Infinity};assert.throws(()=>validateProject(p),/finite/);
});
test("unknown noncontract fields are discarded while state is retained",()=>{
  const p=basic();p.extra="discard";p.nodes[0].extra="discard";const q=importProject(JSON.stringify(p));assert.equal(q.extra,undefined);assert.equal(q.nodes[0].extra,undefined);assert.deepEqual(q,basic());
});
test("master required exactly once, optional devices may be disabled",()=>{
  const p=basic();p.nodes[0].enabled=false;assert.doesNotThrow(()=>validateProject(p));p.nodes.push(makeNode("m2","master"));assert.throws(()=>validateProject(p),/Exactly one/);
});
test("oversized import rejected before parsing",()=>assert.throws(()=>importProject(" ".repeat(projectLimits.bytes+1)),/large/));
test("MIDI reference frequency",()=>assert.equal(noteHz(69),440));
