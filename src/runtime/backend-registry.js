// Control-plane lifecycle. No methods in this file run inside an audio callback.
import {catalog,nativeBackends} from "../graph.js";

export function resolveNodeExecution(node,{worklet=true,reference=false,attached=new Map()}={}){
  if(node.enabled===false)return {state:"disabled",backend:node.backend,reason:"Disabled in this project"};
  const active=attached.get(node.id);
  if(active)return {...active,backend:node.backend};
  if(!Object.hasOwn(catalog,node.type)||!nativeBackends.has(node.backend))
    return {state:"missing",backend:node.backend,reason:"Dependency not attached; settings and cables are preserved"};
  if(worklet)return {state:"ready",backend:"audio-worklet",reason:"Local browser processor"};
  if(reference)return {state:"fallback",backend:"web-audio",requestedBackend:node.backend,reason:"Explicit Web Audio reference mode"};
  return {state:"failed",backend:node.backend,reason:"No executable browser audio backend"};
}

/** Generation-fenced async adapters: late starts cannot resurrect a stopped device. */
export class BackendSession{
  constructor({onState=()=>{},timeoutMs=30000}={}){
    this.onState=onState;this.timeoutMs=timeoutMs;this.state="idle";this.generation=0;this.handle=null;this.abort=null;
  }
  setState(state,reason=""){this.state=state;this.reason=reason;this.onState({state,reason,generation:this.generation});}
  async start(factory,{simulation=false}={}){
    if(this.state==="initializing"||this.handle)throw Error("Backend session already started");
    if(typeof factory!=="function")throw Error("Backend factory required");
    const generation=++this.generation,controller=this.abort=new AbortController();
    this.setState("initializing");let timer;
    const work=Promise.resolve().then(()=>factory({signal:controller.signal,generation}));
    // Dispose any result which arrives after timeout, stop or replacement.
    work.then(handle=>{if(generation!==this.generation||controller.signal.aborted)Promise.resolve(handle?.dispose?.()).catch(()=>{});},()=>{});
    try{
      const handle=await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Backend initialization timed out")),this.timeoutMs);}),new Promise((_,reject)=>controller.signal.addEventListener("abort",()=>reject(Error("Backend initialization cancelled")),{once:true}))]);
      if(generation!==this.generation||controller.signal.aborted)return null;
      if(!handle||typeof handle.dispose!=="function")throw Error("Adapter must provide disposal");
      this.handle=handle;this.setState(simulation?"simulated":"active");return handle;
    }catch(error){
      if(generation===this.generation){controller.abort();this.setState("failed",error.message);}
      throw error;
    }finally{clearTimeout(timer);}
  }
  async stop(){
    ++this.generation;this.abort?.abort();this.abort=null;
    const handle=this.handle;this.handle=null;
    try{await handle?.dispose?.();}finally{this.setState("idle");}
  }
}
