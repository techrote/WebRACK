// The OS/browser owns UAC streaming. Web Serial and WebHID carry no PCM here.
export function hardwareCapabilities(nav=globalThis.navigator,scope=globalThis){
  return {secureContext:scope.isSecureContext===true,serial:!!nav?.serial?.requestPort,hid:!!nav?.hid?.requestDevice,midi:typeof nav?.requestMIDIAccess==="function",audioCapture:!!nav?.mediaDevices?.getUserMedia,audioOutputChooser:!!nav?.mediaDevices?.selectAudioOutput,audioContextSink:typeof scope.AudioContext?.prototype?.setSinkId==="function",mediaElementSink:typeof scope.HTMLMediaElement?.prototype?.setSinkId==="function"};
}

function withDeadline(promise,timeoutMs,label){
  let timer;
  return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error(label+" timed out")),timeoutMs);
  })]).finally(()=>clearTimeout(timer));
}

export class BrowserAudioDevices {
  constructor({mediaDevices=globalThis.navigator?.mediaDevices,getAudioContext=()=>null,onChange=()=>{},onAudioSource=null,createAudioElement=()=>document.createElement("audio"),routeTimeoutMs=5000,permissionTimeoutMs=30000,deviceTimeoutMs=5000}={}){
    if(!Number.isInteger(routeTimeoutMs)||routeTimeoutMs<10||routeTimeoutMs>30000)throw Error("Invalid audio routing deadline");
    if(!Number.isInteger(permissionTimeoutMs)||permissionTimeoutMs<10||permissionTimeoutMs>120000)throw Error("Invalid audio permission deadline");
    if(!Number.isInteger(deviceTimeoutMs)||deviceTimeoutMs<10||deviceTimeoutMs>30000)throw Error("Invalid audio device deadline");
    this.routeTimeoutMs=routeTimeoutMs;this.permissionTimeoutMs=permissionTimeoutMs;this.deviceTimeoutMs=deviceTimeoutMs;this.pendingCaptureAbort=null;this.outputGeneration=0;this.destroyed=false;
    this.mediaDevices=mediaDevices;this.getAudioContext=getAudioContext;this.onChange=onChange;this.onAudioSource=onAudioSource;this.stream=null;this.source=null;this.monitor=null;this.generation=0;this.inputSettings=null;this.inputLabel="";this.outputLabel="Default browser output";this.captureContext=null;this.captureRecord=null;this.routedExternally=false;
    this.contextStateChanged=()=>{if(this.captureContext&&this.captureContext.state!=="running"){this.generation++;this.outputGeneration++;this.releaseCurrent();this.onChange({status:"disconnected",reason:"Rack audio context stopped"});}};
    this.createAudioElement=createAudioElement;this.sendGeneration=0;this.sendSource=null;this.sendGain=null;this.sendDestination=null;this.sendElement=null;this.sendContext=null;
    this.sendContextChanged=()=>{if(this.sendContext&&this.sendContext.state!=="running"){this.detachSend();this.onChange({status:"send-disconnected",reason:"Rack audio context stopped"});}};
  }
  async list(){
    if(!this.mediaDevices?.enumerateDevices)throw Error("Audio device enumeration unavailable");
    return (await withDeadline(this.mediaDevices.enumerateDevices(),this.deviceTimeoutMs,"Audio device enumeration")).filter(d=>d.kind==="audioinput"||d.kind==="audiooutput").map(d=>({deviceId:d.deviceId,kind:d.kind,label:d.label||"Unlabelled device (permission required)",groupId:d.groupId}));
  }
  async capture(deviceId){
    if(this.destroyed)throw Error("Audio device manager destroyed");
    const ctx=this.getAudioContext();if(!ctx||ctx.state!=="running")throw Error("Start the rack audio engine before connecting an audio input");
    if(!this.mediaDevices?.getUserMedia)throw Error("Audio capture unavailable");
    this.pendingCaptureAbort?.();
    const generation=++this.generation;
    const constraints={channelCount:{ideal:2},sampleRate:{ideal:48000},echoCancellation:false,noiseSuppression:false,autoGainControl:false};
    if(deviceId)constraints.deviceId={exact:deviceId};
    const requested=this.mediaDevices.getUserMedia({audio:constraints,video:false});
    let aborted=false,abort;
    const cancellation=new Promise((_,reject)=>{abort=()=>reject(Error("Audio input selection cancelled"));});
    this.pendingCaptureAbort=abort;
    // An uncancellable browser permission prompt must not hold the app forever.
    // A stream produced after cancellation/timeout is immediately retired.
    Promise.resolve(requested).then(late=>{
      if(aborted||generation!==this.generation||ctx.state!=="running"||this.getAudioContext()!==ctx)
        for(const track of late.getTracks())track.stop();
    }).catch(()=>{});
    let stream;
    try{stream=await Promise.race([withDeadline(requested,this.permissionTimeoutMs,"Audio input permission"),cancellation]);}
    catch(error){aborted=true;throw error;}
    finally{if(this.pendingCaptureAbort===abort)this.pendingCaptureAbort=null;}
    if(generation!==this.generation||ctx.state!=="running"||this.getAudioContext()!==ctx){for(const track of stream.getTracks())track.stop();throw Error("Audio input request cancelled or rack context stopped");}
    this.releaseCurrent();
    let record;
    try{
      const track=stream.getAudioTracks()[0];if(!track)throw Error("No audio track returned");
      this.stream=stream;this.inputSettings=track.getSettings();this.inputLabel=track.label||"Selected audio input";
      this.source=ctx.createMediaStreamSource(stream);this.monitor=ctx.createGain();this.monitor.gain.value=0;this.captureContext=ctx;
      record={id:generation,stream,source:this.source,monitor:this.monitor,context:ctx,settings:this.inputSettings,label:this.inputLabel,routingRequested:!!this.onAudioSource,routedExternally:false,released:false,ready:false,cancelRoute:null};this.captureRecord=record;
      this.source.connect(this.monitor);
      ctx.addEventListener?.("statechange",this.contextStateChanged);
      track.addEventListener("ended",()=>{if(this.captureRecord===record){this.releaseCurrent();this.onChange({status:"disconnected",reason:"Audio input ended"});}},{once:true});
      // Graph preparation can be asynchronous. Keep the monitor disconnected until
      // ownership is accepted; a Promise must never trigger the direct fallback.
      if(record.routingRequested){
        const routing=Promise.resolve(this.onAudioSource({source:record.monitor,context:ctx,settings:record.settings,label:record.label,captureId:record.id}));
        // A graph callback may never settle. Do not keep a capture in a pending
        // state indefinitely; late acceptance is detached by capture identity.
        routing.then(accepted=>{if(record.released&&accepted===true)this.notifyAudioRelease(record);}).catch(()=>{});
        const cancelled=new Promise((_,reject)=>{
          record.cancelRoute=()=>reject(Error("Audio input routing cancelled or rack context stopped"));
        });
        record.routedExternally=(await Promise.race([
          withDeadline(routing,this.routeTimeoutMs,"Rack audio routing"),cancelled
        ]))===true;
      }else record.routedExternally=false;
      if(generation!==this.generation||this.captureRecord!==record||ctx.state!=="running"||this.getAudioContext()!==ctx){
        // A late accepted route needs another idempotent cleanup after its promise
        // settles. captureId lets the rack avoid removing a newer capture route.
        // Late graph acceptance has its own guarded release continuation.
        throw Error("Audio input routing cancelled or rack context stopped");
      }
      this.routedExternally=record.routedExternally;
      if(record.routingRequested&&!record.routedExternally)throw Error("Rack rejected audio input routing; direct monitoring is disabled");
      if(!record.routedExternally)record.monitor.connect(ctx.destination);
      record.ready=true;
      this.onChange({status:"capturing-muted",label:this.inputLabel,settings:this.inputSettings,source:this.source,level:0});
      return this.inputSettings;
    }catch(error){if(record){if(this.captureRecord===record)this.releaseCurrent();else this.releaseCapture(record);}else if(this.stream===stream)this.releaseCurrent();else for(const track of stream.getTracks())track.stop();throw error;}
  }
  monitorLevel(value){
    if(!this.monitor||!this.captureRecord?.ready||!Number.isFinite(value)||value<0||value>0.5)throw Error("Invalid monitor gain or audio input is not ready");
    const ctx=this.getAudioContext();if(!ctx||ctx!==this.captureRecord.context||ctx.state!=="running"){this.disconnect();throw Error("Rack audio context stopped or replaced");}
    this.monitor.gain.setTargetAtTime(value,ctx.currentTime,0.02);
    this.onChange({status:value?"monitoring":"capturing-muted",label:this.inputLabel,settings:this.inputSettings,level:value});
  }
  async chooseOutput(){
    if(this.destroyed)throw Error("Audio device manager destroyed");
    const generation=++this.outputGeneration,ctx=this.getAudioContext();if(!ctx||ctx.state!=="running")throw Error("Start rack audio before selecting its output");
    if(typeof ctx.setSinkId!=="function")throw Error("This browser cannot select an AudioContext output; choose the output in system settings");
    if(!this.mediaDevices?.selectAudioOutput)throw Error("This browser does not expose an output chooser; use an authorised output from the device list");
    const device=await withDeadline(this.mediaDevices.selectAudioOutput(),this.permissionTimeoutMs,"Audio output permission");
    if(generation!==this.outputGeneration||this.getAudioContext()!==ctx||ctx.state!=="running")throw Error("Audio output request cancelled");
    await withDeadline(ctx.setSinkId(device.deviceId),this.deviceTimeoutMs,"Audio output selection");
    if(generation!==this.outputGeneration||this.getAudioContext()!==ctx||ctx.state!=="running")throw Error("Audio output request cancelled");
    this.outputLabel=device.label||"Selected output";
    this.onChange({status:"output-selected",label:this.outputLabel});return device;
  }
  async setOutput(deviceId){
    if(this.destroyed)throw Error("Audio device manager destroyed");
    const generation=++this.outputGeneration,ctx=this.getAudioContext();if(!ctx||typeof ctx.setSinkId!=="function")throw Error("AudioContext output selection unavailable");
    const allowed=await this.list();if(deviceId!==""&&!allowed.some(d=>d.kind==="audiooutput"&&d.deviceId===deviceId))throw Error("Select an authorised audio output");
    if(generation!==this.outputGeneration||this.getAudioContext()!==ctx||ctx.state!=="running")throw Error("Audio output request cancelled");
    await withDeadline(ctx.setSinkId(deviceId),this.deviceTimeoutMs,"Audio output selection");
    if(generation!==this.outputGeneration||this.getAudioContext()!==ctx||ctx.state!=="running")throw Error("Audio output request cancelled");
    this.outputLabel=allowed.find(d=>d.deviceId===deviceId)?.label||"Default output";this.onChange({status:"output-selected",label:this.outputLabel});
  }
  async attachSend(source,{deviceId}={}){
    if(this.destroyed)throw Error("Audio device manager destroyed");
    const ctx=this.getAudioContext();
    if(!source||source.context!==ctx||!ctx||ctx.state!=="running")throw Error("Select an active rack send tap from this audio context");
    if(typeof deviceId!=="string"||!deviceId)throw Error("Select an explicit hardware playback endpoint for the send");
    this.detachSend();const generation=this.sendGeneration;
    const devices=await this.list();
    if(generation!==this.sendGeneration||ctx.state!=="running"||this.getAudioContext()!==ctx)throw Error("Hardware send request cancelled");
    const endpoint=devices.find(d=>d.kind==="audiooutput"&&d.deviceId===deviceId);
    if(!endpoint)throw Error("Hardware send endpoint is not authorised");
    const element=this.createAudioElement();
    if(typeof element.setSinkId!=="function")throw Error("This browser cannot route a separate hardware send");
    const gain=ctx.createGain(),destination=ctx.createMediaStreamDestination();gain.gain.value=0;
    this.sendSource=source;this.sendGain=gain;this.sendDestination=destination;this.sendElement=element;this.sendContext=ctx;
    source.connect(gain);gain.connect(destination);element.srcObject=destination.stream;
    ctx.addEventListener?.("statechange",this.sendContextChanged);
    try{
      await withDeadline(element.setSinkId(deviceId),this.deviceTimeoutMs,"Hardware send output selection");
      if(generation!==this.sendGeneration||ctx.state!=="running")throw Error("Hardware send request cancelled");
      await withDeadline(element.play(),this.deviceTimeoutMs,"Hardware send playback");
      if(generation!==this.sendGeneration||ctx.state!=="running")throw Error("Hardware send request cancelled");
      this.onChange({status:"sending-muted",label:endpoint.label,latency:"unmeasured",clockReconciliation:"browser/OS owned",level:0});return {deviceId,label:endpoint.label,gain:0,latencyFrames:null};
    }catch(error){if(generation===this.sendGeneration)this.detachSend();else{element.pause();element.srcObject=null;}throw error;}
  }
  sendLevel(value){
    if(!this.sendGain||!Number.isFinite(value)||value<0||value>0.5)throw Error("Invalid send gain or no hardware send");
    this.sendGain.gain.setTargetAtTime(value,this.sendContext.currentTime,0.02);this.onChange({status:value?"sending":"sending-muted",latency:"unmeasured",level:value});
  }
  detachSend(){
    this.sendGeneration++;
    const context=this.sendContext;this.sendContext=null;context?.removeEventListener?.("statechange",this.sendContextChanged);
    if(this.sendGain){try{this.sendGain.gain.value=0;this.sendSource?.disconnect(this.sendGain);}catch{}try{this.sendGain.disconnect();}catch{}}
    try{this.sendElement?.pause();}catch{}if(this.sendElement)this.sendElement.srcObject=null;
    for(const track of this.sendDestination?.stream?.getTracks()||[])track.stop();
    this.sendSource=null;this.sendGain=null;this.sendDestination=null;this.sendElement=null;
    this.onChange({status:"send-disconnected",level:0});
  }
  notifyAudioRelease(record){
    // Cleanup return values are ignored. Awaiting a graph detach while that graph
    // is stopping could await its own disposer; catch asynchronous rejections too.
    try{Promise.resolve(this.onAudioSource?.({source:null,context:record.context,settings:null,label:record.label,captureId:record.id})).catch(()=>{});}catch{}
  }
  releaseCapture(record){
    if(!record||record.released)return;record.released=true;
    record.cancelRoute?.();record.cancelRoute=null;
    if(record.routingRequested||record.routedExternally)this.notifyAudioRelease(record);
    try{record.source.disconnect();}catch{}try{record.monitor.disconnect();}catch{}
    for(const track of record.stream.getTracks())track.stop();
  }
  releaseCurrent(){
    const context=this.captureContext,record=this.captureRecord;this.captureContext=null;this.captureRecord=null;
    context?.removeEventListener?.("statechange",this.contextStateChanged);this.routedExternally=false;
    this.releaseCapture(record);
    // Creation can fail before a record exists; release partially made nodes.
    if(!record){try{this.source?.disconnect();}catch{}try{this.monitor?.disconnect();}catch{}if(this.stream)for(const track of this.stream.getTracks())track.stop();}
    this.stream=null;this.source=null;this.monitor=null;this.inputSettings=null;
  }
  disconnect(){this.pendingCaptureAbort?.();this.pendingCaptureAbort=null;this.generation++;this.outputGeneration++;this.releaseCurrent();this.onChange({status:"disconnected",reason:"Input released"});}
  destroy(){this.destroyed=true;this.disconnect();this.detachSend();}
}
