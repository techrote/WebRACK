// Original WebRACK DSP. Shared by AudioWorklet and deterministic offline tests.
// Graph construction and message handling allocate; render() never constructs
// voices, buffers, arrays, promises or graph objects. No shared memory required.
import {FX05Delay} from './embedded-delay.js';
export const MAX_BLOCK = 2048;
export const MAX_VOICES = 16;
export const MAX_EVENTS = 512;
export const MAX_EXTERNAL_EVENTS = 256;
export const LOCAL_TYPES = new Set(['synth', 'fm', 'filter', 'delay', 'reverb', 'chorus', 'drive', 'fx05', 'mixer', 'lfo', 'sequencer', 'master']);
const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
const hz = note => 440 * 2 ** ((note - 69) / 12);
const value = (p, key, fallback) => finite(p?.[key], fallback);
const localBackend = backend => backend === 'audio-worklet' || backend === 'web-audio';
const EMPTY_INPUTS = Object.freeze([]);

// Two-sample polynomial correction at the discontinuity of saw and pulse.
// Analytic polynomial, no third-party implementation or waveform assets.
function blep(t, dt) {
  if (t < dt) { const x = t / dt; return x + x - x * x - 1; }
  if (t > 1 - dt) { const x = (t - 1) / dt; return x * x + x + x + 1; }
  return 0;
}
function oscillator(phase, dt, wave) {
  if (wave === 0) return Math.sin(TAU * phase);
  if (wave === 1) return 1 - 4 * Math.abs(phase - 0.5);
  if (wave === 2) return 2 * phase - 1 - blep(phase, dt);
  let v = phase < 0.5 ? 1 : -1;
  v += blep(phase, dt);
  v -= blep((phase + 0.5) % 1, dt);
  return v;
}

function prepareNode(n, sampleRate, externalIndex = -1, externalEvent = false) {
  const params = {...n.params};
  const d = {
    id: n.id, type: n.type, backend: n.backend, params, target: {...params},
    active: n.enabled !== false && ((localBackend(n.backend) && LOCAL_TYPES.has(n.type)) || externalIndex >= 0 || externalEvent),
    externalIndex, externalEvent, pattern: n.pattern || null, inputs: [], inputDelays: [], cv: [], midi: [], hasMidi: false,
    left: new Float32Array(MAX_BLOCK), right: new Float32Array(MAX_BLOCK),
    phase: 0, peak: 0, meter: 0, voiceCount: 0,
    voices: Array.from({length: MAX_VOICES}, () => ({note: -1, dt: 0, phase: 0, phaseB: 0, env: 0, age: 0, velocity: 0, releaseAt: 0, release: false, held: false, stamp: 0})),
    ic1L: 0, ic2L: 0, ic1R: 0, ic2R: 0, a1: 1, a2: 0, a3: 0,
    keys: Object.keys(params), sampleRate,
  };
  d.modulated = Object.create(d.params);
  if(n.type==='fx05'&&d.active){d.fx05=new FX05Delay({sampleRate});d.fx05.setParams(params);d.fx05.reset();}
  if (n.type === 'delay' || n.type === 'chorus') {
    const count = Math.ceil(sampleRate * (n.type === 'delay' ? 1.1 : 0.08)) + 4;
    d.bufferL = new Float32Array(count); d.bufferR = new Float32Array(count);
    d.write = 0;
  }
  if (n.type === 'reverb') {
    d.lines = [1499, 1601, 1867, 1999].map(size => new Float32Array(Math.max(31, Math.round(size * sampleRate / 48000))));
    d.indices = new Int32Array(4); d.damped = new Float64Array(4); d.taps = new Float64Array(4);
  }
  return d;
}

