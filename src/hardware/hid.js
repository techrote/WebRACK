import {validateManifest} from "./manifest.js";

// These are protocol facts inspected in the exact donor sources. No donor code copied.
export const USB_AUDIO_DONOR = "3f659e7c30aada1b6a6c9ab0991878cbc7248a7d";
export const WIDAC_DONOR = "6a33e9d1ed9342c785764fa3cd832cce841260c9";
const effectNames=["Stereo Feedback Delay","Orbit Modulation","ADAA Saturator","Resonant Filter","FDN Reverb","Granular Cloud"];
export const HID_PROFILES=Object.freeze([
  ...effectNames.map((title,i)=>({id:`fx${i+5}`,name:`FX-${String(i+5).padStart(2,"0")} ${title}`,vendorId:0x303a,productId:0x80f5+i,specimen:i+5,statusBytes:40,source:USB_AUDIO_DONOR,kind:"effect"})),
  {id:"widac",name:"WiDAC Source / Sink",vendorId:0x303a,productId:0x82d0,statusBytes:56,source:WIDAC_DONOR,kind:"endpoint"}
]);
const viewOf=data=>data instanceof DataView?data:new DataView(data.buffer,data.byteOffset,data.byteLength);
function bytesOf(report){return report.items?.reduce((n,item)=>n+(item.reportSize||0)*(item.reportCount||0),0)/8;}
function collections(list){return list.flatMap(c=>[c,...collections(c.children||[])]);}

export function validateHidIdentity(device,profile){
  if(device.vendorId!==profile.vendorId||device.productId!==profile.productId)throw Error("Selected device does not match the selected firmware profile");
  const expected=profile.kind==="effect"?[profile.name]:["WiDAC UDP Source","WiDAC UDP Sink"];
  if(!expected.includes(device.productName))throw Error("Unexpected USB product name; device left untouched");
  const vendor=collections(device.collections||[]).filter(c=>c.usagePage===0xff00);
  if(!vendor.some(c=>c.inputReports?.some(r=>r.reportId===2&&bytesOf(r)===profile.statusBytes)))throw Error("USB status descriptor does not match the pinned profile");
  if(profile.kind==="effect"&&!vendor.some(c=>c.featureReports?.some(r=>r.reportId===1&&bytesOf(r)===8)))throw Error("USB control descriptor does not match the pinned profile");
  return true;
}

export function decodeFxStatus(data,expectedSpecimen){
  const v=viewOf(data);
  if(v.byteLength!==40||v.getUint8(0)!==1||v.getUint8(1)<5||v.getUint8(1)>10||v.getUint8(2)>2||(v.getUint8(3)&0xf0))throw Error("Invalid FX status report");
  const specimen=v.getUint8(1);if(expectedSpecimen!==undefined&&specimen!==expectedSpecimen)throw Error("FX status identity disagrees with USB product");
  const names=["playbackFrames","captureFrames","underflowFrames","droppedFrames","invalidBytes","resets","maxCaptureCallbackUs","callbackDeadlineMisses"];
  const result=Object.fromEntries(names.map((name,i)=>[name,v.getUint32(4+i*4,true)]));
  return {...result,version:1,specimen,preset:v.getUint8(2),duplexReady:!!(v.getUint8(3)&1),bypass:!!(v.getUint8(3)&2),muted:!!(v.getUint8(3)&4),primed:!!(v.getUint8(3)&8),queuedFrames:v.getUint16(36,true),queueHighWater:v.getUint16(38,true)};
}

export function encodeFxControl(parameter,value){
  if(parameter==="preset"&&Number.isInteger(value)&&value>=0&&value<=2)return new Uint8Array([1,value,0,0,0,0,0,0]);
  if(parameter==="bypass"&&(value===0||value===1))return new Uint8Array([2,value,0,0,0,0,0,0]);
  // Reset is intentionally not exposed. Disconnecting never sends an arbitrary command.
  throw Error("Unsupported FX command or value");
}

export function decodeWidacStatus(data){
  const v=viewOf(data);
  if(v.byteLength!==56||v.getUint8(0)!==2||![1,2].includes(v.getUint8(1)))throw Error("Invalid WiDAC status report");
  const names=["txUsbFrames","txRingDropped","txSourceUnderflow","txDatagrams","txSendErrors","rxDatagrams","rxBadDatagrams","rxAccepted","rxMissingPackets","rxUsbUnderflow","rxRingDropped","rxSessionResets"];
  return {version:2,role:v.getUint8(1)===1?"source":"sink",sequence:v.getUint16(2,true),...Object.fromEntries(names.map((name,i)=>[name,v.getUint32(4+i*4,true)])),audioRingFrames:v.getUint16(52,true),audioAsrcCorrectionPpm:v.getInt16(54,true)};
}

export function profileManifest(profile){
  const effect=profile.kind==="effect";
  return validateManifest({version:1,deviceId:profile.id,name:profile.name,firmware:`Profile ${profile.source.slice(0,12)} / connected image unverified`,protocol:{id:effect?"usbaudio-fx-hid":"widac-hid",version:effect?1:2},
    ports:[{id:"in",direction:"input",kind:"audio",channels:2,sampleRates:[48000]},{id:"out",direction:"output",kind:"audio",channels:2,sampleRates:[48000]}],
    parameters:effect?[{id:"preset",label:"Preset",min:0,max:2,default:0,control:"select",choices:["Preset 1","Preset 2","Preset 3"]},{id:"bypass",label:"Bypass",min:0,max:1,default:0,control:"toggle"}]:[],
    transports:effect?["hid-control","usb-audio"]:["hid-control","usb-audio","network-audio"],capabilities:{notes:false,presets:effect,state:false,telemetry:true}});
}

