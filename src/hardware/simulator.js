import {BoundedLineDecoder} from "./protocol.js";
import {SIMULATED_MANIFEST,validateManifest,validateParameter,validateState,CONTROL_PROTOCOL} from "./manifest.js";

/** Deterministic protocol fixture. It does not synthesize or claim physical PCM. */
export class SimulatedTransport {
  constructor({manifest=SIMULATED_MANIFEST,chunkSize=17}={}) {
    this.manifest=validateManifest(manifest);this.chunkSize=chunkSize;this.closed=true;
    this.values=Object.fromEntries(this.manifest.parameters.map(p=>[p.id,p.default]));
    this.onData=()=>{};this.onClose=()=>{};this.notes=new Set();this.requests=0;this.generation=0;
    this.parser=new BoundedLineDecoder({onLine:line=>this.handle(line)});
  }
  async open(){this.closed=false;this.generation++;this.parser.reset();}
  async write(bytes){if(this.closed)throw Error("Simulated device disconnected");this.parser.feed(bytes);}
  handle(line){
    const request=JSON.parse(line);this.requests++;
    const response={version:1,id:request.id,ok:true};
    try {
      switch(request.type){
        case "hello":response.payload={protocol:CONTROL_PROTOCOL,version:1};break;
        case "manifest/get":response.payload=this.manifest;break;
        case "state/get":response.payload={...this.values};break;
        case "state/set":this.values=validateState(this.manifest,request.payload);response.payload={accepted:true};break;
        case "parameter/set":{
          const {id,value}=request.payload;validateParameter(this.manifest,id,value);this.values[id]=value;response.payload={id,value};break;
        }
        case "note":{
          const {note,velocity,on}=request.payload;
          if(!Number.isInteger(note)||note<0||note>127||!Number.isInteger(velocity)||velocity<0||velocity>127)throw Error("Invalid note");
          if(on&&velocity)this.notes.add(note);else this.notes.delete(note);response.payload={accepted:true};break;
        }
        case "telemetry/get":response.payload={simulated:true,source:"deterministic-protocol-fixture",requests:this.requests,activeNotes:this.notes.size,declaredLatencyFrames:256,physicalAudio:"NOT-RUN",pcmTransport:"not connected"};break;
        default:throw Error("Unsupported command");
      }
    }catch(error){response.ok=false;response.error=error.message;}
    const bytes=new TextEncoder().encode(JSON.stringify(response)+"\n"),generation=this.generation;
    queueMicrotask(()=>{if(this.closed||generation!==this.generation)return;for(let i=0;i<bytes.length;i+=this.chunkSize)this.onData(bytes.slice(i,i+this.chunkSize));});
  }
  async close(){this.closed=true;this.generation++;this.notes.clear();this.parser.reset();}
  unplug(){if(this.closed)return;this.close();this.onClose(Error("Simulated USB unplug"));}
}