/** A bounded stereo graph, sequenced in absolute sample frames. */
export class RackDSP {
  constructor(project, sampleRate = 48000, options = {}) {
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw Error('Unsupported DSP sample rate');
    if (!project || !Array.isArray(project.nodes) || project.nodes.length > 64) throw Error('DSP graph limit');
    this.sampleRate = sampleRate;
    this.tempo = clamp(finite(project.tempo, 112), 40, 220);
    this.steps = project.steps || new Array(16).fill(null);
    this.transport = options.transport !== false;
    this.origin = Math.max(0, Math.floor(finite(options.origin, 0)));
    this.frame = Math.max(0, Math.floor(finite(options.frame, 0)));
    this.lastStep = -1; this.step = -1; this.triggeredSteps = 0; this.voiceSerial = 0;
    const externalIds = options.externalInputs || [];
    const externalEventIds = options.externalEventIds || [];
    if (externalIds.length > 16 || new Set(externalIds).size !== externalIds.length) throw Error('External input limit');
    if (externalEventIds.length > 16 || new Set(externalEventIds).size !== externalEventIds.length || externalEventIds.some(id => !project.nodes.some(n => n.id === id))) throw Error('External event device limit or identity');
    this.nodes = project.nodes.map(n => prepareNode(n, sampleRate, externalIds.indexOf(n.id), externalEventIds.includes(n.id)));
    this.byId = new Map(this.nodes.map((n, i) => [n.id, i]));
    if((options.taps||[]).length>1)throw Error('This evaluator supports one independent hardware send');
    this.tap=options.taps?.length?this.nodes[this.byId.get(options.taps[0])]:null;
    if(options.taps?.length&&!this.tap)throw Error('Unknown hardware send source');
    this.tapDcL=0;this.tapDcR=0;this.tapPrevL=0;this.tapPrevR=0;
    this.externalEvents={count:0,events:Array.from({length:MAX_EXTERNAL_EVENTS},()=>({id:'',note:0,on:false,velocity:0,frame:0}))};
    this.eventFrame=this.frame;
    const degree = new Int16Array(this.nodes.length), next = this.nodes.map(() => []);
    let compensationFrames = 0;
    for (const e of project.edges || []) {
      const from = this.byId.get(e.from), to = this.byId.get(e.to);
      if (from === undefined || to === undefined) continue;
      const dst = this.nodes[to];
      if (e.kind === 'audio') {
        dst.inputs.push(from);
        const plan = options.compensation?.find(c => c.from === e.from && c.to === e.to && c.input === e.input && c.output === e.output);
        const delay = plan?.delaySamples || 0;
        if (!Number.isInteger(delay) || delay < 0 || (compensationFrames += delay) > sampleRate * 4) throw Error('Latency compensation storage exceeds four seconds across the graph');
        dst.inputDelays.push(delay ? {left: new Float32Array(delay), right: new Float32Array(delay), index: 0} : null);
      }
      else if (e.kind === 'cv') dst.cv.push({source: from, key: e.input.replace(/^cv:/, '')});
      else if (e.kind === 'midi' || e.kind === 'note') { this.nodes[from].midi.push(to); dst.hasMidi = true; }
      else continue;
      degree[to]++; next[from].push(to);
    }
    this.order = []; const pending = [];
    for (let i = 0; i < degree.length; i++) if (!degree[i]) pending.push(i);
    for (let at = 0; at < pending.length; at++) {
      const i = pending[at]; this.order.push(i);
      for (const to of next[i]) if (--degree[to] === 0) pending.push(to);
    }
    if (this.order.length !== this.nodes.length) throw Error('DSP graph must be acyclic');
    this.master = this.nodes.find(n => n.type === 'master' && n.active);
    this.automation = (project.automation || []).filter(a => a.enabled !== false && this.byId.has(a.nodeId)).map(a => ({...a, node: this.nodes[this.byId.get(a.nodeId)]}));
    this.events = {
      frame: new Float64Array(MAX_EVENTS), type: new Int8Array(MAX_EVENTS),
      node: new Int16Array(MAX_EVENTS), note: new Int16Array(MAX_EVENTS),
      velocity: new Float32Array(MAX_EVENTS), count: 0,
    };
    this.stats = {frames: 0, blocks: 0, nonFinite: 0, eventDrops: 0, oversizedBlocks: 0, peak: 0, rms: 0, clipped: 0, voices: 0};
    this.ramp = 0; this.dcL = 0; this.dcR = 0; this.prevL = 0; this.prevR = 0;
    this.dcCoefficient = Math.exp(-2 * Math.PI * 5 / sampleRate);
    this.smoothing = 1 - Math.exp(-1 / (sampleRate * 0.012));
  }

