import {BRIDGE,BinaryChannel,checkBridge,checkConfiguration} from './binary-protocol.js';
export {inspectWindowsBinary} from './binary-protocol.js';
export const BINARY_CANDIDATE=Object.freeze({
  id:'boxedwine-vst32',architecture:'x86-32',status:'experimental',
  source:'https://github.com/dahlgrenmartin/prometheos-webclap-vstloader',
  commit:'e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82',
  runtimeSha256:'f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4',
  plugins:Object.freeze(['PoCSynth.vst3','PoCSynth.dll','PoCInvert.dll','Dexed.dll'])
});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function binaryCapabilities(scope=globalThis){
  const missing=[];
  if(!scope.isSecureContext)missing.push('Secure context (localhost or HTTPS)');
  if(!scope.crossOriginIsolated)missing.push('Cross-origin isolation (COOP/COEP)');
  if(typeof scope.SharedArrayBuffer!=='function')missing.push('SharedArrayBuffer');
  if(typeof scope.WebAssembly?.Memory!=='function')missing.push('WebAssembly');
  if(typeof scope.AudioWorkletNode!=='function')missing.push('AudioWorklet');
  return {backend:BINARY_CANDIDATE.id,available:missing.length===0,missing,architecture:'x86-32',runtimeInstalled:null};
}

