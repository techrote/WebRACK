import test from 'node:test';
import assert from 'node:assert/strict';
import {BRIDGE,BinaryChannel,BinaryRequest,checkBridge,checkConfiguration,inspectWindowsBinary} from '../src/backends/binary-protocol.js';
import {binaryCapabilities,BINARY_CANDIDATE} from '../src/backends/binary.js';
function region(){const b=new SharedArrayBuffer(BRIDGE.regionBytes);const w=new Int32Array(b,0,64);w[0]=BRIDGE.magic;w[1]=1;w[2]=BRIDGE.regionBytes;w[8]=1;return b;}

test('binary capabilities report missing isolation without substituting a backend',()=>{
 const c=binaryCapabilities({isSecureContext:true,crossOriginIsolated:false,SharedArrayBuffer,WebAssembly});
 assert.equal(c.available,false);assert.ok(c.missing.some(x=>x.includes('isolation')));assert.equal(c.architecture,'x86-32');
 assert.equal(BINARY_CANDIDATE.plugins.includes('arbitrary.dll'),false);
});
test('guest framing configuration remains within a finite ring',()=>{
 assert.deepEqual(checkConfiguration(),{sampleRate:48000,blockFrames:256,latencyFrames:2048});
 for(const args of [{blockFrames:64},{blockFrames:256,latencyFrames:128},{latencyFrames:8192},{latencyFrames:1000},{sampleRate:NaN}])assert.throws(()=>checkConfiguration(args));
});
test('shared bridge protocol refuses untrusted layouts and truncated regions',()=>{
 assert.throws(()=>checkBridge(new ArrayBuffer(BRIDGE.regionBytes)));
 assert.throws(()=>checkBridge(new SharedArrayBuffer(4)));
 const b=region();assert.equal(checkBridge(b)[8],1);assert.throws(()=>new BinaryChannel(b,0,0));assert.throws(()=>new BinaryChannel(b,0,9));
 new Int32Array(b)[1]=99;assert.throws(()=>checkBridge(b));
});
test('sample-indexed events encode exactly and publication is bounded',()=>{
 const channel=new BinaryChannel(region(),0,1),r=new BinaryRequest(channel);
 assert.equal(r.midi(37,0x90,60,100),true);assert.equal(r.parameter(45,2,.25),true);
 assert.equal(r.publish(0,256,48000,112,1),true);
 const v=new DataView(channel.requests.buffer,channel.requests.byteOffset,2048);
 assert.equal(v.getUint32(4,true),256);assert.equal(v.getUint32(48,true),2);
 assert.equal(v.getUint32(64,true),37);assert.equal(v.getUint16(68,true),1);
 assert.equal(v.getUint8(76),0x90);assert.equal(v.getUint8(77),60);
 assert.equal(v.getFloat32(88,true),.25);assert.equal(channel.read('requestSeq'),1);
 assert.equal(r.publish(31,256,48000),false,'unconsumed PCM ring must never be overwritten');
});
test('event overflow is counted, rejected and cannot write beyond the fixed request',()=>{
 const r=new BinaryRequest(new BinaryChannel(region(),0,1));
 for(let i=0;i<120;i++)assert.equal(r.midi(i,0x90,60,100),true);
 for(let i=0;i<100;i++)assert.equal(r.midi(i,0x90,60,100),false);
 assert.equal(r.count,120);assert.equal(r.dropped,100);assert.equal(r.bytes.length,2048);
 r.reset();assert.equal(r.count,0);assert.equal(r.dropped,0);
});
test('binary discovery inspects PE architecture without executing it',()=>{
 function pe(machine){const a=new Uint8Array(512),v=new DataView(a.buffer);v.setUint16(0,0x5a4d,true);v.setUint32(60,128,true);v.setUint32(128,0x4550,true);v.setUint16(132,machine,true);v.setUint16(134,1,true);v.setUint16(148,64,true);return a;}
 const x86=inspectWindowsBinary(pe(0x14c)),x64=inspectWindowsBinary(pe(0x8664));
 assert.equal(x86.supportedByCandidate,true);assert.equal(x64.supportedByCandidate,false);assert.equal(x64.metadataOnly,true);
 assert.throws(()=>inspectWindowsBinary(new Uint8Array(256)));
 const broken=pe(0x14c);new DataView(broken.buffer).setUint32(60,0xffffffff,true);assert.throws(()=>inspectWindowsBinary(broken));
});