  setParameter(id, key, nextValue) {
    const d = this.nodes[this.byId.get(id)];
    if (d && Object.hasOwn(d.target, key) && Number.isFinite(nextValue)) d.target[key] = nextValue;
  }

  updateSequence(project) {
    this.tempo = clamp(finite(project.tempo, this.tempo), 40, 220);
    if (Array.isArray(project.steps)) this.steps = project.steps;
    for (const n of project.nodes || []) {
      const d = this.nodes[this.byId.get(n.id)]; if (d) d.pattern = n.pattern || null;
    }
    this.automation = (project.automation || []).filter(a => a.enabled !== false && this.byId.has(a.nodeId)).map(a => ({...a, node: this.nodes[this.byId.get(a.nodeId)]}));
  }

  setTransport(playing, frame = this.frame) {
    this.transport = !!playing;
    if (playing) { this.origin = frame; this.lastStep = -1; }
    else { this.step = -1; this.allNotesOff(); }
  }

  allNotesOff() {
    for (let ni = 0; ni < this.nodes.length; ni++) {
      const d = this.nodes[ni];
      for (let vi = 0; vi < MAX_VOICES; vi++) { const v = d.voices[vi]; v.release = true; v.held = false; }
    }
    this.events.count = 0;
  }

  // Sorted fixed storage allows out-of-order timestamped MIDI. A full queue
  // rejects new messages instead of allocating or blocking the render thread.
  enqueue(type, nodeId, note, velocity = 0.7, frame = this.frame) {
    const e = this.events, node = nodeId == null ? -1 : this.byId.get(nodeId);
    if (node === undefined || !Number.isInteger(note) || note < 0 || note > 127 || !Number.isFinite(frame)) return false;
    if (e.count >= MAX_EVENTS) { this.stats.eventDrops++; return false; }
    const t = Math.max(this.frame, Math.floor(frame)); let at = e.count++;
    while (at > 0 && e.frame[at - 1] > t) {
      e.frame[at] = e.frame[at - 1]; e.type[at] = e.type[at - 1]; e.node[at] = e.node[at - 1];
      e.note[at] = e.note[at - 1]; e.velocity[at] = e.velocity[at - 1]; at--;
    }
    e.frame[at] = t; e.type[at] = type === 'on' ? 1 : 0; e.node[at] = node;
    e.note[at] = note; e.velocity[at] = clamp(finite(velocity, 0.7), 0, 1);
    return true;
  }

  noteOn(d, note, velocity, duration, held = false) {
    if(!d.active)return;
    if(d.externalIndex>=0||d.externalEvent){
      const count=held||!Number.isFinite(duration)?1:2;
      if(this.externalEvents.count+count>MAX_EXTERNAL_EVENTS){this.stats.eventDrops++;return;}
      this.emitExternal(d,note,true,velocity,this.eventFrame);
      if(count===2)this.emitExternal(d,note,false,0,this.eventFrame+Math.max(1,Math.round(duration)));
      return;
    }
    if(d.type!=='synth'&&d.type!=='fm')return;
    let selected = null;
    for (let i = 0; i < MAX_VOICES; i++) { if (d.voices[i].note < 0 || (d.voices[i].release && d.voices[i].env < 0.00003)) { selected = d.voices[i]; break; } }
    if (!selected) {
      selected = d.voices[0];
      for (let i = 1; i < MAX_VOICES; i++) if (d.voices[i].stamp < selected.stamp) selected = d.voices[i];
    }
    if (selected.note < 0) d.voiceCount++;
    selected.note = note; selected.dt = Math.min(this.sampleRate * 0.42, hz(note)) / this.sampleRate;
    selected.phase = 0; selected.phaseB = 0.17; selected.env = 0;
    selected.age = 0; selected.velocity = velocity; selected.release = false; selected.held = held;
    selected.releaseAt = Math.max(1, duration); selected.stamp = ++this.voiceSerial;
  }

