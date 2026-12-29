import test from "node:test";
import assert from "node:assert/strict";
import {detectCapabilities,backendSupport} from "../src/capabilities.js";
import {BackendSession,resolveNodeExecution} from "../src/runtime/backend-registry.js";
import {makeNode} from "../src/graph.js";
const turn=()=>new Promise(resolve=>setImmediate(resolve));
test("capability detection has no permission side effects and needs isolation for SAB",()=>{
  let requests=0;const fake={WebAssembly,SharedArrayBuffer,navigator:{serial:{requestPort(){requests++;}}},AudioContext:function(){},AudioWorkletNode:function(){},crossOriginIsolated:false,isSecureContext:true};
  const c=detectCapabilities(fake);assert.equal(c.serial,true);assert.equal(c.sharedMemory,false);assert.equal(c.wasmSIMD,true);assert.equal(requests,0);assert.equal(backendSupport(c).find(b=>b.id==="boxedwine").available,false);
});
test("dependency identity is preserved and fallback is explicit",()=>{
  const n=makeNode("s","synth");n.backend="esp32s3";assert.equal(resolveNodeExecution(n).state,"missing");n.backend="audio-worklet";assert.equal(resolveNodeExecution(n,{worklet:false,reference:true}).state,"fallback");n.enabled=false;assert.equal(resolveNodeExecution(n).state,"disabled");
});
test("late initializer is disposed once after explicit stop",async()=>{
  let resolve,disposed=0;const s=new BackendSession();const start=s.start(()=>new Promise(r=>{resolve=r;}));await turn();await s.stop();await assert.rejects(start,/cancelled/);resolve({dispose(){disposed++;}});await turn();assert.equal(disposed,1);assert.equal(s.state,"idle");assert.equal(s.handle,null);
});
test("initialization timeout preserves failure and disposes late completion",async()=>{
  let resolve,disposed=0;const s=new BackendSession({timeoutMs:5});const start=s.start(()=>new Promise(r=>{resolve=r;}));await assert.rejects(start,/timed out/);resolve({dispose(){disposed++;}});await turn();assert.equal(disposed,1);assert.equal(s.state,"failed");
});
test("active and simulated sessions are explicit and cannot double-start",async()=>{
  let disposed=0;const s=new BackendSession();await s.start(async()=>({dispose(){disposed++;}}),{simulation:true});assert.equal(s.state,"simulated");await assert.rejects(s.start(async()=>({dispose(){}})),/already/);await s.stop();await s.stop();assert.equal(disposed,1);assert.equal(s.state,"idle");
});
