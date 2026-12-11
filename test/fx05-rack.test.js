import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNode,cable} from '../src/graph.js';
import {audioInputRackNode} from '../src/runtime/external-devices.js';
import {RackDSP,renderOffline} from '../src/dsp/core.js';
import {FX05Delay} from '../src/dsp/embedded-delay.js';
import {factoryProject} from '../src/factories.js';
test('rack FX05 preserves the firmware-port output through block boundaries',()=>{
  const fx=makeNode('fx','fx05');Object.assign(fx.params,{left_ms:5,right_ms:7,feedback:.42,wet:.6});
  const p={version:2,name:'FX05 route',tempo:120,steps:Array(16).fill(null),nodes:[audioInputRackNode({id:'input'}),fx,makeNode('out','master')],edges:[cable('input','fx'),cable('fx','out')],automation:[]};
  const dsp=new RackDSP(p,48000,{externalInputs:['input'],transport:false}),reference=new FX05Delay();reference.setParams(fx.params);reference.reset();
  const inputL=new Float32Array(128),inputR=new Float32Array(128),outL=new Float32Array(128),outR=new Float32Array(128);
  for(let block=0;block<200;block++){
    for(let i=0;i<128;i++){const frame=block*128+i;inputL[i]=Math.sin(frame*.03)*.12;inputR[i]=Math.sin(frame*.07)*.09;}
    dsp.render(outL,outR,128,block*128,[[inputL,inputR]]);
    const actual=dsp.nodes[dsp.byId.get('fx')];
    for(let i=0;i<128;i++){reference.processSampleFloat(inputL[i],inputR[i]);assert.equal(actual.left[i],Math.fround(reference.floatOutputL));assert.equal(actual.right[i],Math.fround(reference.floatOutputR));}
  }
});
test('relay factory produces bounded finite audio with firmware delay and percussion',()=>{
  const rendered=renderOffline(factoryProject('relay'),{seconds:2,sampleRate:48000,blockSize:128});
  let peak=0;for(const value of rendered.left){assert.ok(Number.isFinite(value));peak=Math.max(peak,Math.abs(value));}
  assert.ok(peak>.01&&peak<.5);assert.equal(rendered.stats.nonFinite,0);assert.equal(rendered.stats.eventDrops,0);
});
