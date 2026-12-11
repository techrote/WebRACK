import {ControlSession} from "./protocol.js";
import {CONTROL_PROTOCOL,validateManifest,validateParameter,validateState} from "./manifest.js";

export class WebSerialTransport {
  constructor(port) {this.port=port;this.reader=null;this.writer=null;this.onData=()=>{};this.onClose=()=>{};this.opened=false;this.opening=false;this.closing=false;this.readTask=null;this.generation=0;}
  static async request(serial=globalThis.navigator?.serial) {
    if (!serial?.requestPort) throw Error("Web Serial unavailable in this browser; the core rack still works");
    // Only the explicit user action invokes the chooser. No getPorts scanning or auto-open.
    const port=await serial.requestPort();
    return new WebSerialTransport(port);
  }
  async open() {
    if(this.opened||this.opening)throw Error("Serial port already open");
    if(this.closing)throw Error("Create a new serial connection after disconnect");
    const generation=++this.generation;this.opening=true;
    try{await this.port.open({baudRate:115200,bufferSize:32768,flowControl:"none"});}
    finally{this.opening=false;}
    if(this.closing||generation!==this.generation){try{await this.port.close();}catch{}throw Error("Serial connection cancelled");}
    this.opened=true; this.writer=this.port.writable.getWriter();
    this.reader=this.port.readable.getReader();
    this.readTask=this.readLoop();
    // Deliberately never calls setSignals: no reset/bootloader manipulation.
  }
  async readLoop() {
    try {
      while(!this.closing) {const {value,done}=await this.reader.read();if(done)break;if(value)this.onData(value);}
      if(!this.closing)this.onClose(Error("Serial device disconnected"));
    }catch(error){if(!this.closing)this.onClose(error);}
    finally{try{this.reader?.releaseLock();}catch{}this.reader=null;}
  }
  async write(bytes) {if(!this.opened||this.closing)throw Error("Serial device is disconnected");await this.writer.write(bytes);}
  async close() {
    if(this.closing)return;
    this.closing=true;this.generation++;
    try{await this.reader?.cancel();}catch{}
    try{await this.writer?.abort();}catch{}
    try{await this.readTask;}catch{}
    try{this.writer?.releaseLock();}catch{}this.writer=null;
    if(this.opened){try{await this.port.close();}catch{}this.opened=false;}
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
