// WR-FOUNDATION-000: pure data model, independent of UI and execution.
const param = (label,min,max,step,initial,unit="") => ({label,min,max,step,initial,unit});
export const catalog = Object.freeze({
  synth:{name:"VOLT / 01",description:"Monophonic oscillator",color:"#b9975e",inputs:[],outputs:["out"],params:{level:param("Level",0,0.5,0.01,0.23),decay:param("Decay",0.02,0.6,0.01,0.16,"s"),wave:param("Wave",0,3,1,1)}},
  filter:{name:"SPECTRA / 02",description:"Resonant low-pass",color:"#74aaa3",inputs:["in"],outputs:["out"],params:{cutoff:param("Cutoff",80,12000,10,1800,"Hz"),q:param("Resonance",0.1,12,0.1,0.9)}},
  delay:{name:"ECHO / 03",description:"Feedback delay",color:"#a78caf",inputs:["in"],outputs:["out"],params:{time:param("Time",0.02,0.8,0.01,0.25,"s"),feedback:param("Feedback",0,0.75,0.01,0.28),mix:param("Wet",0,1,0.01,0.24)}},
  master:{name:"OUTPUT / 04",description:"Summing master bus",color:"#8eb57c",inputs:["in"],outputs:[],params:{level:param("Master",0,0.8,0.01,0.25)}}
});
export const waves=["sine","triangle","sawtooth","square"];
export function makeNode(id,type) {
  if(!Object.hasOwn(catalog,type)) throw Error("Unknown device");
  return {id,type,backend:"web-audio",params:Object.fromEntries(Object.entries(catalog[type].params).map(([k,v])=>[k,v.initial]))};
}
export const cable=(from,to)=>({from,output:"out",to,input:"in",kind:"audio"});
export function defaultProject(){
  return {version:1,tempo:112,steps:[48,null,55,60,48,null,58,null,51,null,55,63,46,null,53,null],
    nodes:[makeNode("s1","synth"),makeNode("f1","filter"),makeNode("d1","delay"),makeNode("out","master")],
    edges:[cable("s1","f1"),cable("f1","d1"),cable("d1","out")]};
}
export function validateProject(p){
  if(!p||p.version!==1||!Number.isFinite(p.tempo)||p.tempo<40||p.tempo>220) throw Error("Invalid project version or tempo");
  if(!Array.isArray(p.steps)||p.steps.length!==16||p.steps.some(n=>n!==null&&(!Number.isInteger(n)||n<24||n>96))) throw Error("Invalid sequence");
  if(!Array.isArray(p.nodes)||p.nodes.length<1||p.nodes.length>32||!Array.isArray(p.edges)||p.edges.length>128) throw Error("Graph limits exceeded");
  const byId=new Map(),incoming=new Map(),next=new Map();
  for(const n of p.nodes){
    if(!n||typeof n.id!=="string"||!/^[a-zA-Z0-9_-]{1,40}$/.test(n.id)||byId.has(n.id)||!Object.hasOwn(catalog,n.type)||n.backend!=="web-audio") throw Error("Invalid or duplicate node / unavailable backend");
    const spec=catalog[n.type].params;
    if(!n.params||typeof n.params!=="object"||Array.isArray(n.params)||Object.keys(n.params).length!==Object.keys(spec).length) throw Error("Invalid parameter set");
    for(const [k,v] of Object.entries(spec)){
      const x=n.params[k];
      if(!Object.hasOwn(n.params,k)||!Number.isFinite(x)||x<v.min||x>v.max||(k==="wave"&&!Number.isInteger(x))) throw Error("Invalid parameter "+k);
    }
    byId.set(n.id,n);incoming.set(n.id,0);next.set(n.id,[]);
  }
  if(p.nodes.filter(n=>n.type==="master").length!==1) throw Error("Exactly one master bus required");
  const seen=new Set();
  for(const e of p.edges){
    if(!e||e.kind!=="audio"||!byId.has(e.from)||!byId.has(e.to)||!catalog[byId.get(e.from).type].outputs.includes(e.output)||!catalog[byId.get(e.to).type].inputs.includes(e.input)) throw Error("Invalid audio cable");
    const key=e.from+":"+e.output+">"+e.to+":"+e.input;
    if(seen.has(key)) throw Error("Duplicate cable");seen.add(key);
    const count=incoming.get(e.to)+1;
    if(count>(byId.get(e.to).type==="master"?8:1)) throw Error("Input connection limit");
    incoming.set(e.to,count);next.get(e.from).push(e.to);
  }
  const queue=p.nodes.filter(n=>incoming.get(n.id)===0).map(n=>n.id),order=[];
  for(let i=0;i<queue.length;i++){
    const id=queue[i];order.push(id);
    for(const to of next.get(id)){incoming.set(to,incoming.get(to)-1);if(incoming.get(to)===0)queue.push(to);}
  }
  if(order.length!==p.nodes.length) throw Error("Feedback requires a future explicit delayed-feedback node");
  return order;
}
export function importProject(text){
  if(typeof text!=="string"||text.length>1000000) throw Error("Project too large");
  const p=JSON.parse(text);validateProject(p);
  // Canonicalise: discard unknown properties, never execute imported data.
  return {version:1,tempo:p.tempo,steps:[...p.steps],nodes:p.nodes.map(n=>({id:n.id,type:n.type,backend:n.backend,params:Object.fromEntries(Object.keys(catalog[n.type].params).map(k=>[k,n.params[k]]))})),edges:p.edges.map(e=>({from:e.from,to:e.to,output:e.output,input:e.input,kind:e.kind}))};
}
export const noteHz=n=>440*2**((n-69)/12);
