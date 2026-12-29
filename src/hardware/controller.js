import {ManifestDevice,WebSerialTransport} from "./serial.js";
import {SimulatedTransport} from "./simulator.js";
import {DonorHidDevice,HID_PROFILES} from "./hid.js";

export class HardwareController {
  constructor({onChange=()=>{}}={}){this.onChange=onChange;this.device=null;this.status="disconnected";this.manifest=null;this.telemetryValue=null;this.error="";this.mode=null;this.generation=0;}
  snapshot(){return {manifest:this.manifest,status:this.status,mode:this.mode,parameters:{...(this.device?.values||{})},telemetry:this.telemetryValue,error:this.error,audioConnected:false};}
  emit(){this.onChange(this.snapshot());}
  options(generation){return {onTelemetry:data=>{if(this.generation===generation){this.telemetryValue=data;this.emit();}},onFault:error=>{if(this.generation===generation&&this.status!=="disconnected"){this.status="failed";this.error=error.message;this.emit();void this.device?.disconnect().catch(()=>{});}}};}
  ensureDisconnected(){if(this.device||this.status==="connecting")throw Error("Disconnect the current device before selecting another");}
  async connectSimulation(){
    this.ensureDisconnected();const generation=++this.generation;
    const transport=new SimulatedTransport();const device=new ManifestDevice(transport,{...this.options(generation),simulated:true});
    return this.attach(device,"simulation",generation);
  }
  async connectSerial({confirmedFirmware=false,serial}={}){
    this.ensureDisconnected();if(!confirmedFirmware)throw Error("Confirm that the selected firmware implements WebRACK control v1. Existing donors do not");
    const generation=++this.generation;this.status="connecting";this.error="";this.emit();
    try{
      const transport=await WebSerialTransport.request(serial);
      if(generation!==this.generation){await transport.close();return;}
      const device=new ManifestDevice(transport,this.options(generation));return await this.attach(device,"serial",generation);
    }catch(error){if(generation===this.generation){this.status="failed";this.error=error.message;this.emit();}throw error;}
  }
  async connectHid(profileId,{hid}={}){
    this.ensureDisconnected();const profile=HID_PROFILES.find(p=>p.id===profileId);if(!profile)throw Error("Select a known firmware profile");
    const generation=++this.generation;const device=new DonorHidDevice(profile,{...this.options(generation),...(hid?{hid}:{})});
    return this.attach(device,"hid",generation);
  }
  async attach(device,mode,generation){
    this.device=device;this.mode=mode;this.status="connecting";this.error="";this.telemetryValue=null;this.emit();
    try{
      const manifest=await device.connect();
      if(generation!==this.generation){await device.disconnect();return;}
      this.manifest=manifest;this.status=device.status;this.emit();return manifest;
    }catch(error){if(generation===this.generation){this.device=null;this.status="failed";this.error=error.message;this.emit();}throw error;}
  }
  async setParameter(id,value){if(!this.device)throw Error("No device connected");const result=await this.device.setParameter(id,value);this.emit();return result;}
  async telemetry(){if(!this.device)throw Error("No device connected");this.telemetryValue=await this.device.telemetry();this.emit();return this.telemetryValue;}
  async getState(){if(!this.device?.getState)throw Error("This adapter has no state-transfer protocol");return this.device.getState();}
  async setState(state){if(!this.device?.setState)throw Error("This adapter has no state-transfer protocol");const result=await this.device.setState(state);this.emit();return result;}
  simulateUnplug(){if(!(this.device?.transport instanceof SimulatedTransport))throw Error("Unplug simulation requires the simulator");this.device.transport.unplug();}
  async disconnect(){const device=this.device;this.generation++;this.device=null;this.status="disconnected";this.error="";this.emit();await device?.disconnect();}
}

export const createHardwareController=options=>new HardwareController(options);