  noteOff(d, note) {
    if(d.active&&(d.externalIndex>=0||d.externalEvent)){this.emitExternal(d,note,false,0,this.eventFrame);return;}
    for (let i = 0; i < MAX_VOICES; i++) if (d.voices[i].note === note) { d.voices[i].release = true; d.voices[i].held = false; }
  }

  emitExternal(d,note,on,velocity,frame){
    const queue=this.externalEvents;
    if(queue.count===MAX_EXTERNAL_EVENTS){this.stats.eventDrops++;return;}
    const event=queue.events[queue.count++];event.id=d.id;event.note=note;event.on=on;event.velocity=velocity;event.frame=frame;
  }

  dispatchEvents(frame) {
    const e = this.events; let used = 0;
    while (used < e.count && e.frame[used] <= frame) {
      const which = e.node[used], note = e.note[used];
      for (let i = 0; i < this.nodes.length; i++) {
        if (which !== -1 && i !== which) continue;
        if (e.type[used]) this.noteOn(this.nodes[i], note, e.velocity[used], Infinity, true);
        else this.noteOff(this.nodes[i], note);
      }
      used++;
    }
    if (used) {
      e.count -= used;
      for (let i = 0; i < e.count; i++) { const j = i + used; e.frame[i] = e.frame[j]; e.type[i] = e.type[j]; e.node[i] = e.node[j]; e.note[i] = e.note[j]; e.velocity[i] = e.velocity[j]; }
    }
  }

  triggerPattern(d, pattern, step, velocity, duration, transpose = 0) {
    const entry = pattern?.[step]; if (entry === null || entry === undefined) return;
    if (Array.isArray(entry)) {
      for (let i = 0; i < Math.min(8, entry.length); i++) this.noteOn(d, clamp(entry[i] + transpose, 0, 127), velocity, duration);
    } else if (Number.isFinite(entry)) this.noteOn(d, clamp(entry + transpose, 0, 127), velocity, duration);
  }

  sequence(frame) {
    if (!this.transport || frame < this.origin) return;
    const stepFrames = this.sampleRate * 60 / this.tempo / 4;
    const absolute = Math.floor((frame - this.origin) / stepFrames + 1e-10);
    if (absolute === this.lastStep) return;
    this.lastStep = absolute; const step = this.step = absolute % 16; this.triggeredSteps++;
    for (let a = 0; a < this.automation.length; a++) {
      const lane = this.automation[a];
      if (lane.values?.length === 16 && Number.isFinite(lane.values[step]) && Object.hasOwn(lane.node.target, lane.param)) lane.node.target[lane.param] = lane.values[step];
    }
    for (let i = 0; i < this.nodes.length; i++) {
      const d = this.nodes[i]; if (!d.active) continue;
      if (d.type === 'sequencer') {
        const duration = stepFrames * clamp(value(d.params, 'gate', 0.65), 0.1, 0.95);
        for (let j = 0; j < d.midi.length; j++) this.triggerPattern(this.nodes[d.midi[j]], d.pattern || this.steps, step, value(d.params, 'velocity', 0.7), duration, Math.round(value(d.params, 'transpose', 0)));
      } else if ((d.type === 'synth' || d.type === 'fm' || ((d.externalIndex>=0||d.externalEvent)&&(d.type==='vst2'||d.type==='vst3'||d.type==='midi-output')&&d.pattern)) && !d.hasMidi) this.triggerPattern(d, d.pattern || this.steps, step, 0.7, stepFrames * 0.68);
    }
  }

