import {ControlSession} from "./protocol.js";
import {CONTROL_PROTOCOL,validateManifest,validateParameter,validateState} from "./manifest.js";

export const SERIAL_OPERATION_TIMEOUT_MS = 3000;

/** Bound local application waits; Web Serial promises themselves cannot be aborted. */
function deadline(promise, timeoutMs, label) {
  let timer;
  return Promise.race([Promise.resolve(promise), new Promise((_, reject) => {
    timer=setTimeout(()=>reject(Error(label+" timed out")),timeoutMs);
  })]).finally(()=>clearTimeout(timer));
}

export class WebSerialTransport {
  constructor(port,{timeoutMs=SERIAL_OPERATION_TIMEOUT_MS}={}) {
    if(!Number.isInteger(timeoutMs)||timeoutMs<10||timeoutMs>30000)throw Error("Invalid serial operation deadline");
    this.port=port;this.timeoutMs=timeoutMs;this.reader=null;this.writer=null;
    this.onData=()=>{};this.onClose=()=>{};this.opened=false;this.opening=false;
    this.closing=false;this.closePromise=null;this.readTask=null;this.generation=0;this.cleanupErrors=[];
  }
  static async request(serial=globalThis.navigator?.serial) {
    if(!serial?.requestPort)throw Error("Web Serial unavailable in this browser; the core rack still works");
    // Only explicit user activation opens the chooser; never scan ports.
    const port=await serial.requestPort();
    return new WebSerialTransport(port);
  }
  async open() {
    if(this.opened||this.opening)throw Error("Serial port already open");
    if(this.closing)throw Error("Create a new serial connection after disconnect");
    const generation=++this.generation;this.opening=true;
    const opening=Promise.resolve().then(()=>this.port.open({baudRate:115200,bufferSize:32768,flowControl:"none"}));
    try {
      await deadline(opening,this.timeoutMs,"Serial port open");
    }catch(error){
      if(error.message==="Serial port open timed out"){
        this.closing=true;this.generation++;
        // The browser may complete the uncancellable open after the deadline.
        // Retire that exact port then; never acquire its streams or auto-retry.
        void opening.then(()=>this.port.close()).catch(()=>{});
      }
      throw error;
    }finally{this.opening=false;}
    if(this.closing||generation!==this.generation){
      try{await deadline(Promise.resolve().then(()=>this.port.close()),this.timeoutMs,"Cancelled serial port close");}
      catch(error){this.cleanupErrors.push(error.message);}
      throw Error("Serial connection cancelled");
    }
    try{
      this.writer=this.port.writable.getWriter();
      this.reader=this.port.readable.getReader();
      this.opened=true;this.readTask=this.readLoop(this.reader);
    }catch(error){
      try{this.reader?.releaseLock();}catch{}
      try{this.writer?.releaseLock();}catch{}
      this.reader=null;this.writer=null;this.opened=false;
      try{await deadline(Promise.resolve().then(()=>this.port.close()),this.timeoutMs,"Failed serial port close");}
      catch(cleanup){this.cleanupErrors.push(cleanup.message);}
      throw error;
    }
    // Never calls setSignals: no reset/bootloader manipulation.
  }
  async readLoop(reader) {
    try {
      while(!this.closing){
        const {value,done}=await reader.read();
        if(done)break;
        if(value)this.onData(value);
      }
      if(!this.closing)this.onClose(Error("Serial device disconnected"));
    }catch(error){if(!this.closing)this.onClose(error);}
    finally{try{reader.releaseLock();}catch{}if(this.reader===reader)this.reader=null;}
  }
  async write(bytes) {
    if(!this.opened||this.closing||!this.writer)throw Error("Serial device is disconnected");
    try{await deadline(this.writer.write(bytes),this.timeoutMs,"Serial write");}
    catch(error){
      try{this.onClose(error);}catch{}
      void this.close().catch(()=>{});
      throw error;
    }
  }
  async close() {
    if(this.closePromise)return this.closePromise;
    this.closing=true;this.generation++;
    const reader=this.reader,writer=this.writer,readTask=this.readTask,shouldClose=this.opened;
    this.opened=false;
    const safe=async(action,label)=>{
      try{await deadline(Promise.resolve().then(action),this.timeoutMs,label);}
      catch(error){this.cleanupErrors.push(error.message);}
    };
    this.closePromise=(async()=>{
      if(reader)await safe(()=>reader.cancel(),"Serial reader cancel");
      if(writer)await safe(()=>writer.abort(),"Serial writer abort");
      if(readTask)await safe(()=>readTask,"Serial reader loop");
      try{reader?.releaseLock();}catch(error){this.cleanupErrors.push(error.message);}
      try{writer?.releaseLock();}catch(error){this.cleanupErrors.push(error.message);}
      if(this.reader===reader)this.reader=null;
      if(this.writer===writer)this.writer=null;
      if(shouldClose)await safe(()=>this.port.close(),"Serial port close");
    })();
    return this.closePromise;
  }
}

