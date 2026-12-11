import {validateProject,waves,noteHz} from "./graph.js";

export class RackAudio {
  constructor(project,onStep=()=>{}){
    validateProject(project);
    this.project=project;this.onStep=onStep;this.ctx=null;this.devices=new Map();this.timer=null;this.step=0;this.next=0;this.running=false;
  }
  async start(){
    if(this.ctx) throw Error("Engine already opened");
    const Ctx=globalThis.AudioContext||globalThis.webkitAudioContext;
    if(!Ctx) throw Error("Web Audio unavailable");
    const c=this.ctx=new Ctx({latencyHint:"interactive"});
    try{
      for(const n of this.project.nodes) this.devices.set(n.id,this.create(n));
      for(const e of this.project.edges) this.devices.get(e.from).output.connect(this.devices.get(e.to).input);
      await c.resume();
      if(c.state!=="running") throw Error("Audio context did not resume");
      this.running=true;this.next=c.currentTime+0.08;this.step=0;
      this.tick();this.timer=setInterval(()=>this.tick(),25);
    }catch(e){await this.stop();throw e;}
  }
  create(n){
    const c=this.ctx,p=n.params;
    if(n.type==="synth"){
      const osc=c.createOscillator(),env=c.createGain();
      osc.type=waves[p.wave];env.gain.value=0;osc.connect(env);osc.start();
      return {output:env,osc,env};
    }
    if(n.type==="filter"){
      const f=c.createBiquadFilter();f.type="lowpass";f.frequency.value=p.cutoff;f.Q.value=p.q;
      return {input:f,output:f,f};
    }
    if(n.type==="delay"){
      const input=c.createGain(),output=c.createGain(),delay=c.createDelay(1),feedback=c.createGain(),dry=c.createGain(),wet=c.createGain();
      delay.delayTime.value=p.time;feedback.gain.value=p.feedback;dry.gain.value=1-p.mix;wet.gain.value=p.mix;
      input.connect(dry).connect(output);input.connect(delay);delay.connect(wet).connect(output);
      delay.connect(feedback).connect(delay);
      return {input,output,delay,feedback,dry,wet};
    }
    if(n.type==="master"){
      const input=c.createGain(),gain=c.createGain(),compressor=c.createDynamicsCompressor();
      gain.gain.value=p.level;compressor.threshold.value=-12;compressor.knee.value=6;compressor.ratio.value=16;
      input.connect(gain).connect(compressor).connect(c.destination);
      return {input,gain,compressor};
    }
    throw Error("Unsupported device");
  }
  update(n){
    const d=this.devices.get(n.id);if(!d||!this.ctx||!this.running)return;
    const p=n.params,t=this.ctx.currentTime,smooth=(a,v)=>a.setTargetAtTime(v,t,0.012);
    if(n.type==="synth")d.osc.type=waves[p.wave];
    if(n.type==="filter"){smooth(d.f.frequency,p.cutoff);smooth(d.f.Q,p.q);}
    if(n.type==="delay"){smooth(d.delay.delayTime,p.time);smooth(d.feedback.gain,p.feedback);smooth(d.wet.gain,p.mix);smooth(d.dry.gain,1-p.mix);}
    if(n.type==="master")smooth(d.gain.gain,p.level);
  }
  tick(){
    if(!this.running)return;
    const c=this.ctx;
    // Skip missed deadlines after throttling; never burst stale notes.
    if(this.next<c.currentTime)this.next=c.currentTime+0.02;
    let scheduled=0;
    while(this.next<c.currentTime+0.12&&scheduled++<16){
      const i=this.step,t=this.next,note=this.project.steps[i];
      const duration=60/this.project.tempo/4;
      if(note!==null)for(const n of this.project.nodes){
        if(n.type!=="synth")continue;
        const d=this.devices.get(n.id),g=d.env.gain;
        d.osc.frequency.setValueAtTime(noteHz(note),t);
        g.setValueAtTime(0,t);g.linearRampToValueAtTime(n.params.level,t+0.004);
        g.linearRampToValueAtTime(0,t+Math.min(n.params.decay,duration*0.9));
      }
      this.onStep(i); // scheduled step, not a sample-accurate playhead
      this.step=(i+1)%16;this.next+=duration;
    }
  }
  async stop(){
    this.running=false;clearInterval(this.timer);this.timer=null;
    const c=this.ctx;if(!c)return;
    this.ctx=null;
    for(const d of this.devices.values())if(d.osc){try{d.osc.stop();}catch{}}
    this.devices.clear();
    if(c.state!=="closed")await c.close();
  }
}