  smooth(d) {
    for (let k = 0; k < d.keys.length; k++) { const key = d.keys[k]; d.params[key] += (d.target[key] - d.params[key]) * this.smoothing; }
  }

  synth(d, i) {
    if (!d.voiceCount) { d.left[i] = 0; d.right[i] = 0; return; }
    const p = d.cv.length ? d.modulated : d.params, sr = this.sampleRate;
    const level = clamp(value(p, 'level', 0.18), 0, 0.5), attack = Math.max(1, value(p, 'attack', 0.008) * sr);
    const decay = Math.max(1, value(p, 'decay', 0.22) * sr), release = Math.max(1, value(p, 'release', 0.18) * sr);
    const releaseFactor = Math.exp(-6.9078 / release), wave = Math.round(value(p, 'wave', 2));
    const detune = 2 ** (value(p, 'detune', 7) / 1200);
    const ratio = clamp(value(p, 'ratio', 2), 0.25, 8), index = clamp(value(p, 'index', 2.4), 0, 12);
    let outL = 0, outR = 0;
    for (let vi = 0; vi < MAX_VOICES; vi++) {
      const v = d.voices[vi]; if (v.note < 0) continue;
      if (!v.held && v.age >= v.releaseAt) v.release = true;
      if (v.release) v.env *= releaseFactor;
      else if (v.age < attack) v.env = (v.age + 1) / attack;
      else v.env = Math.exp(-(v.age - attack) / decay) * 0.72 + 0.28;
      if (v.release && v.env < 0.00003) { v.note = -1; v.env = 0; d.voiceCount--; continue; }
      const dt = v.dt;
      const amp = v.env * v.velocity * level;
      let a, b;
      if (d.type === 'fm') {
        a = b = Math.sin(TAU * v.phase + Math.sin(TAU * v.phaseB) * index * v.env);
        v.phaseB = (v.phaseB + dt * ratio) % 1;
      } else {
        a = oscillator(v.phase, dt, wave); b = oscillator(v.phaseB, dt * detune, wave);
        v.phaseB = (v.phaseB + dt * detune) % 1;
      }
      outL += (a * 0.75 + b * 0.25) * amp; outR += (a * 0.25 + b * 0.75) * amp;
      v.phase = (v.phase + dt) % 1; v.age++;
    }
    d.left[i] = outL; d.right[i] = outR;
  }

