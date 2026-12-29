import {BRIDGE,BinaryChannel,BinaryRequest,checkConfiguration} from './binary-protocol.js';

// Offline qualification runs in a dedicated worker. Waiting here is never part
// of the AudioWorklet callback, and every wait has a finite deadline.
self.onmessage=async({data:o})=>{
  try{
    const {blockFrames:B,sampleRate:rate}=checkConfiguration({...o,latencyFrames:o.blockFrames*4});
    if(!Number.isInteger(o.frames)||o.frames<1||o.frames>rate*30)throw Error('Offline fixture is limited to 30 seconds');
    const ch=new BinaryChannel(o.buffer,o.base,o.channel||1),request=new BinaryRequest(ch),k0=ch.read('requestSeq');
    const output=new Float32Array(o.frames*2),inputPorts=o.inputPorts||0;
    const events=o.events||[];if(events.length>4096)throw Error('Too many fixture events');
    const timing=new Float64Array(Math.ceil(o.frames/B));let k=k0,eventIndex=0,nonfinite=0,peak=0,sum=0,maxError=0,exactMismatches=0,blockQuantizedMaxError=0,blockQuantizedMismatches=0;
    const started=performance.now();let inversionGain=1;
    for(let rel=0;rel<o.frames;rel+=B,k++){
      request.reset();
      while(eventIndex<events.length&&events[eventIndex].frame<rel+B){
        const e=events[eventIndex++];if(e.frame<rel)throw Error('Events must be ordered');
        if(e.type==='param')request.parameter(e.frame-rel,e.index,e.value);
        else request.midi(e.frame-rel,e.on?0x90:0x80,e.note,e.velocity??90);
      }
      for(let c=0;c<inputPorts*2;c++)for(let i=0;i<B;i++){
        const f=rel+i;let value=0;
        if(o.fixture==='impulse')value=f===37?(c===0?.5:-.25):0;
        else if(o.fixture==='sine')value=.25*Math.sin(2*Math.PI*(c===0?997:613)*f/rate);
        else if(o.fixture==='sweep')value=.2*Math.sin(2*Math.PI*(40*f/rate+10000*(f/rate)**2/2));
        ch.inputs[c][(k*B+i)%BRIDGE.ringFrames]=Math.fround(value);
      }
      const begin=performance.now();if(!request.publish(k,B,rate,120,inputPorts))throw Error('Offline publication queue is full');
      const timeout=begin+3000;
      while(!ch.done(k)){
        if(ch.read('state')!==2)throw Error('Guest channel faulted');
        if(performance.now()>timeout)throw Error('Guest block deadline exceeded (3 seconds)');
        const index=BRIDGE.fields.responseSeq/4,current=Atomics.load(ch.control,index);
        Atomics.wait(ch.control,index,current,2);
      }
      timing[k-k0]=performance.now()-begin;
      const count=Math.min(B,o.frames-rel);
      for(let i=0;i<count;i++)for(let c=0;c<2;c++){
        const value=ch.outputs[c][(k*B+i)%BRIDGE.ringFrames];output[(rel+i)*2+c]=value;
        if(!Number.isFinite(value))nonfinite++;else{peak=Math.max(peak,Math.abs(value));sum+=value*value;}
        if(o.expected==='invert'){
          let gain=o.gain??1;for(const e of events){if(e.type==='param'&&e.index===0&&e.frame<=rel+i)gain=e.value;}
          const wanted=Math.fround(-Math.fround(gain)*ch.inputs[c][(k*B+i)%BRIDGE.ringFrames]);
          const error=Math.abs(value-wanted);maxError=Math.max(maxError,error);if(error!==0)exactMismatches++;
          let quantized=o.gain??1;for(const e of events){if(e.type==='param'&&e.index===0&&e.frame<rel+B)quantized=e.value;}
          const qerror=Math.abs(value-Math.fround(-Math.fround(quantized)*ch.inputs[c][(k*B+i)%BRIDGE.ringFrames]));
          blockQuantizedMaxError=Math.max(blockQuantizedMaxError,qerror);if(qerror!==0)blockQuantizedMismatches++;
        }
      }
    }
    const wallMs=performance.now()-started;
    const sorted=Array.from(timing).sort((a,b)=>a-b),percentile=p=>sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))];
    self.postMessage({ok:nonfinite===0&&(o.expected!=='invert'||(o.parameterTiming==='block-start'?blockQuantizedMaxError:maxError)===0),executionOk:nonfinite===0,parameterTiming:o.parameterTiming||'sample',fixture:o.fixture,frames:o.frames,sampleRate:rate,blockFrames:B,wallMs,
      offlineRealtimeFactor:o.frames/rate/(wallMs/1000),serviceMs:{p50:percentile(.5),p99:percentile(.99),max:sorted.at(-1)},
      nonfinite,peak,rms:Math.sqrt(sum/output.length),maxError,exactMismatches,blockQuantizedMaxError,blockQuantizedMismatches,output:output.buffer},[output.buffer]);
  }catch(error){self.postMessage({ok:false,error:error.message});}
};
