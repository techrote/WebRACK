// SPDX-License-Identifier: MIT
/*
 * FX-05 browser reference, derived from the explicitly MIT-covered dsp.hpp at
 * techrote/USBaudio-ESP32S3 commit 3f659e7c30aada1b6a6c9ab0991878cbc7248a7d.
 * Original source Copyright (c) 2026 USB-FX-POPULATION-001 contributors.
 * Browser adaptation Copyright (c) 2026 WebRACK contributors.
 *
 * MIT License
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * This grant covers the DSP source port. It does not cover the donor's entire
 * firmware/dependency distribution. No physical USB execution is implied.
 */

const f = Math.fround;
const HISTORY = 32768, MASK = HISTORY - 1, SPEED = f(.001), TINY = f(1e-20);
const clamp = (x,lo,hi) => Math.max(lo,Math.min(x,hi));
const zeroTiny = x => Math.abs(x) < TINY ? 0 : x;
const keys = Object.freeze(["left_ms","right_ms","feedback","cross_feedback","wet","damping","input_gain","output_gain"]);
const minimum = [f(1/48),f(1/48),0,0,0,0,0,0];
const maximum = [f((HISTORY-2)*f(1000/48000)),f((HISTORY-2)*f(1000/48000)),f(.86),1,1,f(.98),1,1];

export const FX05_PROVENANCE = Object.freeze({
  commit:"3f659e7c30aada1b6a6c9ab0991878cbc7248a7d",
  source:"specimens/fx/FX-05-stereo-delay/dsp.hpp",
  sourceSha256:"2d3b27d351af466832b6811d334a9ae364d2e570e0349205023e57ab6e9e1614",
  licenseSha256:"110e9454f4ac5b85cd9dd785ac2573ac8f2ebbdb81113cb9595c57307601d5b8",
  license:"MIT, scoped to the original DSP/tests/study",sampleRate:48000,historyBytes:131072,physicalExecution:"NOT-RUN"
});
export const FX05_PRESETS = Object.freeze([
  Object.freeze({name:"Stereo echo",left_ms:245,right_ms:367,feedback:.48,cross_feedback:.65,wet:.33,damping:.42,input_gain:.8,output_gain:.8,interpolation:0}),
  Object.freeze({name:"Slapback",left_ms:82,right_ms:111,feedback:.17,cross_feedback:.12,wet:.25,damping:.23,input_gain:.8,output_gain:.8,interpolation:0}),
  Object.freeze({name:"Evolving cross echo",left_ms:517,right_ms:643,feedback:.76,cross_feedback:.84,wet:.39,damping:.68,input_gain:.64,output_gain:.74,interpolation:0})
]);

/** Native float32 round-to-nearest/ties-away conversion, followed by saturation. */
export function fx05Pcm16(value) {
  value=f(value); if(!Number.isFinite(value))return 0;
  const scaled=f(clamp(value,-1,32767/32768)*32768);
  return clamp(Math.trunc(f(scaled>=0?scaled+.5:scaled-.5)),-32768,32767);
}

/** Fixed-48 kHz, PCM16-history implementation of the pinned FX-05 algorithm.
 * All arithmetic boundaries deliberately match scalar C++ float with contraction
 * disabled. Process methods allocate no buffers. Controls/reset/process share
 * one owner. reset() and bypass transitions clear the bounded history array.
 */