  render(left, right, frames = left.length, startFrame = this.frame, externalInputs = EMPTY_INPUTS, tapOutput = EMPTY_INPUTS) {
    this.externalEvents.count=0;
    if (!Number.isInteger(frames) || frames > MAX_BLOCK || frames > left.length || frames > right.length || frames < 0) { left.fill(0); right.fill(0); this.stats.oversizedBlocks++; return; }
    let peak = 0, squares = 0;
    for(let ni=0;ni<this.nodes.length;ni++){const d=this.nodes[ni];if(d.fx05){for(let k=0;k<d.keys.length;k++)d.params[d.keys[k]]=d.target[d.keys[k]];d.fx05.setParams(d.params);}}
    for (let i = 0; i < frames; i++) {
      const frame = startFrame + i;
      this.eventFrame=frame;
      this.dispatchEvents(frame); this.sequence(frame);
      for (let oi = 0; oi < this.order.length; oi++) {
        const d = this.nodes[this.order[oi]], p = d.cv.length ? d.modulated : d.params;
        if (!d.active) { d.left[i] = 0; d.right[i] = 0; continue; }
        if (d.externalIndex >= 0) {
          const channels = externalInputs[d.externalIndex], a = channels?.[0]?.[i] ?? 0, b = channels?.[1]?.[i] ?? a;
          d.left[i] = finite(a); d.right[i] = finite(b);
          if (!Number.isFinite(a) || !Number.isFinite(b)) this.stats.nonFinite++;
          continue;
        }
        if(!d.fx05)this.smooth(d);
        for (let cv = 0; cv < d.cv.length; cv++) {
          const c = d.cv[cv], v = clamp(this.nodes[c.source].left[i], -1, 1), base = d.params[c.key];
          if (!Number.isFinite(base)) continue;
          if (c.key === 'cutoff') p[c.key] = base * 2 ** (v * 4);
          else if (c.key === 'rate' || c.key === 'ratio' || c.key === 'attack' || c.key === 'decay' || c.key === 'release') p[c.key] = base * 2 ** (v * 2);
          else if (c.key === 'q') p[c.key] = base + v * 8;
          else if (c.key === 'detune') p[c.key] = base + v * 15;
          else if (c.key === 'index') p[c.key] = base + v * 4;
          else if (c.key === 'time') p[c.key] = base + v * 0.2;
          else if (c.key === 'pan') p[c.key] = base + v;
          else p[c.key] = base + v * 0.5;
        }
        let l = 0, r = 0;
        for (let k = 0; k < d.inputs.length; k++) {
          const src = this.nodes[d.inputs[k]], delay = d.inputDelays[k];
          if (!delay) { l += src.left[i]; r += src.right[i]; }
          else {
            l += delay.left[delay.index]; r += delay.right[delay.index];
            delay.left[delay.index] = src.left[i]; delay.right[delay.index] = src.right[i];
            if (++delay.index === delay.left.length) delay.index = 0;
          }
        }
        if (!Number.isFinite(l) || !Number.isFinite(r)) { l = 0; r = 0; this.stats.nonFinite++; }
        if (d.type === 'synth' || d.type === 'fm') { this.synth(d, i); continue; }
        if (d.type === 'sequencer') { d.left[i] = 0; d.right[i] = 0; continue; }
        if (d.type === 'lfo') {
          l = r = Math.sin(TAU * d.phase) * clamp(value(p, 'depth', 0.35), 0, 1);
          d.phase = (d.phase + clamp(value(p, 'rate', 0.3), 0.02, 20) / this.sampleRate) % 1;
        }
        if(d.fx05){
          if(d.cv.length&&(frame&15)===0)d.fx05.setParams(p);
          d.fx05.processSampleFloat(l,r);l=d.fx05.floatOutputL;r=d.fx05.floatOutputR;
        } else if (d.type === 'filter') {
          if ((frame & 15) === 0 || !d.a2) {
            const cutoff = value(p, 'cutoff', 2200), q = value(p, 'q', 0.8);
            const g = Math.tan(Math.PI * clamp(cutoff, 20, this.sampleRate * 0.44) / this.sampleRate), k = 1 / clamp(q, 0.1, 16);
            d.a1 = 1 / (1 + g * (g + k)); d.a2 = g * d.a1; d.a3 = g * d.a2;
          }
          const v3L = l - d.ic2L, v1L = d.a1 * d.ic1L + d.a2 * v3L, v2L = d.ic2L + d.a2 * d.ic1L + d.a3 * v3L;
          const v3R = r - d.ic2R, v1R = d.a1 * d.ic1R + d.a2 * v3R, v2R = d.ic2R + d.a2 * d.ic1R + d.a3 * v3R;
          d.ic1L = 2 * v1L - d.ic1L; d.ic2L = 2 * v2L - d.ic2L;
          d.ic1R = 2 * v1R - d.ic1R; d.ic2R = 2 * v2R - d.ic2R;
          l = v2L; r = v2R;
        } else if (d.type === 'delay' || d.type === 'chorus') {
          const n = d.bufferL.length, mix = clamp(value(p, 'mix', 0.25), 0, 1);
          let timeL, timeR, fb;
          if (d.type === 'delay') { timeL = timeR = clamp(value(p, 'time', 0.25), 0.02, 1) * this.sampleRate; fb = clamp(value(p, 'feedback', 0.32), 0, 0.85); }
          else {
            const depth = clamp(value(p, 'depth', 0.35), 0, 1) * 0.007 * this.sampleRate;
            timeL = 0.014 * this.sampleRate + Math.sin(d.phase * TAU) * depth;
            timeR = 0.018 * this.sampleRate + Math.cos(d.phase * TAU) * depth; fb = 0.08;
            d.phase = (d.phase + clamp(value(p, 'rate', 0.8), 0.05, 5) / this.sampleRate) % 1;
          }
          let readL = (d.write - timeL + n) % n, readR = (d.write - timeR + n) % n;
          const il = Math.floor(readL), ir = Math.floor(readR); readL -= il; readR -= ir;
          const dl = d.bufferL[il] * (1 - readL) + d.bufferL[(il + 1) % n] * readL;
          const dr = d.bufferR[ir] * (1 - readR) + d.bufferR[(ir + 1) % n] * readR;
          d.bufferL[d.write] = clamp(l + (dl * 0.7 + dr * 0.3) * fb, -8, 8);
          d.bufferR[d.write] = clamp(r + (dr * 0.7 + dl * 0.3) * fb, -8, 8);
          d.write = (d.write + 1) % n; l = l * (1 - mix) + dl * mix; r = r * (1 - mix) + dr * mix;
        } else if (d.type === 'reverb') {
          const damp = 0.05 + clamp(value(p, 'damping', 0.5), 0, 1) * 0.9;
          const feedback = 0.58 + clamp(value(p, 'size', 0.55), 0.1, 1) * 0.37;
          const t = d.taps, f = d.damped, input = (l + r) * 0.25;
          for (let k = 0; k < 4; k++) { t[k] = d.lines[k][d.indices[k]]; f[k] += (t[k] - f[k]) * (1 - damp); }
          d.lines[0][d.indices[0]] = input + (f[0] + f[1] + f[2] + f[3]) * 0.5 * feedback;
          d.lines[1][d.indices[1]] = input + (f[0] - f[1] + f[2] - f[3]) * 0.5 * feedback;
          d.lines[2][d.indices[2]] = input + (f[0] + f[1] - f[2] - f[3]) * 0.5 * feedback;
          d.lines[3][d.indices[3]] = input + (f[0] - f[1] - f[2] + f[3]) * 0.5 * feedback;
          for (let k = 0; k < 4; k++) d.indices[k] = (d.indices[k] + 1) % d.lines[k].length;
          const mix = clamp(value(p, 'mix', 0.22), 0, 1);
          l = l * (1 - mix) + (t[0] + t[2]) * mix * 0.5; r = r * (1 - mix) + (t[1] + t[3]) * mix * 0.5;
        } else if (d.type === 'drive') {
          const amount = 1 + clamp(value(p, 'amount', 0.18), 0, 1) * 15, mix = clamp(value(p, 'mix', 0.35), 0, 1);
          l = l * (1 - mix) + Math.tanh(l * amount) / Math.sqrt(amount) * mix;
          r = r * (1 - mix) + Math.tanh(r * amount) / Math.sqrt(amount) * mix;
        } else if (d.type === 'mixer') {
          let level = clamp(value(p, 'level', 0.8), 0, 1), pan = clamp(value(p, 'pan', 0), -1, 1);
          l *= level * Math.cos((pan + 1) * Math.PI / 4); r *= level * Math.sin((pan + 1) * Math.PI / 4);
        } else if (d.type === 'master') { const gain = clamp(value(p, 'level', 0.3), 0, 0.8); l *= gain; r *= gain; }
        if (!Number.isFinite(l) || !Number.isFinite(r)) { l = 0; r = 0; this.stats.nonFinite++; d.ic1L = d.ic2L = d.ic1R = d.ic2R = 0; }
        d.left[i] = l; d.right[i] = r;
      }
      let l = this.master?.left[i] || 0, r = this.master?.right[i] || 0;
      // DC blocker and explicit bounded output stage. These controls do not
      // determine the acoustic level of an external amplifier or headphones.
      this.dcL = l - this.prevL + this.dcCoefficient * this.dcL; this.prevL = l;
      this.dcR = r - this.prevR + this.dcCoefficient * this.dcR; this.prevR = r;
      if (Math.abs(this.dcL) > 0.95 || Math.abs(this.dcR) > 0.95) this.stats.clipped++;
      this.ramp = Math.min(1, this.ramp + 1 / (this.sampleRate * 0.01));
      l = clamp(finite(this.dcL), -0.95, 0.95) * this.ramp; r = clamp(finite(this.dcR), -0.95, 0.95) * this.ramp;
      left[i] = l; right[i] = r; peak = Math.max(peak, Math.abs(l), Math.abs(r)); squares += (l * l + r * r) * 0.5;
      if(tapOutput.length>=2){
        const a=this.tap?.left[i]||0,b=this.tap?.right[i]||0;
        this.tapDcL=a-this.tapPrevL+this.dcCoefficient*this.tapDcL;this.tapPrevL=a;
        this.tapDcR=b-this.tapPrevR+this.dcCoefficient*this.tapDcR;this.tapPrevR=b;
        tapOutput[0][i]=clamp(finite(this.tapDcL),-.95,.95)*this.ramp;tapOutput[1][i]=clamp(finite(this.tapDcR),-.95,.95)*this.ramp;
      }
    }
    this.frame = startFrame + frames; this.stats.frames += frames; this.stats.blocks++;
    this.stats.peak = peak; this.stats.rms = Math.sqrt(squares / Math.max(1, frames));
    let voices = 0;
    for (let ni = 0; ni < this.nodes.length; ni++) {
      const d = this.nodes[ni]; let p = 0;
      for (let i = 0; i < frames; i++) p = Math.max(p, Math.abs(d.left[i]), Math.abs(d.right[i]));
      d.peak = p;
      for (let vi = 0; vi < MAX_VOICES; vi++) if (d.voices[vi].note >= 0) voices++;
    }
    this.stats.voices = voices;
  }
}

