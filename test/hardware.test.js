import test from "node:test";
import assert from "node:assert/strict";
import {BoundedLineDecoder,ControlSession,MAX_FRAME_BYTES} from "../src/hardware/protocol.js";
import {validateManifest,validateParameter,validateState,SIMULATED_MANIFEST} from "../src/hardware/manifest.js";
import {ManifestDevice,WebSerialTransport} from "../src/hardware/serial.js";
import {SimulatedTransport} from "../src/hardware/simulator.js";
import {HID_PROFILES,DonorHidDevice,validateHidIdentity,decodeFxStatus,encodeFxControl,decodeWidacStatus} from "../src/hardware/hid.js";
import {PcmRing,ClockDriftEstimator,pcmPayloadBudget} from "../src/hardware/buffering.js";
import {createHardwareController} from "../src/hardware/controller.js";
import {hardwareCapabilities,BrowserAudioDevices} from "../src/hardware/audio-devices.js";
import {HardwareMidiOutput} from "../src/hardware/midi.js";

const clone=v=>JSON.parse(JSON.stringify(v));
const encode=s=>new TextEncoder().encode(s);
const tick=()=>new Promise(r=>setTimeout(r,0));

test("manifest validator canonicalizes data and strips executable-looking extras",()=>{
  const m=clone(SIMULATED_MANIFEST);m.script="fetch('https://invalid')";m.parameters[0].onchange="danger";
  const result=validateManifest(m);assert.equal(result.deviceId,m.deviceId);assert.equal(result.script,undefined);assert.equal(result.parameters[0].onchange,undefined);
});
test("manifest rejects unsupported version, duplicate identifiers and nonfinite ranges",()=>{
  for(const alter of [m=>m.version=2,m=>m.parameters.push(m.parameters[0]),m=>m.ports.push(m.ports[0]),m=>m.parameters[0].max=Infinity,m=>m.parameters[0].id="__proto__",m=>m.transports.push("udp-magic"),m=>m.protocol.version=0,m=>m.parameters[0].min=m.parameters[0].max]){
    const m=clone(SIMULATED_MANIFEST);alter(m);assert.throws(()=>validateManifest(m));
  }
});
test("manifest bounds encoded UTF-8 and choice/control ranges",()=>{
  const m=clone(SIMULATED_MANIFEST);m.extra="é".repeat(17000);assert.throws(()=>validateManifest(m),/32 KiB/);
  const m2=clone(SIMULATED_MANIFEST);m2.parameters[2].default=0.5;assert.throws(()=>validateManifest(m2),/choices/);
});
test("state validation refuses missing, extra, nonfinite and out-of-range controls",()=>{
  const m=validateManifest(SIMULATED_MANIFEST);assert.equal(validateParameter(m,"tone",400),400);
  assert.throws(()=>validateParameter(m,"tone",Infinity));assert.throws(()=>validateParameter(m,"preset",0.5));
  const v=Object.fromEntries(m.parameters.map(p=>[p.id,p.default]));assert.deepEqual({...validateState(m,v)},v);
  assert.throws(()=>validateState(m,{...v,unknown:1}));delete v.tone;assert.throws(()=>validateState(m,v));
});
test("serial parser handles every split of UTF-8, CRLF and multi-line frames",()=>{
  const bytes=encode('{"name":"étude"}\r\n{"ok":true}\n');
  for(let split=0;split<=bytes.length;split++){
    const lines=[];const parser=new BoundedLineDecoder({onLine:line=>lines.push(line)});parser.feed(bytes.slice(0,split));parser.feed(bytes.slice(split));assert.deepEqual(lines,['{"name":"étude"}','{"ok":true}']);
  }
});
test("oversized serial frame is discarded through newline; suffix cannot be parsed",()=>{
  const lines=[];const parser=new BoundedLineDecoder({maxBytes:32,onLine:line=>lines.push(line)});
  parser.feed(encode("x".repeat(33)+'{"ok":true}\nnext\n'));assert.deepEqual(lines,["next"]);assert.equal(parser.stats.oversized,1);assert.ok(parser.length<=32);
});
test("invalid UTF-8 is refused and framing recovers",()=>{
  const lines=[];const parser=new BoundedLineDecoder({onLine:line=>lines.push(line)});parser.feed(new Uint8Array([0xff,0x0a,111,107,10]));assert.deepEqual(lines,["ok"]);assert.equal(parser.stats.invalidUtf8,1);
});
test("real control client negotiates simulator, persists parameters and transfers state",async()=>{
  const transport=new SimulatedTransport({chunkSize:1}),device=new ManifestDevice(transport,{simulated:true});
  const manifest=await device.connect();assert.equal(manifest.name,"S3 CONTROL LAB");assert.equal(device.status,"simulated");
  await device.setParameter("tone",700);assert.equal((await device.getState()).tone,700);await device.setState({level:0.2,tone:1200,preset:1});assert.equal((await device.getState()).preset,1);
  await device.note(48,100,true);assert.equal((await device.telemetry()).activeNotes,1);await device.note(48,0,false);assert.equal((await device.telemetry()).activeNotes,0);await device.disconnect();assert.equal(transport.closed,true);
});
test("delayed old parameter acknowledgement cannot overwrite newer acknowledged device state",async()=>{
  const transport=new SimulatedTransport({chunkSize:4096}),device=new ManifestDevice(transport,{simulated:true});
  await device.connect();const deliver=transport.onData;let held;
  transport.onData=bytes=>{const frame=JSON.parse(new TextDecoder().decode(bytes));if(frame.payload?.id==="tone"&&frame.payload.value===2000)held=bytes;else deliver(bytes);};
  try{
    const older=device.setParameter("tone",2000),newer=device.setParameter("tone",3000);await newer;
    assert.equal(device.values.tone,3000);assert.ok(held);deliver(held);await older;
    assert.equal(device.values.tone,3000);assert.equal(transport.values.tone,3000);assert.equal(device.session.pending.size,0);
  }finally{await device.disconnect();}
});
test("state and parameter acknowledgements preserve receive-order intent independently per key",async()=>{
  for(const olderState of [true,false]){
    const transport=new SimulatedTransport({chunkSize:4096}),device=new ManifestDevice(transport,{simulated:true});
    await device.connect();const deliver=transport.onData;let held;
    transport.onData=bytes=>{const frame=JSON.parse(new TextDecoder().decode(bytes));const hold=olderState?frame.payload?.accepted===true:frame.payload?.id==="tone"&&frame.payload.value===2000;if(hold)held=bytes;else deliver(bytes);};
    try{
      const older=olderState?device.setState({level:.2,tone:2000,preset:1}):device.setParameter("tone",2000);
      const newer=olderState?device.setParameter("tone",3000):device.setState({level:.2,tone:3000,preset:1});
      await newer;assert.ok(held);deliver(held);await older;
      assert.deepEqual({...device.values},{level:.2,tone:3000,preset:1});assert.deepEqual({...device.values},{...transport.values});
      assert.ok(device.valueRevisions.size<=device.manifest.parameters.length);
    }finally{await device.disconnect();}
  }
});
test("control client never silently accepts an incompatible handshake",async()=>{
  const transport={onData:null,onClose:null,closed:false,async open(){},async close(){this.closed=true;},async write(bytes){const req=JSON.parse(new TextDecoder().decode(bytes));this.onData(encode(JSON.stringify({version:1,id:req.id,ok:true,payload:{protocol:"another-protocol",version:1}})+"\n"));}};
  const device=new ManifestDevice(transport);await assert.rejects(device.connect(),/does not implement/);assert.equal(transport.closed,true);assert.equal(device.manifest,null);
});
test("RPC rejects queue pressure, ignores stale replies and cleans up on unplug",async()=>{
  const transport={async write(){},async close(){}};const session=new ControlSession(transport,{maxPending:2,timeoutMs:100});
  const a=session.request("hello"),b=session.request("manifest/get");const refused=session.request("state/get");await assert.rejects(refused,/full/);
  session.receive('{"version":1,"id":99,"ok":true,"payload":{}}');assert.equal(session.stats.stale,1);
  session.receive('{"version":2,"id":1,"ok":true}');assert.equal(session.stats.malformed,1);
  session.fail(Error("unplug"));await assert.rejects(a,/unplug/);await assert.rejects(b,/unplug/);assert.equal(session.pending.size,0);
});
test("stalled RPC times out, closes session and cannot accumulate future writes",async()=>{
  const transport={closed:false,write:()=>new Promise(()=>{}),async close(){this.closed=true;}};const session=new ControlSession(transport,{timeoutMs:10});
  await assert.rejects(session.request("hello"),/timed out/);await tick();assert.equal(session.closed,true);assert.equal(transport.closed,true);await assert.rejects(session.request("hello"),/disconnected/);assert.equal(session.pending.size,0);
});
test("invalid control state cannot write to the transport",async()=>{
  const transport=new SimulatedTransport(),device=new ManifestDevice(transport,{simulated:true});await device.connect();const before=transport.requests;
  await assert.rejects(device.setParameter("level",8));await assert.rejects(device.setState({level:0.1}));await assert.rejects(device.note(128));assert.equal(transport.requests,before);await device.disconnect();
});
test("serial open/write/close releases stream locks and never manipulates reset lines",async()=>{
  let received,opened,closed=false;const writes=[];const port={readable:new ReadableStream({start(c){received=c;}}),writable:new WritableStream({write(bytes){writes.push([...bytes]);}}),async open(options){opened=options;},async close(){assert.equal(this.readable.locked,false);assert.equal(this.writable.locked,false);closed=true;},setSignals(){throw Error("Reset manipulation forbidden");}};
  const transport=new WebSerialTransport(port);const incoming=[];transport.onData=x=>incoming.push([...x]);await transport.open();received.enqueue(new Uint8Array([1,2]));await tick();await transport.write(new Uint8Array([3,4]));await transport.close();assert.equal(opened.baudRate,115200);assert.deepEqual(writes,[[3,4]]);assert.deepEqual(incoming,[[1,2]]);assert.equal(closed,true);
});
test("serial open deadline rejects without retaining a late acquired stream",async()=>{
  let finishOpen,closed=0,locked=0;
  const port={open:()=>new Promise(resolve=>finishOpen=resolve),async close(){closed++;},
    readable:{getReader(){locked++;throw Error("Stale reader");}},
    writable:{getWriter(){locked++;throw Error("Stale writer");}}};
  const transport=new WebSerialTransport(port,{timeoutMs:15});
  await assert.rejects(transport.open(),/open timed out/);
  finishOpen();await tick();assert.equal(closed,1);assert.equal(locked,0);
  assert.equal(transport.opened,false);assert.equal(transport.closing,true);
});
test("serial disconnect stays bounded even if host cancellation and port close hang",async()=>{
  const reader={read:()=>new Promise(()=>{}),cancel:()=>new Promise(()=>{}),releaseLock(){}};
  const writer={write:()=>new Promise(()=>{}),abort:()=>new Promise(()=>{}),releaseLock(){}};
  const port={async open(){},close:()=>new Promise(()=>{}),
    readable:{getReader:()=>reader},writable:{getWriter:()=>writer}};
  const transport=new WebSerialTransport(port,{timeoutMs:15});
  await transport.open();await transport.close();
  assert.equal(transport.closing,true);assert.equal(transport.opened,false);
  assert.ok(transport.cleanupErrors.some(e=>/timed out/.test(e)));
  await transport.close();
});
test("serial stalled write fails within its deadline and retires the session",async()=>{
  const reader={read:()=>new Promise(()=>{}),cancel:async()=>{},releaseLock(){}};
  const writer={write:()=>new Promise(()=>{}),abort:async()=>{},releaseLock(){}};
  const port={async open(){},async close(){},
    readable:{getReader:()=>reader},writable:{getWriter:()=>writer}};
  const transport=new WebSerialTransport(port,{timeoutMs:15});
  await transport.open();await assert.rejects(transport.write(new Uint8Array([1])),/write timed out/);
  await transport.close();assert.equal(transport.closing,true);
});
test("serial open completing after cancellation closes without acquiring stream locks",async()=>{
  let finishOpen,closed=0;const port={readable:{getReader(){throw Error("Stale reader acquired");}},writable:{getWriter(){throw Error("Stale writer acquired");}},open:()=>new Promise(resolve=>finishOpen=resolve),async close(){closed++;}};
  const transport=new WebSerialTransport(port),opening=transport.open();await transport.close();finishOpen();await assert.rejects(opening,/cancelled/);assert.equal(closed,1);assert.equal(transport.opened,false);
});

