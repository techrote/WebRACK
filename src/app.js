import {catalog,defaultProject,makeNode,cable,validateProject,importProject,waves} from "./graph.js";
import {RackAudio} from "./audio.js";
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
let p=defaultProject(),view="front",engine=null,busy=false;
try{const stored=localStorage.getItem("webrack-v1");if(stored)p=importProject(stored);}catch{}
const status=s=>{$("status").textContent=s;};
function persist(){try{localStorage.setItem("webrack-v1",JSON.stringify(p));}catch{}}
function buttons(){$("play").disabled=busy||!!engine;$("stop").disabled=busy||!engine;}
function displayStep(i){document.querySelectorAll(".step button").forEach((b,j)=>b.classList.toggle("current",i===j));}
async function stop(){if(busy)return false;busy=true;buttons();const old=engine;engine=null;try{if(old)await old.stop();displayStep(-1);return true;}catch(e){status(e.message);return false;}finally{busy=false;buttons();}}
$("play").onclick=async()=>{if(busy||engine)return;busy=true;buttons();const a=new RackAudio(p,displayStep);
  try{await a.start();engine=a;status("Playing · Web Audio reference · "+a.ctx.sampleRate+" Hz");}catch(e){status("Audio start failed: "+e.message);}finally{busy=false;buttons();}};
$("stop").onclick=async()=>{if(await stop())status("Audio stopped.");};
$("tempo").value=p.tempo;
$("tempo").onchange=()=>{const n=Number($("tempo").value);if(Number.isFinite(n)&&n>=40&&n<=220)p.tempo=n;else $("tempo").value=p.tempo;persist();};
function renderSteps(){const root=$("steps");root.replaceChildren();p.steps.forEach((n,i)=>{
  const box=el("div",undefined,"step"),b=el("button",String(i+1).padStart(2,"0"),n===null?"":"on");b.setAttribute("aria-label","Toggle step "+(i+1));b.setAttribute("aria-pressed",String(n!==null));
  const s=el("select");s.setAttribute("aria-label","MIDI note for step "+(i+1));for(let k=24;k<=96;k++){const o=el("option",String(k));o.value=k;s.append(o);}s.value=n??48;s.disabled=n===null;
  b.onclick=()=>{p.steps[i]=p.steps[i]===null?Number(s.value):null;const enabled=p.steps[i]!==null;b.classList.toggle("on",enabled);b.setAttribute("aria-pressed",String(enabled));s.disabled=!enabled;persist();};
  s.onchange=()=>{p.steps[i]=Number(s.value);persist();};box.append(b,s);root.append(box);
});}
function name(id){const n=p.nodes.find(n=>n.id===id);return n?catalog[n.type].name+" · "+id:id;}
async function edit(fn){if(busy){status("Audio transition in progress.");return;}const candidate=structuredClone(p);try{fn(candidate);validateProject(candidate);if(!await stop())return;p=candidate;persist();render();status("Graph updated. Start to audition.");}catch(e){status("Patch rejected: "+e.message);}}
function btn(text,fn){const b=el("button",text);b.onclick=fn;return b;}
function selectNodes(nodes){const s=el("select");for(const n of nodes){const o=el("option",name(n.id));o.value=n.id;s.append(o);}return s;}
function front(root){const rack=el("div",undefined,"rack");
  for(const n of p.nodes){const spec=catalog[n.type],module=el("article",undefined,"module");module.style.setProperty("--device",spec.color);const title=el("div");title.append(el("h3",spec.name),el("small",spec.description+" · "+n.id),el("small","WEB AUDIO"));const controls=el("div",undefined,"controls");
    for(const [k,def] of Object.entries(spec.params)){const label=el("label",def.label,"knob"),val=el("output",k==="wave"?waves[n.params[k]]:n.params[k]+def.unit),input=el("input");input.type="range";input.min=def.min;input.max=def.max;input.step=def.step;input.value=n.params[k];
      input.oninput=()=>{n.params[k]=Number(input.value);val.textContent=k==="wave"?waves[n.params[k]]:n.params[k]+def.unit;engine?.update(n);persist();};label.append(val,input);controls.append(label);}
    const right=el("div");right.append(el("span","LOCAL DSP"));if(n.type!=="master")right.append(el("br"),btn("Remove",()=>edit(q=>{q.nodes=q.nodes.filter(x=>x.id!==n.id);q.edges=q.edges.filter(x=>x.from!==n.id&&x.to!==n.id);})));
    module.append(title,controls,right);rack.append(module);}
  root.append(rack);const add=el("div",undefined,"patchform");for(const type of ["synth","filter","delay"])add.append(btn("+ "+type,()=>edit(q=>{let i=1;while(q.nodes.some(n=>n.id===type+i))i++;q.nodes.push(makeNode(type+i,type));})));root.append(add);}
