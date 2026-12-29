import {validateManifest,validateParameter} from "../hardware/manifest.js";

/** Portable description only. Creating/importing a node never opens hardware. */
export function hardwareRackNode(snapshot,{id,position={x:80,y:80}}={}){
  if(!snapshot?.manifest)throw Error("A negotiated or simulated device manifest is required");
  const manifest=validateManifest(snapshot.manifest),simulation=snapshot.mode==="simulation";
  const params={},parameterSpecs={};
  for(const p of manifest.parameters){
    const value=snapshot.parameters?.[p.id]??p.default;validateParameter(manifest,p.id,value);params[p.id]=value;
    parameterSpecs[p.id]={label:p.label,min:p.min,max:p.max,step:p.step||(p.control==="range"?(p.max-p.min)/100:1),initial:p.default,unit:p.unit||"",control:p.control,...(p.choices?{choices:[...p.choices]}:{})};
  }
  const ports={inputs:[],outputs:[]};
  for(const p of manifest.ports){
    if(p.kind==="audio"&&p.channels>8)throw Error("This rack supports at most eight described audio channels per port");
    ports[p.direction==="input"?"inputs":"outputs"].push({id:p.id,kind:p.kind,channels:p.channels,maxConnections:1});
  }
  return {id:id||("hw_"+manifest.deviceId).slice(0,64),type:"hardware",backend:simulation?"simulated-hardware":"esp32s3",
    name:manifest.name,description:simulation?"Control simulator · no physical audio":"Physical control profile · audio routing is separate",color:"#bd9869",
    enabled:true,collapsed:false,position:{...position},params,parameterSpecs,ports,
    latencySamples:manifest.latencyFrames||0,state:{manifest,lastObservedStatus:snapshot.status,mode:snapshot.mode,physicalAudioQualified:false}};
}

export function audioInputRackNode({id="audio_input",name="Physical audio return",position={x:80,y:80}}={}){
  return {id,type:"audio-input",backend:"usb-audio",name,description:"Selected browser audio input · attach explicitly each session",color:"#7eb2b0",
    enabled:true,collapsed:false,position:{...position},params:{level:0},
    parameterSpecs:{level:{label:"Input level",min:0,max:.5,step:.01,initial:0,unit:"",control:"range"}},
    ports:{inputs:[],outputs:[{id:"out",kind:"audio",channels:2,maxConnections:1}]},state:{requiresPermission:true}};
}

export function pluginRackNode({id="vst_test",format="vst3",name="Windows test instrument",parameters=[],state={},position={x:80,y:80},latencySamples=2048}={}){
  if(!["vst2","vst3"].includes(format))throw Error("Supported experiment formats are VST2 and VST3");
  const params={},parameterSpecs={};
  for(const p of parameters){
    if(!/^[a-zA-Z0-9_-]{1,64}$/.test(p.id)||Object.hasOwn(params,p.id)||!Number.isFinite(p.value)||p.value<0||p.value>1)throw Error("Invalid normalized plugin parameter");
    params[p.id]=p.value;parameterSpecs[p.id]={label:String(p.name||p.id).slice(0,128),min:0,max:1,step:.001,initial:p.value,unit:"",control:"range"};
  }
  return {id,type:format,backend:"boxedwine",name,description:"Windows 32-bit VST experiment · buffered guest DSP",color:"#af95c6",enabled:true,collapsed:false,
    position:{...position},params,parameterSpecs,ports:{inputs:[{id:"notes",kind:"midi",maxConnections:1}],outputs:[{id:"out",kind:"audio",channels:2,maxConnections:1}]},latencySamples,
    state:{...state,architecture:"x86-32",requiresExplicitStart:true}};
}
