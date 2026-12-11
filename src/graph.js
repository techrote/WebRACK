// WR-001: portable data, validated and compiled on the control thread.
const param=(label,min,max,step,initial,unit="")=>({label,min,max,step,initial,unit});
const device=(name,description,color,inputs,outputs,params)=>({name,description,color,inputs,outputs,params});
export const catalog=Object.freeze({
  synth:device("VOLT / 01","Polyphonic subtractive voice","#d5a963",[],["out"],{level:param("Level",0,.5,.01,.18),attack:param("Attack",.002,.5,.001,.008,"s"),decay:param("Decay",.03,2,.01,.22,"s"),release:param("Release",.02,2,.01,.18,"s"),wave:param("Wave",0,3,1,2),detune:param("Detune",0,30,.1,7,"ct")}),
  fm:device("PHASE / 02","Two-operator FM voice","#c99bbf",[],["out"],{level:param("Level",0,.5,.01,.14),ratio:param("Ratio",.25,8,.25,2),index:param("Index",0,12,.01,2.4),decay:param("Decay",.03,3,.01,.55,"s")}),
  filter:device("SPECTRA / 03","Resonant low-pass","#7bb5a8",["in"],["out"],{cutoff:param("Cutoff",40,18000,1,2200,"Hz"),q:param("Resonance",.1,16,.1,.8)}),
  delay:device("ECHO / 04","Stereo feedback delay","#ab95c8",["in"],["out"],{time:param("Time",.02,1,.001,.2679,"s"),feedback:param("Feedback",0,.85,.01,.32),mix:param("Wet",0,1,.01,.24)}),
  reverb:device("HALL / 05","Diffuse stereo reverberation","#88a8cb",["in"],["out"],{size:param("Size",.1,1,.01,.55),damping:param("Damping",0,1,.01,.5),mix:param("Wet",0,1,.01,.22)}),
  chorus:device("TIDAL / 06","Stereo modulation","#7cbbb7",["in"],["out"],{rate:param("Rate",.05,5,.01,.8,"Hz"),depth:param("Depth",0,1,.01,.35),mix:param("Wet",0,1,.01,.3)}),
  drive:device("EMBER / 07","Soft saturation","#ca8d67",["in"],["out"],{amount:param("Drive",0,1,.01,.18),mix:param("Wet",0,1,.01,.35)}),
  fx05:device("RELAY / FX05","ESP32-S3 delay algorithm · software execution","#81afb6",["in"],["out"],{left_ms:param("Left time",1,682,1,245,"ms"),right_ms:param("Right time",1,682,1,367,"ms"),feedback:param("Feedback",0,.86,.01,.48),cross_feedback:param("Crossfeed",0,1,.01,.65),wet:param("Wet",0,1,.01,.33),damping:param("Damping",0,.98,.01,.42),input_gain:param("Input",0,1,.01,.8),output_gain:param("Output",0,1,.01,.8),interpolation:param("Interpolation",0,1,1,0)}),
  mixer:device("BUS / 08","Stereo summing and pan","#b4ad8c",["in"],["out"],{level:param("Level",0,1,.01,.8),pan:param("Pan",-1,1,.01,0)}),
  lfo:device("ORBIT / 09","Bipolar modulation oscillator","#a7b987",[],["out"],{rate:param("Rate",.02,20,.01,.3,"Hz"),depth:param("Depth",0,1,.01,.35)}),
  sequencer:device("PULSE / 10","Sixteen-step note and chord source","#d7b46f",[],["notes"],{gate:param("Gate",.1,.95,.01,.65),velocity:param("Velocity",.05,1,.01,.7),transpose:param("Transpose",-24,24,1,0,"st")}),
  master:device("OUTPUT / 11","Master output and metering","#b3c78c",["in"],[],{level:param("Master",0,.8,.01,.3)})
});
export const waves=["sine","triangle","sawtooth","square"];
export const nativeBackends=new Set(["web-audio","audio-worklet"]);
export const signalKinds=new Set(["audio","midi","cv","event","clock","gate","trigger","hardware"]);
export const projectLimits=Object.freeze({nodes:64,edges:256,automation:128,bytes:1000000,opaqueBytes:262144,voicesPerStep:8});
const idOK=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,64}$/.test(x);
const portOK=x=>typeof x==="string"&&/^[a-zA-Z0-9_:.\/-]{1,80}$/.test(x);
const record=x=>!!x&&typeof x==="object"&&!Array.isArray(x);
const finite=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max;
const clone=x=>JSON.parse(JSON.stringify(x));
const own=(x,k)=>Object.hasOwn(x,k);
export function makeNode(id,type){
  if(!idOK(id)||!own(catalog,type))throw Error("Unknown device or invalid id");
  return {id,type,backend:"audio-worklet",enabled:true,collapsed:false,position:{x:80,y:80},params:Object.fromEntries(Object.entries(catalog[type].params).map(([k,v])=>[k,v.initial]))};
}
export const cable=(from,to,kind="audio",output="out",input="in")=>({from,output,to,input,kind});
export const noteHz=n=>440*2**((n-69)/12);
export function nodeSpec(n){
  if(own(catalog,n.type))return catalog[n.type];
  return {name:n.name||n.type,description:n.description||"External device · dependency required",color:n.color||"#93a1ad",inputs:(n.ports?.inputs||[]).map(p=>p.id),outputs:(n.ports?.outputs||[]).map(p=>p.id),params:n.parameterSpecs||{}};
}
export function portSpecs(n,direction){
  if(direction!=="inputs"&&direction!=="outputs")throw Error("Invalid port direction");
  if(!own(catalog,n.type))return n.ports?.[direction]||[];
  const d=catalog[n.type];
  const ports=d[direction].map(id=>({id,kind:n.type==="lfo"?"cv":n.type==="sequencer"?"midi":"audio",channels:n.type==="lfo"?1:n.type==="sequencer"?undefined:2,maxConnections:direction==="inputs"&&(n.type==="master"||n.type==="mixer")?8:1}));
  if(direction==="inputs"){
    if(n.type==="synth"||n.type==="fm")ports.push({id:"notes",kind:"midi",maxConnections:8});
    if(n.type!=="sequencer")for(const id of Object.keys(d.params))if(id!=="wave"&&id!=="interpolation")ports.push({id:"cv:"+id,kind:"cv",channels:1,maxConnections:1});
  }
  return ports;
}
export function defaultProject(){
  const types=[["seq","sequencer"],["s1","synth"],["f1","filter"],["d1","delay"],["fm1","fm"],["r1","reverb"],["mod1","lfo"],["mix","mixer"],["out","master"]];
  const nodes=types.map(([id,type],i)=>({...makeNode(id,type),position:{x:60+(i%3)*320,y:60+Math.floor(i/3)*210}}));
  nodes.find(n=>n.id==="seq").pattern=[48,null,55,60,48,null,58,null,51,null,55,63,46,null,53,null];
  nodes.find(n=>n.id==="fm1").pattern=[[60,67],null,null,null,[58,65],null,null,null,[63,70],null,null,null,[58,65],null,null,null];
  nodes.find(n=>n.id==="fm1").params.level=.09;
  nodes.find(n=>n.id==="mod1").params.depth=.1;
  return {version:2,name:"Copper at midnight",tempo:112,steps:[48,null,55,60,48,null,58,null,51,null,55,63,46,null,53,null],nodes,edges:[cable("seq","s1","midi","notes","notes"),cable("s1","f1"),cable("f1","d1"),cable("d1","mix"),cable("fm1","r1"),cable("r1","mix"),cable("mix","out"),cable("mod1","f1","cv","out","cv:cutoff")],automation:[]};
}
function validatePattern(a,polyphonic=true){
  if(!Array.isArray(a)||a.length!==16)throw Error("A pattern requires sixteen steps");
  for(const n of a){if(n===null)continue;const notes=Array.isArray(n)&&polyphonic?n:[n];if(notes.length<1||notes.length>projectLimits.voicesPerStep||notes.some(x=>!Number.isInteger(x)||x<24||x>96))throw Error("Invalid sequence note/chord");}
}
function validateJSON(value,maxBytes,label){
  let bytes;try{bytes=JSON.stringify(value);}catch{throw Error(label+" must be portable JSON");}
  if(bytes===undefined||new TextEncoder().encode(bytes).byteLength>maxBytes)throw Error(label+" exceeds size limit");
  const visit=(x,depth)=>{
    if(depth>32)throw Error(label+" is too deeply nested");
    if(x===null||typeof x==="string"||typeof x==="boolean")return;
    if(typeof x==="number"){if(!Number.isFinite(x))throw Error(label+" contains non-finite data");return;}
    if(Array.isArray(x)){for(const y of x)visit(y,depth+1);return;}
    if(record(x)){for(const [k,y]of Object.entries(x)){if(k==="__proto__"||k==="constructor"||k==="prototype")throw Error(label+" has an unsafe key");visit(y,depth+1);}return;}
    throw Error(label+" contains non-JSON data");
  };visit(value,0);
}
function validatePorts(n){
  if(!record(n.ports)||!Array.isArray(n.ports.inputs)||!Array.isArray(n.ports.outputs))throw Error("External device requires preserved port descriptions");
  for(const direction of ["inputs","outputs"]){
    if(n.ports[direction].length>32)throw Error("Device port limit");const ids=new Set();
    for(const port of n.ports[direction]){
      if(!record(port)||!portOK(port.id)||ids.has(port.id)||!signalKinds.has(port.kind))throw Error("Invalid external port");
      if(port.kind==="audio"&&(!Number.isInteger(port.channels)||port.channels<1||port.channels>8))throw Error("Invalid audio channel layout");
      if(port.maxConnections!==undefined&&(!Number.isInteger(port.maxConnections)||port.maxConnections<1||port.maxConnections>16))throw Error("Invalid port connection limit");ids.add(port.id);
    }
  }
}
function migrateV1(p){
  if(!record(p)||p.version!==1||!Array.isArray(p.nodes)||!Array.isArray(p.edges))throw Error("Invalid legacy project");
  const nodes=p.nodes.map((n,i)=>{
    if(!record(n)||!own(catalog,n.type)||!record(n.params)||n.backend!=="web-audio")throw Error("Invalid legacy device");
    return {...makeNode(n.id,n.type),backend:n.backend,params:{...makeNode(n.id,n.type).params,...n.params},position:{x:60+i*280,y:100}};
  });return {version:2,name:"Imported foundation rack",tempo:p.tempo,steps:p.steps,nodes,edges:p.edges,automation:[]};
}
export function validateProject(input){
  const p=input?.version===1?migrateV1(input):input;
  if(!record(p)||p.version!==2||!finite(p.tempo,40,220))throw Error("Invalid project version or tempo");
  if(new TextEncoder().encode(JSON.stringify(p)).byteLength>projectLimits.bytes)throw Error('Project exceeds the portable one-megabyte limit');
  if(p.name!==undefined&&(typeof p.name!=="string"||p.name.length>160))throw Error("Invalid project name");validatePattern(p.steps,false);
  if(!Array.isArray(p.nodes)||p.nodes.length<1||p.nodes.length>projectLimits.nodes||!Array.isArray(p.edges)||p.edges.length>projectLimits.edges)throw Error("Graph limits exceeded");
  const byId=new Map(),incoming=new Map(),next=new Map();
  for(const n of p.nodes){
    if(!record(n)||!idOK(n.id)||byId.has(n.id)||!idOK(n.type)||!idOK(n.backend))throw Error("Invalid or duplicate device identity");
    if(n.enabled!==undefined&&typeof n.enabled!=="boolean")throw Error("Invalid device enabled state");
    if(n.collapsed!==undefined&&typeof n.collapsed!=="boolean")throw Error("Invalid device collapsed state");
    if(n.position!==undefined&&(!record(n.position)||!finite(n.position.x,-10000,10000)||!finite(n.position.y,-10000,10000)))throw Error("Invalid device position");
    if(!record(n.params))throw Error("Invalid parameter set");
    if(own(catalog,n.type)){
      const spec=catalog[n.type].params;if(Object.keys(n.params).length!==Object.keys(spec).length)throw Error("Invalid parameter set");
      for(const[k,v]of Object.entries(spec)){const x=n.params[k];if(!own(n.params,k)||!finite(x,v.min,v.max)||(v.step===1&&!Number.isInteger(x)))throw Error("Invalid parameter "+k);}
    }else{validatePorts(n);validateJSON(n.params,32768,"External parameters");if(n.parameterSpecs!==undefined)validateJSON(n.parameterSpecs,32768,"External parameter descriptions");}
    if(n.pattern!==undefined)validatePattern(n.pattern);
    if(n.state!==undefined)validateJSON(n.state,projectLimits.opaqueBytes,"Device state");
    if(n.latencySamples!==undefined&&(!Number.isInteger(n.latencySamples)||n.latencySamples<0||n.latencySamples>480000))throw Error("Invalid device latency");
    if(n.name!==undefined&&(typeof n.name!=="string"||n.name.length>160))throw Error("Invalid device name");
    if(n.description!==undefined&&(typeof n.description!=="string"||n.description.length>1000))throw Error("Invalid device description");
    if(n.color!==undefined&&(typeof n.color!=="string"||!/^#[0-9a-fA-F]{6}$/.test(n.color)))throw Error("Invalid device color");
    byId.set(n.id,n);incoming.set(n.id,0);next.set(n.id,[]);
  }
  if(p.nodes.filter(n=>n.type==="master").length!==1)throw Error("Exactly one master bus required");
  const seen=new Set(),portCounts=new Map();
  for(const e of p.edges){
    if(!record(e)||!signalKinds.has(e.kind)||!byId.has(e.from)||!byId.has(e.to))throw Error("Invalid or dangling cable");
    const source=portSpecs(byId.get(e.from),"outputs").find(x=>x.id===e.output),target=portSpecs(byId.get(e.to),"inputs").find(x=>x.id===e.input);
    if(!source||!target||source.kind!==e.kind||target.kind!==e.kind)throw Error("Incompatible signal or port");
    if(e.kind==="audio"&&source.channels!==target.channels)throw Error("Audio layout needs an explicit channel adapter");
    const key=[e.from,e.output,e.to,e.input,e.kind].join("|");if(seen.has(key))throw Error("Duplicate cable");seen.add(key);
    const targetKey=e.to+"|"+e.input,count=(portCounts.get(targetKey)||0)+1;if(count>(target.maxConnections??1))throw Error("Input connection limit");portCounts.set(targetKey,count);
    incoming.set(e.to,incoming.get(e.to)+1);next.get(e.from).push(e.to);
  }
  const queue=p.nodes.filter(n=>incoming.get(n.id)===0).map(n=>n.id),order=[];
  for(let i=0;i<queue.length;i++){const id=queue[i];order.push(id);for(const to of next.get(id)){incoming.set(to,incoming.get(to)-1);if(incoming.get(to)===0)queue.push(to);}}
  if(order.length!==p.nodes.length)throw Error("Feedback requires an explicit delayed-feedback processor; external cycles are unsupported");
  if(p.automation!==undefined){
    if(!Array.isArray(p.automation)||p.automation.length>projectLimits.automation)throw Error("Automation limit");const lanes=new Set(),targets=new Set();
    for(const a of p.automation){
      const n=byId.get(a?.nodeId),spec=n&&nodeSpec(n).params[a.param],target=a?.nodeId+"|"+a?.param;
      if(!record(a)||!idOK(a.id)||lanes.has(a.id)||targets.has(target)||!spec||!Array.isArray(a.values)||a.values.length!==16||a.values.some(x=>!finite(x,spec.min,spec.max)))throw Error("Invalid or duplicate automation lane");
      if(a.enabled!==undefined&&typeof a.enabled!=="boolean")throw Error("Invalid automation enabled state");
      if(spec.step===1&&a.values.some(x=>!Number.isInteger(x)))throw Error("Invalid discrete automation value");lanes.add(a.id);targets.add(target);
    }
  }return order;
}
export function importProject(text){
  if(typeof text!=="string"||text.length>projectLimits.bytes)throw Error("Project too large");let p=JSON.parse(text);if(p?.version===1)p=migrateV1(p);validateProject(p);
  const nodeFields=["id","type","backend","enabled","collapsed","position","params","pattern","state","ports","parameterSpecs","name","description","color","latencySamples"];
  return {version:2,name:p.name??"Untitled rack",tempo:p.tempo,steps:clone(p.steps),nodes:p.nodes.map(n=>Object.fromEntries(nodeFields.filter(k=>own(n,k)).map(k=>[k,clone(n[k])]))),edges:p.edges.map(e=>({from:e.from,output:e.output,to:e.to,input:e.input,kind:e.kind})),automation:(p.automation||[]).map(a=>({id:a.id,nodeId:a.nodeId,param:a.param,enabled:a.enabled!==false,values:[...a.values]}))};
}
/** The compensation plan is advisory until an adapter executes its delay lines. */
export function compileProject(input){
  const p=input.version===1?importProject(JSON.stringify(input)):input,order=validateProject(p),byId=new Map(p.nodes.map(n=>[n.id,n])),arrival=new Map(),inputLatency=new Map();
  for(const id of order){const routes=p.edges.filter(e=>e.to===id&&e.kind==="audio"),upstream=routes.reduce((m,e)=>Math.max(m,arrival.get(e.from)||0),0);inputLatency.set(id,upstream);arrival.set(id,upstream+(byId.get(id).latencySamples||0));}
  const compensation=p.edges.filter(e=>e.kind==="audio").map(e=>({from:e.from,to:e.to,output:e.output,input:e.input,delaySamples:(inputLatency.get(e.to)||0)-(arrival.get(e.from)||0)}));
  return {version:2,order,nodes:order.map(id=>byId.get(id)),edges:p.edges,compensation,outputLatencySamples:arrival.get(p.nodes.find(n=>n.type==="master").id)||0,unavailable:p.nodes.filter(n=>!nativeBackends.has(n.backend)||!own(catalog,n.type)).map(n=>n.id)};
}
