import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNode,cable} from '../src/graph.js';
import {pluginRackNode,audioInputRackNode} from '../src/runtime/external-devices.js';
import {RackDSP,MAX_EXTERNAL_EVENTS} from '../src/dsp/core.js';
import {validateSendTap} from '../src/runtime/send-routing.js';
const project=(nodes,edges)=>({version:2,name:'External scheduling',tempo:120,steps:Array(16).fill(null),nodes,edges,automation:[]});
test('shared sequencer emits exact chord note times to a connected guest without inventing audio',()=>{
  const seq=makeNode('seq','sequencer'),vst=pluginRackNode({id:'vst'}),out=makeNode('out','master');
  seq.params.gate=.65;seq.pattern=[[48,55],null,60,...Array(13).fill(null)];
  const p=project([seq,vst,out],[cable('seq','vst','midi','notes','notes'),cable('vst','out')]);
  const dsp=new RackDSP(p,48000,{externalInputs:['vst'],origin:100}),left=new Float32Array(128),right=new Float32Array(128),events=[];
  for(let frame=0;frame<12544;frame+=128){dsp.render(left,right,128,frame);events.push(...dsp.externalEvents.events.slice(0,dsp.externalEvents.count).map(e=>({...e})));assert.equal(left.some(x=>x!==0),false);}
  assert.deepEqual(events.map(e=>[e.note,e.on,e.frame]),[[48,true,100],[48,false,4000],[55,true,100],[55,false,4000],[60,true,12100],[60,false,16000]]);
});
test('guest note-on/off pairs are admitted atomically within the fixed queue',()=>{
  const vst=pluginRackNode({id:'vst'}),p=project([vst,makeNode('out','master')],[cable('vst','out')]),dsp=new RackDSP(p,48000,{externalInputs:['vst'],transport:false});
  for(let i=0;i<256;i++)dsp.noteOn(dsp.nodes[0],48,.5,100);
  assert.equal(dsp.externalEvents.count,MAX_EXTERNAL_EVENTS);assert.equal(dsp.stats.eventDrops,128);
  for(let i=0;i<MAX_EXTERNAL_EVENTS;i+=2){assert.equal(dsp.externalEvents.events[i].on,true);assert.equal(dsp.externalEvents.events[i+1].on,false);}
});
test('an unpatched external instrument has no implicit default sequence',()=>{
  const vst=pluginRackNode({id:'vst'}),p=project([vst,makeNode('out','master')],[cable('vst','out')]);p.steps[0]=60;
  const dsp=new RackDSP(p,48000,{externalInputs:['vst']}),left=new Float32Array(128),right=new Float32Array(128);dsp.render(left,right);
  assert.equal(dsp.externalEvents.count,0);
});
test('hardware sends reject direct and indirect physical-return ancestry',()=>{
  const input=audioInputRackNode({id:'return'}),mix=makeNode('mix','mixer'),out=makeNode('out','master');
  const p=project([input,mix,out],[cable('return','mix'),cable('mix','out')]);
  assert.throws(()=>validateSendTap(p,'return'),/return|physical/i);assert.throws(()=>validateSendTap(p,'mix'),/return|physical/i);
  assert.equal(validateSendTap({...p,edges:[cable('return','out'),cable('mix','out')]},'mix'),'mix');
});
test('independent send output excludes a return routed only to master',()=>{
  const p=project([audioInputRackNode({id:'return'}),makeNode('mix','mixer'),makeNode('out','master')],[cable('return','out'),cable('mix','out')]);
  const dsp=new RackDSP(p,48000,{externalInputs:['return'],transport:false,taps:['mix']}),input=new Float32Array(128).fill(.2),l=new Float32Array(128),r=new Float32Array(128),tl=new Float32Array(128),tr=new Float32Array(128);
  dsp.render(l,r,128,0,[[input,input]],[tl,tr]);assert.ok(l.some(x=>x!==0));assert.ok(tl.every(x=>x===0));assert.ok(tr.every(x=>x===0));
});
test('note-only hardware receives exact sequencer events and contributes no PCM',()=>{
  const seq=makeNode('seq','sequencer');seq.pattern=[60,...Array(15).fill(null)];
  const midi={id:'physical',type:'midi-output',backend:'web-midi',params:{},enabled:true,ports:{inputs:[{id:'notes',kind:'midi'}],outputs:[]}};
  const p=project([seq,midi,makeNode('out','master')],[cable('seq','physical','midi','notes','notes')]);
  const dsp=new RackDSP(p,48000,{externalEventIds:['physical']}),left=new Float32Array(128),right=new Float32Array(128);dsp.render(left,right);
  assert.deepEqual(dsp.externalEvents.events.slice(0,dsp.externalEvents.count).map(e=>[e.id,e.note,e.on,e.frame]),[['physical',60,true,0],['physical',60,false,3900]]);
  assert.ok(left.every(v=>v===0)&&right.every(v=>v===0));assert.equal(dsp.nodes[1].externalIndex,-1);
  midi.enabled=false;const muted=new RackDSP(p,48000,{externalEventIds:['physical']});muted.render(left,right);assert.equal(muted.externalEvents.count,0);
  assert.throws(()=>new RackDSP(p,48000,{externalEventIds:['missing']}),/identity/);
});