function rear(root){root.append(el("h2","REAR PATCHBAY / AUDIO"));const form=el("div",undefined,"patchform"),a=selectNodes(p.nodes.filter(n=>catalog[n.type].outputs.length)),b=selectNodes(p.nodes.filter(n=>catalog[n.type].inputs.length));a.setAttribute("aria-label","Cable source");b.setAttribute("aria-label","Cable destination");form.append(a,el("span","OUT → IN"),b,btn("Connect",()=>edit(q=>q.edges.push(cable(a.value,b.value)))));root.append(form);
  for(const [i,e] of p.edges.entries()){const row=el("div",undefined,"patchline");row.append(el("span",name(e.from)+" / OUT → "+name(e.to)+" / IN","cablelabel"),btn("Disconnect",()=>edit(q=>q.edges.splice(i,1))));root.append(row);}
  if(!p.edges.length)root.append(el("p","No cables connected."));root.append(el("p","Fan-out allowed; only the master accepts multiple inputs. Cycles are rejected in this baseline. Internal delay feedback is bounded."));}
function graph(root){const order=validateProject(p);root.append(el("h2","SIGNAL GRAPH / TOPOLOGICAL ORDER"));const nodes=el("div",undefined,"graphnodes");for(const id of order){const n=p.nodes.find(x=>x.id===id),d=el("div",undefined,"graphnode");d.style.setProperty("--device",catalog[n.type].color);d.append(el("strong",name(id)),el("p","web-audio"),el("small",catalog[n.type].description));nodes.append(d);}root.append(nodes);for(const e of p.edges)root.append(el("p",e.from+"."+e.output+" → "+e.to+"."+e.input,"edge"));root.append(el("small","Graph display is read-only; edit cables in the rear patchbay."));}
function render(){const root=$("panel");root.replaceChildren();({front,rear,graph})[view](root);document.querySelectorAll("nav button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.view===view)));}
document.querySelectorAll("nav button").forEach(b=>b.onclick=()=>{view=b.dataset.view;render();});
$("save").onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(p,null,2)],{type:"application/json"})),a=el("a");a.href=url;a.download="webrack-project.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
async function replace(q){if(!await stop())return;p=q;$("tempo").value=p.tempo;renderSteps();render();persist();status("Project loaded. Start to audition.");}
$("reset").onclick=()=>replace(defaultProject());$("load").onclick=()=>$("file").click();$("file").onchange=async()=>{const f=$("file").files[0];if(f)try{if(f.size>1000000)throw Error("Project too large");await replace(importProject(await f.text()));}catch(e){status("Import rejected: "+e.message);}finally{$("file").value="";}};
async function listPorts(){if(!navigator.serial){$("devices").textContent="Web Serial unavailable in this browser/context.";return;}try{const ports=await navigator.serial.getPorts();$("devices").textContent=ports.length?ports.map((port,i)=>"Authorised port "+(i+1)+": "+JSON.stringify(port.getInfo())).join("\n"):"No authorised ports.";}catch(e){$("devices").textContent=e.message;}}
$("serial").onclick=async()=>{if(!navigator.serial){await listPorts();return;}try{await navigator.serial.requestPort();await listPorts();}catch(e){$("devices").textContent=e.message;}};$("ports").onclick=listPorts;
renderSteps();render();buttons();listPorts();
