import {validateProject, compileProject, waves, noteHz} from './graph.js';
import {LOCAL_TYPES} from './dsp/core.js';

const canRun = n => n.enabled !== false && ['audio-worklet', 'web-audio'].includes(n.backend) && LOCAL_TYPES.has(n.type);
const deadline = (promise, ms, message) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(message)), ms); })]).finally(() => clearTimeout(timer));
};

/** Owns AudioContext lifetime, worklet staging and bounded control messages. */
export class RackAudio {
  constructor(project, onStep = () => {}, onMeter = () => {}) {
    validateProject(project);
    this.project = project; this.onStep = onStep; this.onMeter = onMeter;
    this.ctx = null; this.stage = null; this.analyser = null;
    this.running = false; this.playing = false; this.mode = 'stopped'; this.origin = 0;
    this.stats = {}; this.revision = 0; this.onError = () => {};
    this.external = new Map(); this.retiring = new Set();
  }
  async start({transport = true, reference = false, renderSize = 128, startupTimeoutMs = 8000} = {}) {
    if (this.ctx) throw Error('Engine already opened');
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) throw Error('Web Audio is unavailable in this browser');
    const ctx = this.ctx = new Context({sampleRate: 48000, latencyHint: 'interactive', renderSizeHint: renderSize});
    try {
      this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048; this.analyser.smoothingTimeConstant = 0.72;
      this.analyser.connect(ctx.destination);
      this.recordDestination = ctx.createMediaStreamDestination(); this.analyser.connect(this.recordDestination);
      this.origin = Math.round((ctx.currentTime + 0.04) * ctx.sampleRate); this.playing = false;
      if (!reference && ctx.audioWorklet && globalThis.AudioWorkletNode) {
        await deadline(ctx.audioWorklet.addModule(new URL('./dsp/worklet.js', import.meta.url)), startupTimeoutMs, 'AudioWorklet module loading timed out');
        this.mode = 'AudioWorklet'; this.stage = await this.prepare(this.project, false);
      } else {
        this.mode = 'Web Audio reference'; this.stage = this.prepareReference(this.project, false);
      }
      await deadline(ctx.resume(), startupTimeoutMs, 'Audio output did not start. Check the browser/system output device, then retry. Offline WAV rendering remains available.');
      if (ctx.state !== 'running') throw Error('AudioContext did not resume');
      if (this.stage.ready) await this.stage.ready;
      this.running = true;
      this.stage.gain.gain.setValueAtTime(0, ctx.currentTime);
      this.stage.gain.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.02);
      this.setTransport(transport);
      this.ctx.onstatechange = () => {
        if (this.ctx?.state === 'suspended' && this.running) this.onError('Audio suspended by browser. Use Stop, then Play to resume.');
      };
    } catch (error) { await this.stop(); throw error; }
  }
  async prepare(project, transport) {
    const ctx = this.ctx, gain = ctx.createGain(); gain.gain.value = 0; gain.connect(this.analyser);
    const externalIds = project.nodes.filter(n => n.enabled !== false && this.external.has(n.id)).map(n => n.id);
    if (externalIds.length > 16) { gain.disconnect(); throw Error('At most sixteen live external audio inputs are supported'); }
    const plan = compileProject({...project, nodes: project.nodes.map(n => ({...n, latencySamples: n.enabled !== false && this.external.has(n.id) ? this.external.get(n.id).latencySamples : 0}))});
    if (plan.compensation.reduce((sum, route) => sum + route.delaySamples, 0) > ctx.sampleRate * 4) { gain.disconnect(); throw Error('Latency compensation exceeds this evaluator’s four-second storage budget'); }
    const node = new AudioWorkletNode(ctx, 'webrack-dsp', {numberOfInputs: externalIds.length, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
      processorOptions: {project, origin: this.origin, transport, externalInputs: externalIds, compensation: plan.compensation}});
    node.connect(gain);
    const bindings = externalIds.map((id, index) => ({...this.external.get(id), index}));
    for (const binding of bindings) binding.node.connect(node, binding.output || 0, binding.index);
    let readyResolve, readyReject, readyTimer, disposed = false;
    const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; readyTimer = setTimeout(() => reject(Error('Audio processor initialization timed out')), 10000); });
    ready.catch(() => {});
    const stage = {node, gain, ready, externalIds, latencySamples: plan.outputLatencySamples, dispose: () => {
      if (disposed) return; disposed = true; clearTimeout(readyTimer); readyReject(Error('Audio processor was replaced or stopped'));
      for (const binding of bindings) { try { binding.node.disconnect(node, binding.output || 0, binding.index); } catch {} }
      node.port.postMessage({type: 'close'}); node.disconnect(); gain.disconnect(); node.port.close();
    }};
    node.port.onmessage = ({data}) => {
      if (data?.type === 'ready') { clearTimeout(readyTimer); readyResolve(); return; }
      if (data?.type !== 'meter' || this.stage !== stage) return;
      this.stats = data; this.onStep(data.step); this.onMeter(data);
    };
    node.onprocessorerror = () => {
      clearTimeout(readyTimer); readyReject(Error('Audio processor failed during initialization'));
      gain.gain.setTargetAtTime(0, ctx.currentTime, 0.005);
      this.onError('Audio processor failed. Its output has been muted; stop and restart to recover.');
    };
    return stage;
  }
  prepareReference(project, transport) {
    const gain = this.ctx.createGain(); gain.gain.value = 0; gain.connect(this.analyser);
    const reference = new ReferenceGraph(this.ctx, project, gain, this.onStep, this.onMeter);
    reference.playing = transport; reference.start();
    return {gain, reference, dispose: () => { reference.stop(); gain.disconnect(); }};
  }
  async replaceProject(project) {
    validateProject(project);
    if (!this.ctx || !this.running) { this.project = project; return; }
    const revision = ++this.revision, old = this.stage;
    const replacement = this.mode === 'AudioWorklet' ? await this.prepare(project, this.playing) : this.prepareReference(project, this.playing);
    try { if (replacement.ready) await replacement.ready; }
    catch (error) { replacement.dispose(); throw error; }
    if (revision !== this.revision || !this.ctx) { replacement.dispose(); throw Error('Graph replacement was superseded'); }
    this.stage = replacement; this.project = project;
    for (const [id, binding] of this.external) if (!project.nodes.some(n => n.id === id)) {
      this.external.delete(id); Promise.resolve(binding.dispose?.()).catch(error => this.onError(error.message));
    }
    const t = this.ctx.currentTime;
    replacement.gain.gain.setValueAtTime(0, t); replacement.gain.gain.linearRampToValueAtTime(1, t + 0.025);
    if (old) {
      old.gain.gain.cancelScheduledValues(t); old.gain.gain.setValueAtTime(old.gain.gain.value, t); old.gain.gain.linearRampToValueAtTime(0, t + 0.025);
      this.retiring.add(old);
      setTimeout(() => { try { old.dispose(); } catch {} this.retiring.delete(old); }, 60);
    }
  }
  async attachExternal(id, node, {latencySamples = 0, output = 0, onParameter, onNote, dispose, state = 'active'} = {}) {
    if (!this.running || this.mode !== 'AudioWorklet') throw Error('Start the AudioWorklet engine before attaching external audio');
    const described = this.project.nodes.find(n => n.id === id);
    if (!described || (['audio-worklet', 'web-audio'].includes(described.backend) && LOCAL_TYPES.has(described.type))) throw Error('External audio requires a preserved external device in the project');
    if (node.context !== this.ctx) throw Error('External source and rack must use the same AudioContext');
    if (!Number.isInteger(latencySamples) || latencySamples < 0 || latencySamples > this.ctx.sampleRate * 4) throw Error('Unsupported external buffering latency');
    const previous = this.external.get(id), binding = {node, latencySamples, output, onParameter, onNote, dispose, state};
    this.external.set(id, binding);
    try { await this.replaceProject(this.project); }
    catch (error) { if (previous) this.external.set(id, previous); else this.external.delete(id); throw error; }
    if (previous && previous !== binding) await previous.dispose?.();
  }
  async detachExternal(id, {dispose = true} = {}) {
    const binding = this.external.get(id); if (!binding) return;
    this.external.delete(id);
    try { await this.replaceProject(this.project); } finally { if (dispose) await binding.dispose?.(); }
  }
  externalStatus(id) { const b = this.external.get(id); return b ? {state: b.state, latencySamples: b.latencySamples} : null; }
  update(node) {
    if (!this.stage) return;
    const external = this.external.get(node.id);
    if (external) { Promise.resolve(external.onParameter?.(node.params)).catch(error => this.onError(error.message)); return; }
    if (this.stage.node) for (const [key, value] of Object.entries(node.params)) this.stage.node.port.postMessage({type: 'param', id: node.id, key, value});
    else this.stage.reference.update(node);
  }
  updateSequence(project = this.project) {
    this.project = project;
    if (this.stage?.node) this.stage.node.port.postMessage({type: 'sequence', project: {tempo: project.tempo, steps: project.steps, nodes: project.nodes.map(n => ({id: n.id, pattern: n.pattern})), automation: project.automation}});
    else if (this.stage?.reference) this.stage.reference.project = project;
  }
  setTransport(playing) {
    this.playing = !!playing;
    if (playing && this.ctx) this.origin = Math.round((this.ctx.currentTime + 0.02) * this.ctx.sampleRate);
    if (this.stage?.node) this.stage.node.port.postMessage({type: 'transport', playing: this.playing, frame: this.origin});
    else if (this.stage?.reference) this.stage.reference.setTransport(this.playing);
    if (!playing) this.onStep(-1);
  }
  noteOn(note, velocity = 0.7, id = null) {
    if (!this.ctx || !this.stage) return;
    const external = this.external.get(id);
    if (external) { external.onNote?.(note, true, velocity); return; }
    if (this.stage.node) this.stage.node.port.postMessage({type: 'note', action: 'on', note, velocity, id, frame: Math.round((this.ctx.currentTime + 0.004) * this.ctx.sampleRate)});
    else this.stage.reference.noteOn(note, velocity, id);
  }
  noteOff(note, id = null) {
    if (!this.ctx || !this.stage) return;
    const external = this.external.get(id);
    if (external) { external.onNote?.(note, false, 0); return; }
    if (this.stage.node) this.stage.node.port.postMessage({type: 'note', action: 'off', note, id, frame: Math.round((this.ctx.currentTime + 0.004) * this.ctx.sampleRate)});
    else this.stage.reference.noteOff(note, id);
  }
  panic() { if (this.stage?.node) this.stage.node.port.postMessage({type: 'panic'}); this.stage?.reference?.allNotesOff(); }
  async stop() {
    this.running = false; this.playing = false; this.revision++;
    const ctx = this.ctx; this.ctx = null; if (!ctx) return;
    ctx.onstatechange = null; try { this.stage?.dispose(); } catch {} this.stage = null;
    for (const stage of this.retiring) { try { stage.dispose(); } catch {} } this.retiring.clear();
    await Promise.allSettled([...this.external.values()].map(binding => deadline(Promise.resolve().then(() => binding.dispose?.()), 2000, 'External adapter cleanup timed out'))); this.external.clear();
    try { this.analyser?.disconnect(); } catch {} this.analyser = null;
    if (ctx.state !== 'closed') await deadline(ctx.close(), 4000, 'Browser audio context did not close promptly'); this.mode = 'stopped'; this.onStep(-1);
  }
}