/** Deterministic, bounded offline renderer; deliberately separate from live performance. */
export function renderOffline(project, {sampleRate = 48000, seconds = 8, blockSize = 128} = {}) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 120 || ![128, 256, 512, 1024, 2048].includes(blockSize)) throw Error('Offline render limits exceeded');
  const engine = new RackDSP(project, sampleRate), length = Math.round(sampleRate * seconds);
  const left = new Float32Array(length), right = new Float32Array(length);
  const a = new Float32Array(blockSize), b = new Float32Array(blockSize);
  for (let at = 0; at < length; at += blockSize) {
    const n = Math.min(blockSize, length - at); engine.render(a, b, n); left.set(a.subarray(0, n), at); right.set(b.subarray(0, n), at);
  }
  return {left, right, sampleRate, stats: {...engine.stats}};
}

export function encodeWav({left, right, sampleRate}) {
  if (left.length !== right.length || left.length > sampleRate * 120) throw Error('WAV limits exceeded');
  const bytes = new ArrayBuffer(44 + left.length * 4), view = new DataView(bytes);
  const text = (at, str) => { for (let i = 0; i < str.length; i++) view.setUint8(at + i, str.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 4, true); view.setUint16(32, 4, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, left.length * 4, true);
  for (let i = 0; i < left.length; i++) { view.setInt16(44 + i * 4, Math.round(clamp(finite(left[i]), -1, 1) * 32767), true); view.setInt16(46 + i * 4, Math.round(clamp(finite(right[i]), -1, 1) * 32767), true); }
  return bytes;
}
