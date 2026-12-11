import {EmulatedVST,binaryCapabilities,inspectWindowsBinary,BINARY_CANDIDATE} from '../../src/backends/binary.js';
const $=id=>document.getElementById(id);
let adapter=null,ctx=null,node=null,monitor=null,source=null,snapshot=null,run=0;
const result=window.webrackBinary={phase:'idle',candidate:BINARY_CANDIDATE,capabilities:binaryCapabilities()};
function status(s){
  result.status=s;result.phase=s.state;result.metrics=s.metrics;
  $('status').textContent=`${s.reason}\n${s.stage} · ${s.state} · x86 32-bit`;
  if(s.metrics.stream){
    const m=s.metrics.stream;
    const items=[['Streamed',m.seconds.toFixed(1)+' s'],['Underrun blocks',m.underrunBlocks],['Guest p50 / p99',`${m.serviceMicros.p50??'–'} / ${m.serviceMicros.p99??'–'} µs`],['Render-ahead',(m.bufferingFrames/48).toFixed(1)+' ms'],['Peak',m.peak.toFixed(3)],['Dropped events',m.droppedEvents]];
    $('metrics').replaceChildren(...items.map(([label,value])=>{const el=document.createElement('div');el.className='metric';const v=document.createElement('div');v.className='value';v.textContent=value;const l=document.createElement('div');l.className='label';l.textContent=label;el.append(v,l);return el;}));
  }
  $('record').textContent=JSON.stringify({phase:result.phase,plugin:result.plugin,bootMs:s.metrics.bootMs,loadMs:s.metrics.loadMs,stream:s.metrics.stream,state:result.stateTest},null,2);
}
function fail(error){result.error=error.message;result.phase='failed';$('status').textContent=error.message;}
function within(promise,ms,reason){
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(reason)),ms);})]).finally(()=>clearTimeout(timer));
}
async function closeContext(context){
  if(context&&context.state!=='closed')await within(context.close(),2000,'AudioContext close timed out').catch(()=>{});
}
function parameters(description){
  $('parameters').replaceChildren();
  description.params.forEach((p,index)=>{
    const label=document.createElement('label'),value=document.createElement('output'),input=document.createElement('input');
    label.textContent=p.name||`Parameter ${index}`;value.textContent=Number(p.value).toFixed(3);input.type='range';input.min=0;input.max=1;input.step=.005;input.value=p.value;
    input.addEventListener('input',()=>{value.textContent=Number(input.value).toFixed(3);adapter?.parameter(index,Number(input.value));});
    label.append(value,input);if(index>=24){label.hidden=true;label.className='extra-parameter';}$('parameters').append(label);
  });
  if(description.params.length>24){
    const toggle=document.createElement('button');toggle.textContent=`SHOW ALL ${description.params.length} PARAMETERS`;
    toggle.addEventListener('click',()=>{const extra=$('parameters').querySelectorAll('.extra-parameter');const show=extra[0]?.hidden;extra.forEach(el=>el.hidden=!show);toggle.textContent=show?'SHOW FIRST 24 PARAMETERS':`SHOW ALL ${description.params.length} PARAMETERS`;});
    $('parameters').append(toggle);
  }
}
async function start(){
  const generation=++run;$('start').disabled=true;$('stop').disabled=false;
  ['plugin','block','latency'].forEach(id=>$(id).disabled=true);
  let ownedContext,ownedAdapter;delete result.error;
  try{
    ctx=ownedContext=new AudioContext({sampleRate:48000,latencyHint:'interactive'});
    await within(ctx.resume(),8000,'Audio output did not start within 8 seconds. Check browser output availability and permissions.');
    if(generation!==run)return;
    adapter=ownedAdapter=new EmulatedVST({onStatus:s=>{if(generation===run)status(s);}});window.webrackBinaryAdapter=adapter;
    await ownedAdapter.boot();if(generation!==run)return;
    const description=await ownedAdapter.load({plugin:$('plugin').value,sampleRate:ctx.sampleRate,blockFrames:Number($('block').value)});if(generation!==run)return;
    result.plugin=$('plugin').value;result.description=description;result.sampleRate=ctx.sampleRate;
    node=await adapter.createAudioNode(ctx,{latencyFrames:Number($('latency').value),sequence:$('sequence').checked});
    if(generation!==run){node.disconnect();return;}
    monitor=ctx.createGain();monitor.gain.value=Number($('level').value);node.connect(monitor).connect(ctx.destination);
    if(description.inPorts.length){source=ctx.createOscillator();source.frequency.value=220;const attenuator=ctx.createGain();attenuator.gain.value=.1;source.connect(attenuator).connect(node);source.start();}
    parameters(description);$('save-state').disabled=false;
    $('state-note').textContent=description.format==='vst3'?'This PoC VST3 fixture has empty component state. WebRACK snapshots also retain and explicitly restore its controller parameters.':'';
    result.audioContextState=ctx.state;
  }catch(error){
    ownedAdapter?.dispose();await closeContext(ownedContext);if(generation!==run)return;
    fail(error);if(adapter===ownedAdapter)adapter=null;if(ctx===ownedContext)ctx=null;node=null;
    $('start').disabled=false;$('stop').disabled=true;['plugin','block','latency'].forEach(id=>$(id).disabled=false);
  }
}
async function stop(){
  ++run;source?.stop();source=null;adapter?.dispose();adapter=null;node=null;
  const oldContext=ctx;ctx=null;await closeContext(oldContext);
  status({state:'disabled',stage:'runtime',reason:'Emulator stopped',metrics:result.metrics||{}});
  $('start').disabled=false;$('stop').disabled=true;$('save-state').disabled=true;$('restore-state').disabled=true;
  ['plugin','block','latency'].forEach(id=>$(id).disabled=false);
}
$('start').addEventListener('click',start);$('stop').addEventListener('click',stop);
$('sequence').addEventListener('change',()=>node?.port.postMessage({type:'sequence',enabled:$('sequence').checked}));
$('level').addEventListener('input',()=>{const v=Number($('level').value);$('levelLabel').textContent=Math.round(v*100)+'%';if(monitor)monitor.gain.setTargetAtTime(v,ctx.currentTime,.015);});
$('save-state').addEventListener('click',async()=>{try{
  const bytes=await adapter.getState(),description=await adapter.describe();
  snapshot={version:1,backend:BINARY_CANDIDATE.id,plugin:result.plugin,source:BINARY_CANDIDATE.commit,opaque:Array.from(bytes),parameters:description.params.map(p=>p.value)};
  result.stateTest={capturedBytes:bytes.length,parameters:snapshot.parameters};$('restore-state').disabled=false;$('export-state').disabled=false;
  $('state-note').textContent=`Captured ${bytes.length} plugin-state bytes plus ${snapshot.parameters.length} explicit controller parameter values.`;
}catch(e){fail(e);}});
$('restore-state').addEventListener('click',async()=>{try{
  if(!snapshot||snapshot.plugin!==result.plugin)throw Error('Snapshot belongs to a different plugin');
  await adapter.setState(new Uint8Array(snapshot.opaque));
  await adapter.restoreParameters(snapshot.parameters);
  const actual=await adapter.describe();parameters(actual);
  const error=Math.max(0,...actual.params.map((p,i)=>Math.abs(p.value-snapshot.parameters[i])));
  result.stateTest={...result.stateTest,restoredParameters:actual.params.map(p=>p.value),maxParameterError:error};
  $('state-note').textContent=`Explicit parameter snapshot restored; maximum parameter error ${error.toPrecision(3)}. Plugin-internal state semantics remain fixture-specific.`;
}catch(e){fail(e);}});
$('export-state').addEventListener('click',()=>{if(!snapshot)return;const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='WebRACK-VST-snapshot.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
for(const [note,label] of [[48,'C3'],[50,'D'],[52,'E'],[53,'F'],[55,'G'],[57,'A'],[59,'B'],[60,'C4']]){
 const b=document.createElement('button');b.textContent=label;b.setAttribute('aria-label','Play MIDI note '+note);b.addEventListener('pointerdown',e=>{if(!node)return;b.setPointerCapture(e.pointerId);adapter.note(note,true);});
 const off=()=>{if(node)adapter.note(note,false);};b.addEventListener('pointerup',off);b.addEventListener('pointercancel',off);$('notes').append(b);
}
$('inspect').addEventListener('change',async()=>{try{const file=$('inspect').files[0];if(!file)return;if(file.size>256*1024*1024)throw Error('Header inspection is limited to files below 256 MiB');const bytes=new Uint8Array(await file.slice(0,1024*1024).arrayBuffer());$('inspection').textContent=JSON.stringify({file:file.name,totalBytes:file.size,...inspectWindowsBinary(bytes)},null,2);}catch(error){$('inspection').textContent=error.message;}});
const caps=result.capabilities;
if(!caps.available){$('status').textContent='Optional backend unavailable: '+caps.missing.join('; ');$('start').disabled=true;}
else $('status').textContent='Browser capabilities available. Starting the emulator explicitly loads the optional, pinned runtime.';
window.addEventListener('pagehide',()=>adapter?.dispose());