export class ManifestDevice {
  constructor(transport,options={}) {
    this.transport=transport;this.manifest=null;this.values=null;this.status="disconnected";
    this.session=new ControlSession(transport,options);this.simulated=options.simulated===true;
    this.mutationRevision=0;this.valueRevisions=new Map();
  }
  async connect() {
    if(this.session.closed)throw Error("Create a new device session after disconnect");
    this.status="negotiating";
    try {
      await this.transport.open();
      const hello=await this.session.request("hello",{protocol:CONTROL_PROTOCOL,versions:[1]});
      if(!hello||hello.protocol!==CONTROL_PROTOCOL||hello.version!==1)throw Error("Device does not implement WebRACK control v1");
      const manifest=validateManifest(await this.session.request("manifest/get"));
      if(manifest.protocol.id!==CONTROL_PROTOCOL||manifest.protocol.version!==1)throw Error("Manifest protocol disagrees with negotiation");
      this.manifest=manifest;
      this.values=Object.fromEntries(manifest.parameters.map(p=>[p.id,p.default]));
      if(manifest.capabilities.state)this.values=validateState(manifest,await this.session.request("state/get"));
      this.status=this.simulated?"simulated":"connected-unqualified";
      return manifest;
    }catch(error){this.status="failed";await this.session.close();throw error;}
  }
  check(){if(!this.manifest||!["simulated","connected-unqualified"].includes(this.status)||this.session.closed)throw Error("Device is not connected");}
  applyAcknowledged(values,revision){
    // Replies may arrive out of order. Retain the latest acknowledged write per
    // parameter, including overlapping whole-state writes. The map is bounded
    // by the validated manifest; neither telemetry nor HID semantics change.
    for(const [id,value]of Object.entries(values))if(revision>=(this.valueRevisions.get(id)||0)){
      this.valueRevisions.set(id,revision);this.values[id]=value;
    }
  }
  async setParameter(id,value) {
    this.check();validateParameter(this.manifest,id,value);
    const revision=++this.mutationRevision;
    const reply=await this.session.request("parameter/set",{id,value});
    if(!reply||reply.id!==id||reply.value!==value)throw Error("Device did not acknowledge the requested parameter");
    this.applyAcknowledged({[id]:value},revision);return value;
  }
  async note(note,velocity=100,on=true) {
    this.check();if(!this.manifest.capabilities.notes)throw Error("Device does not accept notes");
    if(!Number.isInteger(note)||note<0||note>127||!Number.isInteger(velocity)||velocity<0||velocity>127)throw Error("Invalid MIDI note");
    return this.session.request("note",{note,velocity,on:!!on});
  }
  async getState() {this.check();if(!this.manifest.capabilities.state)throw Error("State transfer unsupported");return validateState(this.manifest,await this.session.request("state/get"));}
  async setState(state) {this.check();if(!this.manifest.capabilities.state)throw Error("State transfer unsupported");const valid=validateState(this.manifest,state),revision=++this.mutationRevision;await this.session.request("state/set",valid);this.applyAcknowledged(valid,revision);return valid;}
  async telemetry() {this.check();if(!this.manifest.capabilities.telemetry)throw Error("Telemetry unsupported");return this.session.request("telemetry/get");}
  async disconnect() {this.status="disconnected";await this.session.close();}
}
