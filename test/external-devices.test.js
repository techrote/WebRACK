import test from "node:test";
import assert from "node:assert/strict";
import {hardwareRackNode,audioInputRackNode,pluginRackNode} from "../src/runtime/external-devices.js";
import {SIMULATED_MANIFEST} from "../src/hardware/manifest.js";
import {defaultProject,importProject,validateProject,cable,compileProject} from "../src/graph.js";
test("hardware capability descriptions round-trip without connecting or pretending audio",()=>{
  const snapshot={manifest:SIMULATED_MANIFEST,mode:"simulation",status:"simulated",parameters:{level:.2,tone:1500,preset:2}},node=hardwareRackNode(snapshot),p=defaultProject();p.nodes.push(node);p.edges.push(cable(node.id,"out"));
  assert.doesNotThrow(()=>validateProject(p));assert.equal(node.backend,"simulated-hardware");assert.deepEqual(importProject(JSON.stringify(p)).nodes.at(-1),node);assert.equal(node.state.physicalAudioQualified,false);assert.ok(compileProject(p).unavailable.includes(node.id));
});
test("physical profile and simulated profile cannot masquerade as each other",()=>{
  const node=hardwareRackNode({manifest:SIMULATED_MANIFEST,mode:"hid",status:"connected-unqualified"});assert.equal(node.backend,"esp32s3");assert.equal(node.state.physicalAudioQualified,false);assert.throws(()=>hardwareRackNode({manifest:SIMULATED_MANIFEST,mode:"simulation",parameters:{level:4}}),/Invalid/);
});
test("audio input and binary plugin descriptions remain unavailable after import",()=>{
  const p=defaultProject();p.nodes.push(audioInputRackNode(),pluginRackNode({parameters:[{id:"gain",name:"Gain",value:.25}],state:{plugin:"PoCSynth.vst3"}}));
  const q=importProject(JSON.stringify(p));assert.deepEqual(compileProject(q).unavailable,["audio_input","vst_test"]);assert.equal(q.nodes.at(-1).state.architecture,"x86-32");assert.equal(q.nodes.at(-2).params.level,0);
});