export class DonorHidDevice {
  constructor(profile,{hid=globalThis.navigator?.hid,onTelemetry=()=>{},onFault=()=>{},timeoutMs=2500}={}){
    if(!profile||!HID_PROFILES.includes(profile))throw Error("Select a supported HID profile");
    this.profile=profile;this.hid=hid;this.onTelemetry=onTelemetry;this.onFault=onFault;this.timeoutMs=timeoutMs;
    this.device=null;this.manifest=null;this.values={};this.status="disconnected";this.telemetryValue=null;this.lastReportAt=0;this.invalidReports=0;this.pendingWrite=false;this.generation=0;
    this.handleReport=event=>this.receive(event);
    this.handleDisconnect=event=>{if(event.device===this.device){this.status="disconnected";this.rejectReady?.(Error("USB device disconnected"));this.onFault(Error("USB device disconnected"));void this.disconnect();}};
  }
  async connect(){
    if(!this.hid?.requestDevice)throw Error("WebHID unavailable in this browser; use the simulator or USB audio routing");
    if(this.device||["selecting","negotiating"].includes(this.status))throw Error("Device already selected");
    const generation=++this.generation;
    this.status="selecting";
    let device;
    try{
      const selected=await this.hid.requestDevice({filters:[{vendorId:this.profile.vendorId,productId:this.profile.productId,usagePage:0xff00}]});
      if(generation!==this.generation)throw Error("Device selection cancelled");
      if(selected.length!==1)throw Error("Choose one matching device");
      device=selected[0];validateHidIdentity(device,this.profile);
      if(device.opened)throw Error("This HID device is already open in another connection");
    }catch(error){if(generation===this.generation)this.status="disconnected";throw error;}
    this.device=device;
    this.status="negotiating";
    this.hid.addEventListener?.("disconnect",this.handleDisconnect);
    device.addEventListener("inputreport",this.handleReport);
    const ready=new Promise((resolve,reject)=>{this.resolveReady=resolve;this.rejectReady=reject;this.readyTimer=setTimeout(()=>reject(Error("No compatible status report received; controls remain disabled")),this.timeoutMs);});
    // Attach rejection handler before the asynchronous USB open can settle.
    ready.catch(()=>{});
    try{
      await device.open();
      if(generation!==this.generation){if(device.opened)await device.close();throw Error("Device connection cancelled");}
      await ready;
      if(generation!==this.generation)throw Error("Device connection cancelled");
      this.manifest=profileManifest(this.profile);this.status="connected-unqualified";
      if(this.profile.kind==="effect")this.values={preset:this.telemetryValue.preset,bypass:Number(this.telemetryValue.bypass)};
      return this.manifest;
    }catch(error){if(generation===this.generation){this.status="failed";await this.disconnect();}else if(device.opened){try{await device.close();}catch{}}throw error;}
    finally{if(generation===this.generation){clearTimeout(this.readyTimer);this.resolveReady=null;this.rejectReady=null;}}
  }
  receive(event){
    if(event.device!==this.device||event.reportId!==2)return;
    try{
      const report=this.profile.kind==="effect"?decodeFxStatus(event.data,this.profile.specimen):decodeWidacStatus(event.data);
      if(this.profile.kind==="endpoint"&&((this.device.productName==="WiDAC UDP Source")!==(report.role==="source")))throw Error("WiDAC role disagrees with product identity");
      this.telemetryValue=report;this.lastReportAt=Date.now();
      if(this.profile.kind==="effect")this.values={preset:report.preset,bypass:Number(report.bypass)};
      this.resolveReady?.(report);this.onTelemetry({...report,physicalAudio:"UNQUALIFIED",source:"live-device-report",firmwareIdentity:"not authenticated by this protocol"});
    }catch{this.invalidReports++;}
  }
  async setParameter(id,value){
    if(this.status!=="connected-unqualified"||!this.device?.opened)throw Error("Physical device is not connected");
    if(this.profile.kind!=="effect")throw Error("WiDAC firmware exposes telemetry only; its command callback is a no-op");
    if(Date.now()-this.lastReportAt>this.timeoutMs)throw Error("No recent compatible device status; reconnect before sending controls");
    if(this.pendingWrite)throw Error("A device control write is already pending");
    const bytes=encodeFxControl(id,value);this.pendingWrite=true;
    let timer;
    try{
      await Promise.race([this.device.sendFeatureReport(1,bytes),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("HID control write timed out")),this.timeoutMs);})]);
      // Do not pretend write completion acknowledges DSP state. A later input report is authoritative.
      return {sent:true,confirmed:false};
    }catch(error){await this.disconnect();this.onFault(error);throw error;}
    finally{clearTimeout(timer);this.pendingWrite=false;}
  }
  async telemetry(){if(!this.telemetryValue)throw Error("No live telemetry yet");return {...this.telemetryValue,ageMs:Date.now()-this.lastReportAt,invalidReports:this.invalidReports,physicalAudio:"UNQUALIFIED"};}
  async disconnect(){
    this.generation++;
    clearTimeout(this.readyTimer);this.rejectReady?.(Error("USB device disconnected"));this.rejectReady=null;this.resolveReady=null;
    const device=this.device;this.device=null;this.status="disconnected";
    this.hid?.removeEventListener?.("disconnect",this.handleDisconnect);
    device?.removeEventListener("inputreport",this.handleReport);
    if(device?.opened){try{await device.close();}catch{}}
  }
}