function fxPacket(specimen=5){const data=new DataView(new ArrayBuffer(40));data.setUint8(0,1);data.setUint8(1,specimen);data.setUint8(2,2);data.setUint8(3,11);for(let i=0;i<8;i++)data.setUint32(4+i*4,[100,200,3,4,0,6,70,8][i],true);data.setUint16(36,48,true);data.setUint16(38,192,true);return data;}
function fakeHidDevice(profile){
  const device=new EventTarget();Object.assign(device,{vendorId:profile.vendorId,productId:profile.productId,productName:profile.name,opened:false,writes:[],collections:[{usagePage:0xff00,children:[],inputReports:[{reportId:2,items:[{reportSize:8,reportCount:profile.statusBytes}]}],featureReports:[{reportId:1,items:[{reportSize:8,reportCount:8}]}]}],async open(){this.opened=true;queueMicrotask(()=>{const event=new Event("inputreport");Object.assign(event,{device:this,reportId:2,data:fxPacket(profile.specimen)});this.dispatchEvent(event);});},async close(){this.opened=false;},async sendFeatureReport(id,data){this.writes.push({id,data:[...data]});}});return device;
}
test("FX HID decoder matches independent little-endian fixture and exact report length",()=>{
  const r=decodeFxStatus(fxPacket(),5);assert.equal(r.preset,2);assert.equal(r.duplexReady,true);assert.equal(r.bypass,true);assert.equal(r.maxCaptureCallbackUs,70);assert.equal(r.callbackDeadlineMisses,8);assert.equal(r.queueHighWater,192);
  assert.throws(()=>decodeFxStatus(new Uint8Array(41)));assert.throws(()=>decodeFxStatus(fxPacket(),6));
});
test("FX encoder emits actual feature payload without duplicate report ID",()=>{
  assert.deepEqual([...encodeFxControl("preset",2)],[1,2,0,0,0,0,0,0]);assert.deepEqual([...encodeFxControl("bypass",1)],[2,1,0,0,0,0,0,0]);
  for(const [key,value]of [["reset",0],["preset",3],["bypass",2],["preset",1.2]])assert.throws(()=>encodeFxControl(key,value));
});
test("HID identity requires product, vendor collection and exact status/control lengths",()=>{
  const profile=HID_PROFILES[0];assert.equal(validateHidIdentity(fakeHidDevice(profile),profile),true);
  for(const alter of [d=>d.vendorId=1,d=>d.productName="unrelated board",d=>d.collections[0].usagePage=1,d=>d.collections[0].inputReports[0].items[0].reportCount=39,d=>d.collections[0].featureReports=[]]){const d=fakeHidDevice(profile);alter(d);assert.throws(()=>validateHidIdentity(d,profile));assert.equal(d.opened,false);}
});
test("actual HID adapter reads status before allowing bounded commands",async()=>{
  const profile=HID_PROFILES[0],device=fakeHidDevice(profile),hid=new EventTarget();hid.requestDevice=async options=>{assert.deepEqual(options.filters,[{vendorId:0x303a,productId:0x80f5,usagePage:0xff00}]);return [device];};
  const adapter=new DonorHidDevice(profile,{hid});await assert.rejects(adapter.setParameter("preset",1),/not connected/);await adapter.connect();assert.equal(adapter.values.preset,2);
  const result=await adapter.setParameter("preset",1);assert.equal(result.confirmed,false);assert.equal(adapter.values.preset,2);assert.deepEqual(device.writes,[{id:1,data:[1,1,0,0,0,0,0,0]}]);await adapter.disconnect();assert.equal(device.opened,false);
});
test("HID no-status timeout closes the selected device without sending commands",async()=>{
  const profile=HID_PROFILES[0],device=fakeHidDevice(profile);device.open=async()=>{device.opened=true;};const hid=new EventTarget();hid.requestDevice=async()=>[device];
  const adapter=new DonorHidDevice(profile,{hid,timeoutMs:10});await assert.rejects(adapter.connect(),/No compatible/);assert.equal(device.opened,false);assert.deepEqual(device.writes,[]);
});
test("cancelling HID chooser never opens the later selected device",async()=>{
  const profile=HID_PROFILES[0],device=fakeHidDevice(profile);let resolveChoice,opens=0;device.open=async()=>{opens++;device.opened=true;};const hid=new EventTarget();hid.requestDevice=()=>new Promise(resolve=>resolveChoice=resolve);
  const adapter=new DonorHidDevice(profile,{hid});const connection=adapter.connect();await adapter.disconnect();resolveChoice([device]);await assert.rejects(connection,/cancelled/);assert.equal(opens,0);assert.deepEqual(device.writes,[]);
});
test("cancelling a pending HID open closes it after late completion",async()=>{
  const profile=HID_PROFILES[0],device=fakeHidDevice(profile);let resolveOpen;device.open=()=>new Promise(resolve=>{resolveOpen=()=>{device.opened=true;resolve();};});const hid=new EventTarget();hid.requestDevice=async()=>[device];
  const adapter=new DonorHidDevice(profile,{hid});const connection=adapter.connect();await tick();await adapter.disconnect();resolveOpen();await assert.rejects(connection,/cancelled/);assert.equal(device.opened,false);assert.deepEqual(device.writes,[]);
});
test("HID adapter refuses already-owned device and stale control status",async()=>{
  const profile=HID_PROFILES[0],device=fakeHidDevice(profile),hid=new EventTarget();hid.requestDevice=async()=>[device];device.opened=true;
  const adapter=new DonorHidDevice(profile,{hid});await assert.rejects(adapter.connect(),/already open/);assert.equal(device.opened,true);
  device.opened=false;await adapter.connect();adapter.lastReportAt=Date.now()-10000;await assert.rejects(adapter.setParameter("bypass",1),/recent/);assert.deepEqual(device.writes,[]);await adapter.disconnect();
});
test("WiDAC report parses signed correction and rejects incompatible versions",()=>{
  const data=new DataView(new ArrayBuffer(56));data.setUint8(0,2);data.setUint8(1,2);data.setUint16(2,65535,true);data.setUint32(36,4,true);data.setUint16(52,1200,true);data.setInt16(54,-200,true);
  const r=decodeWidacStatus(data);assert.equal(r.role,"sink");assert.equal(r.audioAsrcCorrectionPpm,-200);assert.equal(r.audioRingFrames,1200);assert.equal(r.rxMissingPackets,4);data.setUint8(0,1);assert.throws(()=>decodeWidacStatus(data));
});
test("PCM ring preserves stereo order through wrap, counts pressure and zeros underruns",()=>{
  const ring=new PcmRing({capacityFrames:4,channels:2});const input=Float32Array.from([.1,.2,.3,.4,.5,.6,.7,.8,1,1]);assert.equal(ring.push(input),4);assert.equal(ring.stats.droppedFrames,1);
  const first=new Float32Array(6);assert.equal(ring.pull(first),3);assert.deepEqual([...first],[...input.slice(0,6)]);ring.push(Float32Array.from([.2,.3,.4,.5]));const second=new Float32Array(10);assert.equal(ring.pull(second),3);assert.deepEqual([...second],[...input.slice(6,8),...Float32Array.from([.2,.3,.4,.5]),0,0,0,0]);assert.equal(ring.stats.underrunFrames,2);
});
test("PCM ring contains nonfinite input and clears old-epoch samples",()=>{
  const ring=new PcmRing({capacityFrames:4,channels:1});ring.push(Float32Array.from([NaN,Infinity,2,-2]));const out=new Float32Array(4);ring.pull(out);assert.deepEqual([...out],[0,0,1,-1]);assert.equal(ring.stats.nonFiniteSamples,2);ring.push(Float32Array.of(.8));ring.clear();ring.pull(out);assert.deepEqual([...out],[0,0,0,0]);
});
test("clock estimator recovers +/-200 ppm independently and handles uint32 wrap",()=>{
  for(const ppm of [-200,0,200]){const clock=new ClockDriftEstimator();let result;for(let i=0;i<64;i++)result=clock.observe(i*1000,(0xffff0000+Math.round(i*48000*(1+ppm/1e6)))>>>0);assert.equal(result.ready,true);assert.ok(Math.abs(result.ppm-ppm)<1);assert.ok(result.residualFramesRms<.5);}
});
test("clock resets and nonmonotonic host observations cannot masquerade as drift",()=>{
  const clock=new ClockDriftEstimator();clock.observe(100,1000);assert.throws(()=>clock.observe(100,1001),/advance/);assert.throws(()=>clock.observe(200,0),/reset/);clock.reset();assert.equal(clock.observe(200,0).ready,false);
});
test("48 kHz stereo PCM16 budget distinguishes payload from bus throughput",()=>{
  const budget=pcmPayloadBudget({duplex:true});assert.equal(budget.oneWayBytesPerSecond,192000);assert.equal(budget.totalBytesPerSecond,384000);assert.equal(budget.framingAndBusOverheadIncluded,false);
});
test("controller supports unplug and explicit reconnect without stale identity activation",async()=>{
  const states=[];const controller=createHardwareController({onChange:s=>states.push(s.status)});await controller.connectSimulation();assert.equal(controller.status,"simulated");controller.simulateUnplug();assert.equal(controller.status,"failed");await controller.disconnect();await controller.connectSimulation();assert.equal(controller.status,"simulated");assert.ok(states.includes("failed"));await controller.disconnect();
});
test("serial controller requires known-firmware confirmation before invoking chooser",async()=>{
  let requested=false;const controller=createHardwareController();await assert.rejects(controller.connectSerial({serial:{requestPort(){requested=true;}}}),/Confirm/);assert.equal(requested,false);
});
test("browser capability detection does not infer support from browser name",()=>{
  assert.equal(hardwareCapabilities({userAgent:"Chrome"},{}).serial,false);assert.equal(hardwareCapabilities({serial:{requestPort(){}}},{isSecureContext:true}).serial,true);
});
test("audio capture requests unprocessed input, starts muted and releases tracks",async()=>{
  let requested,stopped=0;const track=new EventTarget();Object.assign(track,{label:"Fixture UAC",getSettings:()=>({sampleRate:48000,channelCount:2}),stop:()=>stopped++});const stream={getAudioTracks:()=>[track],getTracks:()=>[track]};
  const source={connect(){return gain;},disconnect(){}},gain={gain:{value:1,setTargetAtTime(value){this.value=value;}},connect(){return this;},disconnect(){}};
  const ctx={state:"running",currentTime:0,destination:{},createGain:()=>gain,createMediaStreamSource:()=>source};const mediaDevices={getUserMedia:async c=>{requested=c;return stream;}};
  const route=new BrowserAudioDevices({mediaDevices,getAudioContext:()=>ctx});await route.capture("selected-uac");assert.deepEqual(requested.audio.deviceId,{exact:"selected-uac"});assert.equal(requested.audio.echoCancellation,false);assert.equal(gain.gain.value,0);route.monitorLevel(.1);assert.equal(gain.gain.value,.1);route.disconnect();assert.equal(stopped,1);
});
test("cancelled audio chooser cannot attach a late stream",async()=>{
  let resolveCapture,stopped=0;const stream={getTracks:()=>[{stop(){stopped++;}}]};const route=new BrowserAudioDevices({mediaDevices:{getUserMedia:()=>new Promise(r=>resolveCapture=r)},getAudioContext:()=>({state:"running"})});
  const capture=route.capture();route.disconnect();resolveCapture(stream);await assert.rejects(capture,/cancelled/);await tick();assert.equal(stopped,1);assert.equal(route.stream,null);
});
test("rack routing hook owns the monitor source and context stop releases capture",async()=>{
  let stopped=0,directConnections=0;const callbacks=[];const track=new EventTarget();Object.assign(track,{label:"Fixture UAC",getSettings:()=>({sampleRate:48000}),stop(){stopped++;}});const stream={getAudioTracks:()=>[track],getTracks:()=>[track]};
  const source={connect(){return gain;},disconnect(){}},gain={gain:{value:1},connect(){directConnections++;},disconnect(){}};
  const ctx=new EventTarget();Object.assign(ctx,{state:"running",destination:{},createGain:()=>gain,createMediaStreamSource:()=>source});
  const route=new BrowserAudioDevices({mediaDevices:{getUserMedia:async()=>stream},getAudioContext:()=>ctx,onAudioSource:data=>{callbacks.push(data);return true;}});
  await route.capture();assert.equal(callbacks[0].source,gain);assert.equal(directConnections,0);assert.equal(gain.gain.value,0);
  ctx.state="closed";ctx.dispatchEvent(new Event("statechange"));assert.equal(stopped,1);assert.equal(callbacks[1].source,null);assert.equal(route.stream,null);
});
function asyncAudioFixture(onAudioSource){
  const inputs=[],gains=[],notifications=[];let directConnections=0;
  const ctx=new EventTarget();Object.assign(ctx,{state:"running",currentTime:0,destination:{},createGain(){const gain={gain:{value:1,setTargetAtTime(value){this.value=value;}},connect(){directConnections++;},disconnect(){}};gains.push(gain);return gain;},createMediaStreamSource:()=>({connect(){},disconnect(){}})});
  const mediaDevices={getUserMedia:async()=>{const track=new EventTarget();Object.assign(track,{label:"Deferred UAC",stopped:0,getSettings:()=>({sampleRate:48000,channelCount:2}),stop(){this.stopped++;}});const stream={getAudioTracks:()=>[track],getTracks:()=>[track]};inputs.push({track,stream});return stream;}};
  const route=new BrowserAudioDevices({mediaDevices,getAudioContext:()=>ctx,onAudioSource:data=>{notifications.push(data);return onAudioSource(data);}});
  return {route,ctx,inputs,gains,notifications,direct:()=>directConnections};
}
test("async rack routing waits for acceptance before exposing a monitor",async()=>{
  let accept;const fixture=asyncAudioFixture(({source})=>source?new Promise(resolve=>accept=resolve):Promise.reject(Error("Cleanup already stopped")));
  const capture=fixture.route.capture();await tick();assert.equal(fixture.direct(),0);assert.equal(fixture.gains[0].gain.value,0);assert.throws(()=>fixture.route.monitorLevel(.1),/not ready/);
  accept(true);await capture;fixture.route.monitorLevel(.1);assert.equal(fixture.direct(),0);assert.equal(fixture.gains[0].gain.value,.1);fixture.route.disconnect();await tick();
  assert.equal(fixture.inputs[0].track.stopped,1);assert.equal(fixture.notifications[0].captureId,fixture.notifications[1].captureId);
});
test("late async route acceptance cleans its capture without dropping a newer input",async()=>{
  let accept,first=true;const fixture=asyncAudioFixture(({source})=>{if(source&&first){first=false;return new Promise(resolve=>accept=resolve);}return true;});
  const stale=fixture.route.capture();await tick();fixture.route.disconnect();await fixture.route.capture();accept(true);await assert.rejects(stale,/cancelled/);
  assert.equal(fixture.route.stream,fixture.inputs[1].stream);assert.equal(fixture.inputs[0].track.stopped,1);assert.equal(fixture.inputs[1].track.stopped,0);assert.equal(fixture.direct(),0);
  const staleId=fixture.notifications[0].captureId;assert.equal(fixture.notifications.filter(n=>n.source===null&&n.captureId===staleId).length,2);fixture.route.disconnect();
});
test("context shutdown releases capture while async graph acceptance is pending",async()=>{
  let accept;const fixture=asyncAudioFixture(({source})=>source?new Promise(resolve=>accept=resolve):new Promise(()=>{}));
  const capture=fixture.route.capture();await tick();fixture.ctx.state="closed";fixture.ctx.dispatchEvent(new Event("statechange"));
  assert.equal(fixture.inputs[0].track.stopped,1);assert.equal(fixture.route.stream,null);accept(true);await assert.rejects(capture,/stopped/);assert.equal(fixture.direct(),0);
});
test("rejected async graph routing releases capture instead of opening a direct path",async()=>{
  const fixture=asyncAudioFixture(async({source})=>{if(source)throw Error("Graph route refused");return true;});
  await assert.rejects(fixture.route.capture(),/Graph route refused/);assert.equal(fixture.route.stream,null);assert.equal(fixture.inputs[0].track.stopped,1);assert.equal(fixture.direct(),0);assert.equal(fixture.notifications.at(-1).source,null);
});
test("explicit async route refusal fails closed without bypassing the rack",async()=>{
  const fixture=asyncAudioFixture(async()=>false);
  await assert.rejects(fixture.route.capture(),/rejected audio input routing/);
  assert.equal(fixture.direct(),0);assert.equal(fixture.route.stream,null);assert.equal(fixture.inputs[0].track.stopped,1);
});
test("stalled capture graph callback times out, releases tracks, and cleans up late acceptance",async()=>{
  let accept;const fixture=asyncAudioFixture(({source})=>source?new Promise(resolve=>{accept=resolve;}):true);
  fixture.route.routeTimeoutMs=20;
  await assert.rejects(fixture.route.capture(),/routing timed out/);
  assert.equal(fixture.direct(),0);assert.equal(fixture.inputs[0].track.stopped,1);
  const cleanupBefore=fixture.notifications.filter(n=>n.source===null).length;
  accept(true);await tick();
  assert.ok(fixture.notifications.filter(n=>n.source===null).length>cleanupBefore);
});
test("late output permission cannot configure an obsolete audio context",async()=>{
  let choose;const ctx=new EventTarget();Object.assign(ctx,{state:"running",setSinkId:async()=>{throw Error("Stale sink configured");}});
  const fixture=new BrowserAudioDevices({mediaDevices:{selectAudioOutput:()=>new Promise(resolve=>choose=resolve)},getAudioContext:()=>ctx});
  const selecting=fixture.chooseOutput();fixture.destroy();choose({deviceId:"one",label:"Old output"});
  await assert.rejects(selecting,/cancelled/);assert.equal(fixture.outputLabel,"Default browser output");
});
test("abandoned audio permission immediately rejects and retires a late browser stream",async()=>{
  let grant,stopped=0;
  const track={stop(){stopped++;}},stream={getTracks:()=>[track]};
  const route=new BrowserAudioDevices({mediaDevices:{getUserMedia:()=>new Promise(resolve=>grant=resolve)},getAudioContext:()=>({state:"running"}),permissionTimeoutMs:50});
  const pending=route.capture();route.disconnect();
  await assert.rejects(pending,/cancelled/);
  grant(stream);await tick();
  assert.equal(stopped,1);assert.equal(route.stream,null);
});
test("audio capture permission timeout never attaches a subsequently granted stream",async()=>{
  let grant,stopped=0;
  const track={stop(){stopped++;}},stream={getTracks:()=>[track]};
  const route=new BrowserAudioDevices({mediaDevices:{getUserMedia:()=>new Promise(resolve=>grant=resolve)},getAudioContext:()=>({state:"running"}),permissionTimeoutMs:15});
  await assert.rejects(route.capture(),/permission timed out/);
  grant(stream);await tick();
  assert.equal(stopped,1);assert.equal(route.stream,null);
});
test("stalled hardware-send sink operation expires and disconnects the muted branch",async()=>{
  let stopped=0,disconnected=0,paused=0;
  const ctx={state:"running",createGain:()=>({gain:{value:1},connect(){},disconnect(){}}),createMediaStreamDestination:()=>({stream:{getTracks:()=>[{stop(){stopped++;}}]}})};
  const source={context:ctx,connect(){},disconnect(){disconnected++;}};
  const element={srcObject:null,setSinkId:()=>new Promise(()=>{}),pause(){paused++;}};
  const route=new BrowserAudioDevices({getAudioContext:()=>ctx,mediaDevices:{enumerateDevices:async()=>[{kind:"audiooutput",deviceId:"test",label:"Fixture"}]},createAudioElement:()=>element,deviceTimeoutMs:15});
  await assert.rejects(route.attachSend(source,{deviceId:"test"}),/selection timed out/);
  assert.equal(stopped,1);assert.equal(disconnected,1);assert.equal(paused,1);
  assert.equal(element.srcObject,null);assert.equal(route.sendGain,null);
});
test("separate hardware send starts muted and only disconnects its own source branch",async()=>{
  let stopCount=0,pauseCount=0,playCount=0,chosen;const disconnected=[];const ctx=new EventTarget();
  const gain={gain:{value:1,setTargetAtTime(value){this.value=value;}},connect(){},disconnect(){}};
  Object.assign(ctx,{state:"running",currentTime:0,createGain:()=>gain,createMediaStreamDestination:()=>({stream:{getTracks:()=>[{stop(){stopCount++;}}]}})});
  const source={context:ctx,connect(){},disconnect(node){disconnected.push(node);}},element={srcObject:null,async setSinkId(id){chosen=id;},async play(){playCount++;},pause(){pauseCount++;}};
  const route=new BrowserAudioDevices({getAudioContext:()=>ctx,mediaDevices:{enumerateDevices:async()=>[{kind:"audiooutput",deviceId:"effect",label:"FX-05"}]},createAudioElement:()=>element});
  const result=await route.attachSend(source,{deviceId:"effect"});assert.equal(chosen,"effect");assert.equal(gain.gain.value,0);assert.equal(result.latencyFrames,null);assert.equal(playCount,1);route.sendLevel(.1);assert.equal(gain.gain.value,.1);
  ctx.state="suspended";ctx.dispatchEvent(new Event("statechange"));assert.equal(stopCount,1);assert.equal(pauseCount,1);assert.deepEqual(disconnected,[gain]);assert.equal(element.srcObject,null);
});
test("cancelled separate send cannot play after pending sink selection",async()=>{
  let resolveSink,played=false;const ctx={state:"running",createGain:()=>({gain:{value:1},connect(){},disconnect(){}}),createMediaStreamDestination:()=>({stream:{getTracks:()=>[]}})};
  const source={context:ctx,connect(){},disconnect(){}},element={setSinkId:()=>new Promise(resolve=>resolveSink=resolve),async play(){played=true;},pause(){}};
  const route=new BrowserAudioDevices({getAudioContext:()=>ctx,mediaDevices:{enumerateDevices:async()=>[{kind:"audiooutput",deviceId:"effect"}]},createAudioElement:()=>element});
  const send=route.attachSend(source,{deviceId:"effect"});await tick();route.detachSend();resolveSink();await assert.rejects(send,/cancelled/);assert.equal(played,false);assert.equal(element.srcObject,null);
});
test("MIDI output sends channel 1 only and releases only its owned notes",async()=>{
  const bytes=[];const output={id:"synth",name:"Copperline",state:"connected",async open(){},async close(){},send(data){bytes.push(data);}};const access=new EventTarget();access.outputs=new Map([["synth",output]]);let options;
  const midi=new HardwareMidiOutput({navigator:{requestMIDIAccess:async o=>{options=o;return access;}}});await midi.request();await midi.select("synth");midi.sendNote(48,80);midi.setPreset(1);await midi.disconnect();assert.equal(options.sysex,false);assert.deepEqual(bytes,[[0x90,48,80],[0xc0,1],[0x80,48,0]]);await midi.destroy();
});
test("MIDI output open completing after disconnect cannot become active",async()=>{
  let finishOpen,closed=0;const output={id:"synth",name:"Fixture",state:"connected",open:()=>new Promise(resolve=>finishOpen=resolve),async close(){closed++;},send(){throw Error("Stale MIDI write");}};const access=new EventTarget();access.outputs=new Map([["synth",output]]);
  const midi=new HardwareMidiOutput({navigator:{requestMIDIAccess:async()=>access}});await midi.request();const selection=midi.select("synth");await tick();await midi.disconnect();finishOpen();await assert.rejects(selection,/cancelled/);assert.equal(midi.output,null);assert.equal(closed,1);await midi.destroy();
});