/** Opt-in, same-origin, pinned browser-WASM runtime. No native companion. */
export class EmulatedVST{
  constructor({runtimeUrl='/optional/vstloader/',onStatus=()=>{},bootTimeoutMs=180000,commandTimeoutMs=30000}={}){
    const url=new URL(runtimeUrl,globalThis.location?.href||'http://localhost/');
    if(globalThis.location&&url.origin!==location.origin)throw Error('Binary runtime must share this page’s origin');
    this.runtimeUrl=url.href.endsWith('/')?url.href:url.href+'/';this.onStatus=onStatus;
    this.bootTimeoutMs=Math.max(1000,Math.min(300000,bootTimeoutMs));
    this.commandTimeoutMs=Math.max(100,Math.min(120000,commandTimeoutMs));
    this.frame=null;this.region=null;this.base=0;this.node=null;this.description=null;this.plugin=null;
    this.state='missing';this.stage='runtime';this.pendingCommands=0;this.commands=Promise.resolve();this.epoch=0;this.metrics={};
    this.parameterSeq=0;this.parameterRestore=null;
  }
  status(state,stage,reason=''){
    this.state=state;this.stage=stage;
    this.onStatus({state,stage,backend:BINARY_CANDIDATE.id,reason,metrics:{...this.metrics},architecture:'x86-32'});
  }
  async boot(){
    if(this.frame||this.state==='initializing')throw Error('Emulator already opened');
    const caps=binaryCapabilities();if(!caps.available)throw Error(caps.missing.join('; '));
    const epoch=++this.epoch;this.status('initializing','runtime','Checking optional runtime');
    try{
      const controller=this.bootAbort=new AbortController();
      const receiptTimer=setTimeout(()=>controller.abort(),Math.min(10000,this.bootTimeoutMs));
      let identity;
      try{
        const receipt=await fetch(this.runtimeUrl+'webrack-receipt.json',{cache:'no-store',signal:controller.signal});
        if(!receipt.ok)throw Error('Optional VST runtime is missing. Run research/binary/000INSTALL-VST-RUNTIME.bat or fetch_runtime.py first.');
        identity=await receipt.json();
      }finally{clearTimeout(receiptTimer);if(this.bootAbort===controller)this.bootAbort=null;}
      if(this.epoch!==epoch)throw Error('Emulator boot cancelled');
      if(identity.commit!==BINARY_CANDIDATE.commit||identity.archiveSha256!==BINARY_CANDIDATE.runtimeSha256)throw Error('Optional runtime identity differs from the qualified candidate');
      const query=new URLSearchParams({root:'vstpoc-prefix',overlay:'TinyCore15Wine11.0',app:'vstpoc.zip',p:'vsthost.exe',args:'--bridge',storage:'memory',sound:'false'});
      const frame=document.createElement('iframe');frame.title='Experimental 32-bit Windows plugin emulator';
      frame.style.cssText='width:1px;height:1px;position:fixed;left:-100px;border:0;';
      frame.setAttribute('aria-hidden','true');frame.src=this.runtimeUrl+'boxedwine/boxedwine.html?'+query;
      this.frame=frame;document.body.appendChild(frame);const started=performance.now();
      while(this.epoch===epoch&&performance.now()-started<this.bootTimeoutMs){
        const mod=frame.contentWindow?.Module;
        if(mod?.HEAPU8&&typeof mod._vstbridge_region==='function'){
          const buffer=mod.HEAPU8.buffer,base=mod._vstbridge_region();
          // The exported region exists before Wine initializes its header.
          // Wait for its magic before treating a version mismatch as a fault.
          if(!Number.isInteger(base)||base<0||base%4||base+BRIDGE.regionBytes>buffer.byteLength)throw Error('Invalid emulator memory region');
          const header=new Int32Array(buffer,base,64);
          if((Atomics.load(header,0)>>>0)!==BRIDGE.magic){await pause(100);continue;}
          const region=checkBridge(buffer,base);
          if(Atomics.load(region,8)===1){
            this.region=region;this.buffer=buffer;this.base=base;
            this.metrics.bootMs=performance.now()-started;
            const reply=await this.command(BRIDGE.ops.ping,0);
            if(reply.text!=='pong')throw Error('Unexpected emulator handshake');
            this.status('ready','runtime','32-bit emulator ready');return this;
          }
        }
        await pause(100);
      }
      throw Error(this.epoch===epoch?'Emulator boot timed out':'Emulator boot cancelled');
    }catch(error){if(this.epoch===epoch){this.dispose();this.status('failed','runtime',error.message);}throw error;}
  }
  command(op,channel,payload=''){
    if(!this.region)return Promise.reject(Error('Emulator is not ready'));
    if(this.pendingCommands>=8)return Promise.reject(Error('Emulator control queue is full'));
    this.pendingCommands++;const epoch=this.epoch;
    const run=()=>this.sendCommand(op,channel,payload,epoch);
    const result=this.commands.then(run,run).finally(()=>this.pendingCommands--);
    this.commands=result.catch(()=>{});return result;
  }
  async sendCommand(op,channel,payload,epoch){
    if(epoch!==this.epoch||!this.region)throw Error('Emulator command cancelled');
    const bytes=typeof payload==='string'?new TextEncoder().encode(payload):payload;
    if(!(bytes instanceof Uint8Array)||bytes.length>BRIDGE.controlBytes-32)throw Error('Invalid emulator control payload');
    const words=new Int32Array(this.buffer,this.base+BRIDGE.controlOffset,64);
    const seq=(Atomics.load(words,0)+1)|0;
    const at=this.base+BRIDGE.controlRequest,view=new DataView(this.buffer,at,32);
    view.setUint32(0,seq,true);view.setUint32(4,op,true);view.setUint32(8,channel,true);view.setUint32(12,bytes.length,true);view.setInt32(16,0,true);
    new Uint8Array(this.buffer,at+32,bytes.length).set(bytes);
    Atomics.store(words,0,seq);Atomics.notify(words,0);
    const deadline=performance.now()+this.commandTimeoutMs;
    while(Atomics.load(words,1)!==seq){
      if(this.epoch!==epoch)throw Error('Emulator command cancelled');
      if(performance.now()>deadline){this.dispose();this.status('failed','control','Emulator command timed out; runtime discarded');throw Error('Emulator command timed out');}
      await pause(5);
    }
    const response=this.base+BRIDGE.controlResponse,head=new DataView(this.buffer,response,32);
    const length=head.getUint32(12,true),status=head.getInt32(16,true);
    if(length>BRIDGE.controlBytes-32)throw Error('Malformed emulator response size');
    const data=new Uint8Array(this.buffer,response+32,length).slice();
    const text=new TextDecoder().decode(data);
    if(status!==0)throw Error(text||`Emulator command ${op} failed`);
    return {bytes:data,text};
  }
  async load({plugin='PoCSynth.vst3',sampleRate=48000,blockFrames=256,warmup=true}={}){
    if(!BINARY_CANDIDATE.plugins.includes(plugin))throw Error('This evaluator loads only the four pinned redistributable fixtures');
    if(this.description)throw Error('Unload the current plugin before loading another');
    checkConfiguration({sampleRate,blockFrames,latencyFrames:blockFrames*4});
    this.status('initializing','plugin',`Loading ${plugin} (32-bit Windows binary)`);
    const started=performance.now(),epoch=this.epoch;
    try{
      const reply=await this.command(BRIDGE.ops.load,1,`rate=${sampleRate} block=${blockFrames} warmup=${warmup?1:0} path=C:\\files\\${plugin}`);
      if(this.epoch!==epoch)throw Error('Plugin load cancelled');
      this.description=JSON.parse(reply.text);this.plugin=plugin;this.sampleRate=sampleRate;this.blockFrames=blockFrames;
      this.metrics.loadMs=performance.now()-started;
      if(!Array.isArray(this.description.inPorts)||!Array.isArray(this.description.outPorts)||this.description.outPorts.length<1)throw Error('Invalid plugin ports');
      if(this.description.inPorts.length>BRIDGE.maxPorts||this.description.outPorts.length>BRIDGE.maxPorts)throw Error('Unsupported plugin port count');
      this.channel=new BinaryChannel(this.buffer,this.base,1);
      this.status('ready','plugin',`${this.description.name} instantiated`);return this.description;
    }catch(error){if(this.epoch===epoch)this.status('failed','plugin',error.message);throw error;}
  }
  async createAudioNode(ctx,{latencyFrames=2048,tempo=112,sequence=false}={}){
    if(!this.description)throw Error('Load a plugin first');if(this.node)throw Error('Plugin already streaming');
    if(ctx.sampleRate!==this.sampleRate)throw Error('Plugin and AudioContext sample rates must match');
    checkConfiguration({sampleRate:ctx.sampleRate,blockFrames:this.blockFrames,latencyFrames});
    const epoch=this.epoch,description=this.description;
    await ctx.audioWorklet.addModule(new URL('./binary-worklet.js',import.meta.url));
    if(this.epoch!==epoch||this.description!==description)throw Error('Plugin stream creation cancelled');
    if(this.node)throw Error('Plugin already streaming');
    const node=new AudioWorkletNode(ctx,'webrack-emulated-vst',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2],
      processorOptions:{buffer:this.buffer,base:this.base,channel:1,blockFrames:this.blockFrames,latencyFrames,inputPorts:this.description.inPorts.length,tempo,sequence}});
    this.node=node;this.metrics.bufferingFrames=latencyFrames;this.metrics.pluginLatencyFrames=this.description.latency||0;
    const fault=reason=>{
      if(this.epoch!==epoch||this.node!==node)return;
      try{node.port.postMessage({type:'stop'});node.disconnect();node.port.close();}catch{}
      this.rejectParameterRestore(reason);
      this.node=null;this.status('failed','streaming',reason);
    };
    node.port.onmessage=({data:m})=>{
      if(this.epoch!==epoch||this.node!==node)return;
      if(m.type==='stats'){this.metrics.stream=m;this.status('active','streaming',`${description.name} is processing`);}
      if(m.type==='fault')fault(m.reason);
      if(m.type==='parameters-restored'&&this.parameterRestore?.id===m.id){
        const pending=this.parameterRestore;this.parameterRestore=null;clearTimeout(pending.timer);
        if(m.error)pending.reject(Error(m.error));else pending.resolve({parameters:m.count});
      }
    };
    node.onprocessorerror=()=>fault('AudioWorklet stopped');
    this.status('active','streaming','Guest output is buffered before playback');return node;
  }
  eventTiming(timing){
    if(timing?.when===undefined)return {};
    const frame=Math.round(timing.when*this.sampleRate);
    if(!Number.isFinite(timing.when)||timing.when<0||!Number.isSafeInteger(frame))throw Error('Event time must be an absolute AudioContext time in seconds');
    return {contextFrame:frame};
  }
  note(note,on,velocity=90,timing){if(!this.node)throw Error('Stream is not active');this.node.port.postMessage({type:'note',note,on,velocity,...this.eventTiming(timing)});}
  parameter(index,value,timing){if(!this.node)throw Error('Stream is not active');this.node.port.postMessage({type:'param',index,value,...this.eventTiming(timing)});}
  cancelEvents(){this.rejectParameterRestore('Pending events cancelled');this.node?.port.postMessage({type:'cancel-events'});}
  allNotesOff(){this.rejectParameterRestore('All notes stopped');this.node?.port.postMessage({type:'all-notes-off'});}
  restoreParameters(values){
    if(!this.node)return Promise.reject(Error('Stream is not active'));
    if(this.parameterRestore)return Promise.reject(Error('A parameter restore is already pending'));
    if(!Array.isArray(values)||values.length<1||values.length>256||values.some(v=>!Number.isFinite(v)||v<0||v>1))return Promise.reject(Error('Expected 1–256 normalized parameter values'));
    const id=++this.parameterSeq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.dispose();this.status('failed','control','Parameter restore timed out; runtime discarded');},5000);
      this.parameterRestore={id,resolve,reject,timer};this.node.port.postMessage({type:'parameters',id,values});
    });
  }
  rejectParameterRestore(reason){
    if(!this.parameterRestore)return;
    const pending=this.parameterRestore;this.parameterRestore=null;clearTimeout(pending.timer);pending.reject(Error(reason));
  }
  async describe(){const reply=await this.command(BRIDGE.ops.describe,1);return JSON.parse(reply.text);}
  async getState(){return (await this.command(BRIDGE.ops.getState,1)).bytes;}
  async setState(bytes){if(!(bytes instanceof Uint8Array))throw Error('Plugin state must be bytes');await this.command(BRIDGE.ops.setState,1,bytes);}
  async unload(){
    const epoch=this.epoch;
    this.rejectParameterRestore('Plugin unloaded');
    if(this.node){this.node.port.postMessage({type:'stop'});this.node.disconnect();this.node.port.close();this.node=null;}
    if(this.description)await this.command(BRIDGE.ops.unload,1);
    if(this.epoch!==epoch)return;
    this.description=null;this.plugin=null;this.status('ready','runtime','Plugin unloaded');
  }
  dispose(){
    this.epoch++;
    this.rejectParameterRestore('Emulator disposed');
    this.bootAbort?.abort();this.bootAbort=null;
    if(this.node){try{this.node.port.postMessage({type:'stop'});this.node.disconnect();this.node.port.close();}catch{}this.node=null;}
    this.frame?.remove();this.frame=null;this.region=null;this.description=null;this.plugin=null;
    this.buffer=null;this.channel=null;
    this.status('disabled','runtime','Emulator disposed');
  }
}