export class FX05Delay {
  constructor({sampleRate=48000}={}) {
    if(sampleRate!==48000)throw Error("The qualified FX-05 reference requires 48000 Hz");
    this.target=new Float32Array(8);this.current=new Float32Array(8);
    this.historyL=new Int16Array(HISTORY);this.historyR=new Int16Array(HISTORY);
    this.dampingL=0;this.dampingR=0;this.delayL=0;this.delayR=0;this.write=0;
    this.bypassed=false;this.interpolation=0;this.outputL=0;this.outputR=0;this.floatOutputL=0;this.floatOutputR=0;
    this.setParams(FX05_PRESETS[0]);this.reset();
  }
  /** Complete parameter set; omitted fields take native Params defaults. */
  setParams(proposed={}) {
    const defaults=FX05_PRESETS[0];
    for(let i=0;i<8;i++){
      let value=f(proposed[keys[i]]??defaults[keys[i]]);
      if(!Number.isFinite(value))value=f(defaults[keys[i]]);
      this.target[i]=clamp(zeroTiny(value),minimum[i],maximum[i]);
    }
    this.interpolation=proposed.interpolation===1?1:0;
  }
  getParams() { const p={interpolation:this.interpolation};for(let i=0;i<8;i++)p[keys[i]]=this.target[i];return p; }
  setPreset(index) {this.setParams(FX05_PRESETS[index===1?1:index===2?2:0]);}
  setBypass(enabled) {enabled=!!enabled;if(this.bypassed!==enabled){this.bypassed=enabled;this.reset();}}
  reset() {
    this.historyL.fill(0);this.historyR.fill(0);this.write=0;this.dampingL=0;this.dampingR=0;
    this.current.set(this.target);this.delayL=f(this.target[0]*48);this.delayR=f(this.target[1]*48);this.outputL=0;this.outputR=0;this.floatOutputL=0;this.floatOutputR=0;
  }
  smooth() {
    this.delayL=f(this.delayL+clamp(f(f(this.target[0]*48)-this.delayL),-.25,.25));
    this.delayR=f(this.delayR+clamp(f(f(this.target[1]*48)-this.delayR),-.25,.25));
    for(let i=2;i<8;i++)this.current[i]=zeroTiny(f(this.current[i]+f(SPEED*f(this.target[i]-this.current[i]))));
  }
  read(history,delay) {
    const integer=Math.trunc(delay),fraction=f(delay-integer),recent=(this.write+HISTORY-integer)&MASK;
    if(this.interpolation===1)return history[(recent+HISTORY-(fraction>=.5?1:0))&MASK]/32768;
    const a=history[recent]/32768,b=history[(recent+HISTORY-1)&MASK]/32768;
    return f(a+f(fraction*f(b-a)));
  }
  store(value) {
    if(!Number.isFinite(value))value=0;value=clamp(value,-maximum[5],maximum[5]);
    if(Math.abs(value)<1/32768)return 0;
    // History uses truncation, not output rounding: this prevents the donor's
    // documented nearest-rounding feedback limit cycle from returning here.
    return Math.trunc(f(value*32768));
  }
  frame(leftCode,rightCode) {
    if(this.bypassed){this.outputL=leftCode;this.outputR=rightCode;return;}
    this.smooth();
    const p=this.current,left=leftCode/32768,right=rightCode/32768;
    const delayedL=this.read(this.historyL,this.delayL),delayedR=this.read(this.historyR,this.delayR);
    this.dampingL=zeroTiny(f(f(p[5]*this.dampingL)+f(f(1-p[5])*delayedL)));
    this.dampingR=zeroTiny(f(f(p[5]*this.dampingR)+f(f(1-p[5])*delayedR)));
    const cross=p[3],same=f(1-cross);
    const feedbackL=f(f(same*this.dampingL)+f(cross*this.dampingR));
    const feedbackR=f(f(same*this.dampingR)+f(cross*this.dampingL));
    this.historyL[this.write]=this.store(f(f(p[6]*left)+f(p[2]*feedbackL)));
    this.historyR[this.write]=this.store(f(f(p[6]*right)+f(p[2]*feedbackR)));
    const dry=f(1-p[4]);
    this.outputL=fx05Pcm16(f(p[7]*f(f(dry*left)+f(p[4]*delayedL))));
    this.outputR=fx05Pcm16(f(p[7]*f(f(dry*right)+f(p[4]*delayedR))));
    this.write=(this.write+1)&MASK;
  }
  process(input,output,frames=input.length/2) {
    if(!(input instanceof Int16Array)||!(output instanceof Int16Array)||!Number.isInteger(frames)||frames<0||input.length<frames*2||output.length<frames*2)throw Error("FX-05 requires bounded interleaved stereo PCM16 buffers");
    if(input.buffer===output.buffer&&input.byteOffset!==output.byteOffset&&input.byteOffset<output.byteOffset+frames*4&&output.byteOffset<input.byteOffset+frames*4)throw Error("Partially overlapping PCM buffers are unsupported");
    for(let i=0;i<frames;i++){this.frame(input[i*2],input[i*2+1]);output[i*2]=this.outputL;output[i*2+1]=this.outputR;}
  }
  /** Allocation-free sample-wise bridge; read normalized floatOutputL/R. */
  processSampleFloat(left,right) {
    this.frame(fx05Pcm16(left),fx05Pcm16(right));this.floatOutputL=this.outputL/32768;this.floatOutputR=this.outputR/32768;
  }
  /** Web Audio bridge quantizes input/output exactly at the PCM16 boundary. */
  processPlanar(inL,inR,outL,outR,frames=inL.length) {
    if(!Number.isInteger(frames)||frames<0||inL.length<frames||inR.length<frames||outL.length<frames||outR.length<frames)throw Error("FX-05 planar buffers are too short");
    for(let i=0;i<frames;i++){this.frame(fx05Pcm16(inL[i]),fx05Pcm16(inR[i]));outL[i]=this.outputL/32768;outR[i]=this.outputR/32768;}
  }
  /** Diagnostic scan only; keep this out of the real-time callback. */
  maximumState() {let peak=0;for(let i=0;i<HISTORY;i++)peak=Math.max(peak,Math.abs(this.historyL[i]/32768),Math.abs(this.historyR[i]/32768));return peak;}
}