// Portable reference: main-thread lookahead and built-in Web Audio nodes.
// This is explicitly identified; the convolver and filter are not claimed
// numerically equivalent to the original worklet DSP.
class ReferenceGraph {
  constructor(ctx, project, destination, onStep, onMeter) {
    this.ctx = ctx; this.project = project; this.destination = destination; this.onStep = onStep; this.onMeter = onMeter;
    this.devices = new Map(); this.voices = []; this.playing = false; this.step = 0; this.next = 0; this.alive = true;
    for (const n of project.nodes) this.devices.set(n.id, this.create(n));
    for (const e of project.edges) if (e.kind === 'audio') {
      const from = this.devices.get(e.from), to = this.devices.get(e.to);
      if (from?.output && to?.input) from.output.connect(to.input);
    }
    for (const e of project.edges) if (e.kind === 'cv') {
      const from = this.devices.get(e.from), to = this.devices.get(e.to), key = e.input.replace(/^cv:/, '');
      const target = to?.params?.[key]; if (from?.output && target) {
        const depth = ctx.createGain(); depth.gain.value = key === 'cutoff' ? 1800 : key === 'pan' ? 1 : 0.4;
        from.output.connect(depth).connect(target);
      }
    }
  }
  create(n) {
    const c = this.ctx, p = n.params, input = c.createGain(), output = c.createGain();
    if (!canRun(n)) return {input, output, params: {}};
    let d = {input, output, params: {}};
    if (n.type === 'synth' || n.type === 'fm') { d.input = null; return d; }
    if (n.type === 'lfo') {
      const osc = c.createOscillator(); osc.frequency.value = p.rate; output.gain.value = p.depth; osc.connect(output); osc.start();
      return {...d, osc, params: {rate: osc.frequency, depth: output.gain}};
    }
    if (n.type === 'filter') {
      const filter = c.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = p.cutoff; filter.Q.value = p.q;
      input.connect(filter).connect(output); d.params = {cutoff: filter.frequency, q: filter.Q};
    } else if (n.type === 'delay' || n.type === 'chorus') {
      const delay = c.createDelay(1.1), feedback = c.createGain(), dry = c.createGain(), wet = c.createGain();
      delay.delayTime.value = n.type === 'delay' ? p.time : 0.018; feedback.gain.value = n.type === 'delay' ? p.feedback : 0.08;
      dry.gain.value = 1 - p.mix; wet.gain.value = p.mix;
      input.connect(dry).connect(output); input.connect(delay); delay.connect(wet).connect(output); delay.connect(feedback).connect(delay);
      d = {...d, dry, wet, params: {time: delay.delayTime, feedback: feedback.gain}};
      if (n.type === 'chorus') { const osc = c.createOscillator(), depth = c.createGain(); osc.frequency.value = p.rate; depth.gain.value = p.depth * 0.007; osc.connect(depth).connect(delay.delayTime); osc.start(); d.osc = osc; d.depth = depth; d.params.rate = osc.frequency; }
    } else if (n.type === 'reverb') {
      const convolution = c.createConvolver(), dry = c.createGain(), wet = c.createGain();
      const length = Math.round(c.sampleRate * (0.4 + p.size * 2.5)), impulse = c.createBuffer(2, length, c.sampleRate); let seed = 7141;
      for (let channel = 0; channel < 2; channel++) { const data = impulse.getChannelData(channel); let smooth = 0;
        for (let i = 0; i < length; i++) { seed = (1664525 * seed + 1013904223) >>> 0; smooth += ((seed / 4294967296 * 2 - 1) - smooth) * (1 - p.damping * 0.85); data[i] = smooth * (1 - i / length) ** 3; }
      }
      convolution.buffer = impulse; dry.gain.value = 1 - p.mix; wet.gain.value = p.mix;
      input.connect(dry).connect(output); input.connect(convolution).connect(wet).connect(output); d = {...d, dry, wet};
    } else if (n.type === 'drive') {
      const shape = c.createWaveShaper(), dry = c.createGain(), wet = c.createGain(); shape.oversample = '2x';
      input.connect(dry).connect(output); input.connect(shape).connect(wet).connect(output); d = {...d, dry, wet, shape};
    } else if (n.type === 'mixer') {
      const pan = c.createStereoPanner(); pan.pan.value = p.pan; output.gain.value = p.level * Math.SQRT1_2;
      input.connect(pan).connect(output); d.params = {pan: pan.pan, level: output.gain};
    } else if (n.type === 'master') {
      const compressor = c.createDynamicsCompressor(); compressor.threshold.value = -9; compressor.ratio.value = 20; compressor.knee.value = 6;
      output.gain.value = p.level; input.connect(output).connect(compressor).connect(this.destination); d.params.level = output.gain;
    } else if (n.type !== 'sequencer') input.connect(output);
    this.apply(n, d); return d;
  }
  apply(n, d) {
    const p = n.params, t = this.ctx.currentTime;
    for (const [key, target] of Object.entries(d.params)) if (Number.isFinite(p[key])) target.setTargetAtTime(n.type === 'mixer' && key === 'level' ? p[key] * Math.SQRT1_2 : p[key], t, 0.012);
    if (d.dry) { d.dry.gain.setTargetAtTime(1 - p.mix, t, 0.012); d.wet.gain.setTargetAtTime(p.mix, t, 0.012); }
    if (d.depth) d.depth.gain.setTargetAtTime(p.depth * 0.007, t, 0.012);
    if (d.shape) { const curve = new Float32Array(1024), amount = 1 + p.amount * 15; for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((2 * i / 1023 - 1) * amount) / Math.sqrt(amount); d.shape.curve = curve; }
  }
  update(n) { const d = this.devices.get(n.id); if (d) this.apply(n, d); }
  start() { this.next = this.ctx.currentTime + 0.04; this.timer = setInterval(() => this.tick(), 20); this.tick(); }
  setTransport(playing) { this.playing = playing; this.step = 0; this.next = this.ctx.currentTime + 0.02; if (!playing) this.allNotesOff(); }
  makeVoice(n, note, velocity, when, duration = 10) {
    if (!canRun(n) || !['synth', 'fm'].includes(n.type)) return;
    const c = this.ctx, p = n.params, osc = c.createOscillator(), env = c.createGain();
    const count = this.voices.filter(v => v.id === n.id).length;
    if (count >= 16) { const oldest = this.voices.find(v => v.id === n.id); oldest?.stop(c.currentTime); }
    osc.type = n.type === 'fm' ? 'sine' : waves[Math.round(p.wave)] || 'sawtooth'; osc.frequency.value = noteHz(note);
    const amp = p.level * velocity * 0.32, attack = Math.max(0.002, p.attack || 0.008), release = p.release || 0.18;
    env.gain.setValueAtTime(0, when); env.gain.linearRampToValueAtTime(amp, when + attack);
    env.gain.setTargetAtTime(amp * 0.28, when + attack, p.decay || 0.22); env.gain.setTargetAtTime(0, when + duration, release / 6.9);
    let mod;
    if (n.type === 'fm') { mod = c.createOscillator(); const amount = c.createGain(); mod.frequency.value = noteHz(note) * p.ratio; amount.gain.value = p.index * noteHz(note); mod.connect(amount).connect(osc.frequency); mod.start(when); mod.stop(when + duration + release + 0.02); }
    osc.connect(env).connect(this.devices.get(n.id).output); osc.start(when); osc.stop(when + duration + release + 0.02);
    const voice = {id: n.id, note, stop: at => { try { env.gain.cancelScheduledValues(at); env.gain.setTargetAtTime(0, at, 0.015); osc.stop(at + 0.15); mod?.stop(at + 0.15); } catch {} }};
    this.voices.push(voice); osc.onended = () => { osc.disconnect(); env.disconnect(); mod?.disconnect(); this.voices = this.voices.filter(v => v !== voice); };
  }
  noteOn(note, velocity, id) { for (const n of this.project.nodes) if (!id || n.id === id) this.makeVoice(n, note, velocity, this.ctx.currentTime + 0.004); }
  noteOff(note, id) { for (const v of this.voices) if (v.note === note && (!id || v.id === id)) v.stop(this.ctx.currentTime); }
  allNotesOff() { for (const v of this.voices) v.stop(this.ctx.currentTime); }
  tick() {
    if (!this.alive || !this.playing) return;
    const c = this.ctx, p = this.project;
    if (this.next < c.currentTime) this.next = c.currentTime + 0.02;
    let bounded = 0;
    while (this.next < c.currentTime + 0.1 && bounded++ < 16) {
      const step = this.step, when = this.next, duration = 60 / p.tempo / 4;
      for (const n of p.nodes) {
        if (!['synth', 'fm'].includes(n.type)) continue;
        const midi = p.edges.find(e => e.to === n.id && e.kind === 'midi'), seq = midi ? p.nodes.find(x => x.id === midi.from) : null;
        const entry = (seq?.pattern || n.pattern || p.steps)[step];
        if (entry !== null && entry !== undefined && (!seq || canRun(seq))) for (const note of Array.isArray(entry) ? entry : [entry]) this.makeVoice(n, note + (seq?.params.transpose || 0), seq?.params.velocity || 0.7, when, duration * (seq?.params.gate || 0.68));
      }
      for (const lane of p.automation || []) if (lane.enabled !== false) { const d = this.devices.get(lane.nodeId), target = d?.params[lane.param]; if (target) target.setTargetAtTime(lane.values[step], when, 0.012); }
      const delay = Math.max(0, (when - c.currentTime) * 1000); setTimeout(() => { if (this.alive && this.playing) this.onStep(step); }, delay);
      this.step = (step + 1) % 16; this.next += duration;
    }
  }
  stop() {
    this.alive = false; clearInterval(this.timer); this.allNotesOff();
    for (const d of this.devices.values()) { try { d.osc?.stop(); d.input?.disconnect(); d.output?.disconnect(); } catch {} }
  }
}
