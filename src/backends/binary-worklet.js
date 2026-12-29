import {BRIDGE,BinaryChannel,BinaryRequest,checkConfiguration} from './binary-protocol.js';

// Only PCM copies and request publication execute here. Boxedwine/Wine/plugin
// instructions execute in the optional runtime's separate emulator threads.
class EmulatedVSTStream extends AudioWorkletProcessor{
  constructor(options){
    super();const o=options.processorOptions;
    const c=checkConfiguration({...o,sampleRate});
    this.B=c.blockFrames;this.L=c.latencyFrames;
    this.channel=new BinaryChannel(o.buffer,o.base,o.channel||1);this.request=new BinaryRequest(this.channel);
    this.generation=this.channel.read('generation');this.startBlock=this.channel.read('requestSeq');
    this.startFrame=this.startBlock*this.B;this.frame=this.startFrame;this.block=this.startBlock;
    this.inputPorts=Math.min(BRIDGE.maxPorts,Math.max(0,o.inputPorts||0));
    this.tempo=o.tempo||112;this.running=true;this.sequence=o.sequence===true;
    this.sequenceNotes=new Int16Array([48,-1,55,60,48,-1,58,-1,51,-1,55,63,46,-1,53,-1]);
    this.step=0;this.nextStep=this.startFrame;this.nextOff=-1;this.held=-1;
    this.queueFrames=new Float64Array(256);this.queueKinds=new Uint8Array(256);
    this.queueIndices=new Uint16Array(256);this.queueValues=new Float64Array(256);this.queueTimed=new Uint8Array(256);
    this.queueTail=0;this.queueHead=0;this.pending=0;
    this.lateEventCount=0;this.maxLateFrames=0;this.panicPending=false;this.silenceUntil=0;
    this.batchValues=new Float64Array(256);this.batchId=0;this.batchCount=0;this.batchIndex=0;this.batchFinalBlock=-1;
    this.total=0;this.underrunFrames=0;this.underrunBlocks=0;this.droppedEvents=0;this.nonfinite=0;
    this.lastMiss=-1;this.lastDone=-1;this.maxServiceUs=0;this.serviceHistogram=new Uint32Array(2001);
    this.reportCountdown=Math.round(sampleRate);this.peak=0;
    this.port.onmessage=({data:m})=>{
      if(!m||typeof m!=='object')return;
      if(m.type==='stop'){this.running=false;return;}
      if(m.type==='cancel-events'||m.type==='all-notes-off'){
        this.pending=0;this.queueHead=0;this.queueTail=0;this.request.reset();this.sequence=false;this.held=-1;
        if(this.batchCount)this.port.postMessage({type:'parameters-restored',id:this.batchId,error:'Parameter restore cancelled'});
        this.batchCount=0;this.batchIndex=0;this.batchFinalBlock=-1;
        if(m.type==='all-notes-off'){this.panicPending=true;this.silenceUntil=this.frame+this.L+this.B;}
        return;
      }
      if(m.type==='sequence'){this.sequence=m.enabled===true;return;}
      if(m.type==='tempo'&&Number.isFinite(m.value)){this.tempo=Math.max(40,Math.min(220,m.value));return;}
      if(m.type==='parameters'){
        if(this.batchCount||!Number.isInteger(m.id)||!Array.isArray(m.values)||m.values.length<1||m.values.length>256||m.values.some(v=>!Number.isFinite(v)||v<0||v>1)){
          this.port.postMessage({type:'parameters-restored',id:m.id,error:'Parameter snapshot is invalid or another restore is pending'});return;
        }
        this.batchValues.set(m.values);this.batchId=m.id;this.batchCount=m.values.length;this.batchIndex=0;this.batchFinalBlock=-1;return;
      }
      let kind,index,value;
      if(m.type==='note'&&Number.isInteger(m.note)&&m.note>=0&&m.note<=127){kind=m.on?1:2;index=m.note;value=Math.max(0,Math.min(127,Number.isFinite(m.velocity)?m.velocity:90));}
      else if(m.type==='param'&&Number.isInteger(m.index)&&m.index>=0&&m.index<65536&&Number.isFinite(m.value)){kind=3;index=m.index;value=Math.max(0,Math.min(1,m.value));}
      else return;
      if(this.pending===256){this.droppedEvents++;return;}
      // currentFrame is the AudioContext's actual render clock. To hear an
      // event at contextFrame, publish it L frames earlier to the guest.
      const timed=Number.isSafeInteger(m.contextFrame),now=currentFrame;
      const frame=timed?m.contextFrame-this.L:Number.isSafeInteger(m.frame)?now+m.frame-this.frame:now;
      if(frame-now>sampleRate*2){this.droppedEvents++;return;}
      // Insertion happens in the message handler, bounded at 256 entries.
      // Chord note-offs may arrive before a later note-on with an earlier time.
      let position=this.pending;
      while(position>0){
        const previous=(this.queueHead+position-1)&255;if(this.queueFrames[previous]<=frame)break;
        const next=(previous+1)&255;
        this.queueFrames[next]=this.queueFrames[previous];this.queueKinds[next]=this.queueKinds[previous];this.queueIndices[next]=this.queueIndices[previous];this.queueValues[next]=this.queueValues[previous];this.queueTimed[next]=this.queueTimed[previous];position--;
      }
      const i=(this.queueHead+position)&255;this.queueFrames[i]=frame;this.queueKinds[i]=kind;this.queueIndices[i]=index;this.queueValues[i]=value;this.queueTimed[i]=timed?1:0;
      this.pending++;this.queueTail=(this.queueHead+this.pending)&255;
    };
  }
  fail(reason){this.running=false;this.port.postMessage({type:'fault',reason});}
  report(){
    let count=0;for(let i=0;i<this.serviceHistogram.length;i++)count+=this.serviceHistogram[i];
    let seen=0,p50=0,p99=0;
    for(let i=0;i<this.serviceHistogram.length;i++){
      seen+=this.serviceHistogram[i];if(!p50&&seen>=count*.5)p50=(i+1)*25;if(!p99&&seen>=count*.99)p99=(i+1)*25;
    }
    this.port.postMessage({type:'stats',frames:this.total,seconds:this.total/sampleRate,
      underrunFrames:this.underrunFrames,underrunBlocks:this.underrunBlocks,droppedEvents:this.droppedEvents,
      nonfinite:this.nonfinite,peak:this.peak,guestBlockFrames:this.B,bufferingFrames:this.L,
      lateEventCount:this.lateEventCount,maxLateFrames:this.maxLateFrames,
      serviceMicros:{p50:count?p50:null,p99:count?p99:null,max:this.maxServiceUs},
      skipped:this.channel.read('skipped'),guestMaxProcessUs:this.channel.read('maxProcessUs')});
  }
  process(inputs,outputs){
    const out=outputs[0];if(!out||!out.length)return true;
    for(let c=0;c<out.length;c++)out[c].fill(0);
    if(!this.running)return false;
    if(this.channel.read('state')!==2||this.channel.read('generation')!==this.generation){this.fail('Emulator channel stopped or changed generation');return false;}
    if(this.batchFinalBlock>=0&&this.channel.done(this.batchFinalBlock)){
      this.port.postMessage({type:'parameters-restored',id:this.batchId,count:this.batchCount});this.batchCount=0;this.batchFinalBlock=-1;
    }
    const n=out[0].length,input=inputs[0]||[];
    for(let i=0;i<n;i++){
      const t=this.frame+i,offset=t%this.B,at=t%BRIDGE.ringFrames;
      if(this.panicPending){
        for(let channel=0;channel<16;channel++){this.request.midi(offset,0xb0|channel,120,0);this.request.midi(offset,0xb0|channel,123,0);}
        this.panicPending=false;
      }
      // Snapshot restoration shares the bounded event ABI but is spread
      // across blocks, leaving capacity for live note and parameter messages.
      if(offset===0&&this.batchIndex<this.batchCount){
        const end=Math.min(this.batchCount,this.batchIndex+32);
        while(this.batchIndex<end){this.request.parameter(0,this.batchIndex,this.batchValues[this.batchIndex]);this.batchIndex++;}
        if(this.batchIndex===this.batchCount)this.batchFinalBlock=this.block;
      }
      // Incoming note/parameter messages are bounded and ordered before this loop.
      while(this.pending&&this.queueFrames[this.queueHead]<=currentFrame+i){
        const q=this.queueHead,kind=this.queueKinds[q];
        if(this.queueTimed[q]&&this.queueFrames[q]<currentFrame+i){this.lateEventCount++;this.maxLateFrames=Math.max(this.maxLateFrames,currentFrame+i-this.queueFrames[q]);}
        if(kind===3)this.request.parameter(offset,this.queueIndices[q],this.queueValues[q]);
        else this.request.midi(offset,kind===1?0x90:0x80,this.queueIndices[q],kind===1?this.queueValues[q]:0);
        this.queueHead=(q+1)&255;this.pending--;
      }
      if(this.held>=0&&t>=this.nextOff){this.request.midi(offset,0x80,this.held,0);this.held=-1;}
      if(this.sequence&&t>=this.nextStep){
        const note=this.sequenceNotes[this.step];
        const duration=Math.round(sampleRate*60/this.tempo/4);
        if(note>=0){this.request.midi(offset,0x90,note,88);this.held=note;this.nextOff=t+Math.round(duration*.72);}
        this.step=(this.step+1)&15;this.nextStep=t+duration;
      }
      for(let c=0;c<this.inputPorts*2;c++){
        const value=input[c%Math.max(1,input.length)]?.[i]||0;
        this.channel.inputs[c][at]=Number.isFinite(value)?value:0;
      }
      if(offset===this.B-1){
        this.droppedEvents+=this.request.dropped;
        if(!this.request.publish(this.block,this.B,sampleRate,this.tempo,this.inputPorts)){
          this.fail('Emulator backlog exceeded bounded audio ring');return false;
        }
        this.block++;this.request.reset();
      }
      const source=t-this.L;
      if(source<this.startFrame||t<this.silenceUntil)continue;
      const expected=Math.floor(source/this.B);
      if(this.channel.done(expected)){
        if(expected!==this.lastDone){
          this.lastDone=expected;const us=this.channel.serviceMicros(expected);
          if(us>=0){this.serviceHistogram[Math.min(2000,Math.floor(us/25))]++;if(us>this.maxServiceUs)this.maxServiceUs=us;}
        }
        for(let c=0;c<out.length;c++){
          const value=this.channel.outputs[c%2][source%BRIDGE.ringFrames];
          if(Number.isFinite(value)){out[c][i]=Math.max(-4,Math.min(4,value));this.peak=Math.max(this.peak,Math.abs(value));}
          else this.nonfinite++;
        }
      }else{
        this.underrunFrames++;if(expected!==this.lastMiss){this.lastMiss=expected;this.underrunBlocks++;}
      }
    }
    this.frame+=n;this.total+=n;this.reportCountdown-=n;
    if(this.reportCountdown<=0){this.reportCountdown+=Math.round(sampleRate);this.report();}
    return true;
  }
}
registerProcessor('webrack-emulated-vst',EmulatedVSTStream);
