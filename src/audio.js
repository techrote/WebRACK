import {validateProject, compileProject, waves, noteHz, portSpecs} from './graph.js';
import {LOCAL_TYPES} from './dsp/core.js';
import {validateSendTap, validateSendRoutes} from './runtime/send-routing.js';

const canRun = n => n.enabled !== false && ['audio-worklet', 'web-audio'].includes(n.backend) && LOCAL_TYPES.has(n.type);
const MAX_EXTERNAL_EVENTS = 256;
const deadline = (promise, ms, message) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(message)), ms); })]).finally(() => clearTimeout(timer));
};

/** Owns context lifetime, staged graphs and bounded external control queues. */
export class RackAudio {
  constructor(project, onStep = () => {}, onMeter = () => {}) {
    validateProject(project); validateSendRoutes(project);
    this.project = project; this.onStep = onStep; this.onMeter = onMeter;
    this.ctx = null; this.stage = null; this.analyser = null; this.sendTap = null; this.tapId = null;
    this.sendEnabled = false; this.sendFallbackId = null; this.sendUsesGraph = false;
    this.running = false; this.playing = false; this.mode = 'stopped'; this.origin = 0;
    this.stats = {}; this.unsupportedTypes = []; this.revision = 0; this.epoch = 0; this.onError = () => {};
    this.external = new Map(); this.retiring = new Set(); this.preparing = new Set(); this.pendingBindings = new Map();
    this.operationTail = Promise.resolve(); this.bindingSerial = 0;
    this.externalMetrics = {eventDrops: 0, faults: 0};
  }
  queueOperation(operation) {
    const epoch = this.epoch;
    const result = this.operationTail.then(() => {
      if (epoch !== this.epoch) throw Error('Audio operation was cancelled by shutdown');
      return operation(epoch);
    });
    this.operationTail = result.catch(() => {}); return result;
  }
  async start({transport = true, reference = false, renderSize = 128, startupTimeoutMs = 8000} = {}) {
    if (this.ctx) throw Error('Engine already opened');
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) throw Error('Web Audio is unavailable in this browser');
    const epoch = ++this.epoch, ctx = this.ctx = new Context({sampleRate: 48000, latencyHint: 'interactive', renderSizeHint: renderSize});
    try {
      this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048; this.analyser.smoothingTimeConstant = 0.72; this.analyser.connect(ctx.destination);
      this.recordDestination = ctx.createMediaStreamDestination(); this.analyser.connect(this.recordDestination);
      this.sendTap = ctx.createGain(); this.sendTap.gain.value = 1;
      this.origin = Math.round((ctx.currentTime + 0.04) * ctx.sampleRate); this.playing = false;
      if (!reference && ctx.audioWorklet && globalThis.AudioWorkletNode) {
        await deadline(ctx.audioWorklet.addModule(new URL('./dsp/worklet.js', import.meta.url)), startupTimeoutMs, 'AudioWorklet module loading timed out');
        if (epoch !== this.epoch || this.ctx !== ctx) throw Error('Audio startup was cancelled');
        this.mode = 'AudioWorklet'; this.stage = await this.prepare(this.project, false, this.tapId, epoch);
      } else { this.mode = 'Web Audio reference'; this.stage = this.prepareReference(this.project, false); }
      await deadline(ctx.resume(), startupTimeoutMs, 'Audio output did not start. Check the browser/system output device, then retry. Offline WAV rendering remains available.');
      if (ctx.state !== 'running') throw Error('AudioContext did not resume');
      if (this.stage.ready) await this.stage.ready;
      if (epoch !== this.epoch || this.ctx !== ctx) throw Error('Audio startup was cancelled');
      this.preparing.delete(this.stage); this.running = true; this.stage.acceptEvents = true; this.stage.acceptFromFrame = Math.round(ctx.currentTime * ctx.sampleRate); this.unsupportedTypes = this.stage.unsupportedTypes || [];
      if (this.unsupportedTypes.length) this.onError(`${this.unsupportedTypes.join(', ')} requires AudioWorklet and remains silent in Web Audio reference mode.`);
      this.fadeStage(this.stage, 1, ctx.currentTime, 0.02); this.setTransport(transport);
      ctx.onstatechange = () => { if (epoch === this.epoch && this.ctx === ctx && ctx.state === 'suspended' && this.running) this.onError('Audio suspended by browser. Use Stop, then Play to resume.'); };
    } catch (error) {
      if (this.ctx === ctx) await this.stop();
      else if (ctx.state !== 'closed') await deadline(ctx.close(), 4000, 'Cancelled audio context did not close').catch(() => {});
      throw error;
    }
  }
  async prepare(project, transport, tapId = this.tapId, epoch = this.epoch) {
    validateSendRoutes(project);
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed') throw Error('Audio context is closed');
    const activeIds = project.nodes.filter(n => n.enabled !== false && this.external.get(n.id)?.state === 'active' && !this.external.get(n.id)?.disposed).map(n => n.id);
    const externalIds = activeIds.filter(id => !this.external.get(id).eventOnly);
    const externalEventIds = activeIds.filter(id => this.external.get(id).onNote);
    if (externalIds.length > 16) throw Error('At most sixteen live external audio inputs are supported');
    if (externalEventIds.length > 16) throw Error('At most sixteen live external note devices are supported');
    const plan = compileProject({...project, nodes: project.nodes.map(n => ({...n, latencySamples: externalIds.includes(n.id) ? this.external.get(n.id).latencySamples : 0}))});
    if (plan.compensation.reduce((sum, route) => sum + route.delaySamples, 0) > ctx.sampleRate * 4) throw Error('Latency compensation exceeds this evaluator’s four-second storage budget');
    let node = null, gain = null, tapGain = null, stage = null, disposed = false, readyTimer, readyResolve, readyReject;
    const bindings = activeIds.map(id => ({...this.external.get(id), index: externalIds.indexOf(id)}));
    try {
      gain = ctx.createGain(); gain.gain.value = 0; gain.connect(this.analyser);
      tapGain = ctx.createGain(); tapGain.gain.value = 0; tapGain.connect(this.sendTap);
      node = new AudioWorkletNode(ctx, 'webrack-dsp', {numberOfInputs: externalIds.length, numberOfOutputs: 2, outputChannelCount: [2, 2], channelCount: 2, channelCountMode: 'explicit', processorOptions: {project, origin: this.origin, transport, externalInputs: externalIds, externalEventIds, compensation: plan.compensation, taps: tapId ? [tapId] : []}});
      node.connect(gain, 0); node.connect(tapGain, 1);
      const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; readyTimer = setTimeout(() => reject(Error('Audio processor initialization timed out')), 10000); }); ready.catch(() => {});
      stage = {node, gain, tapGain, ready, externalIds, bindings, tapId, epoch, acceptEvents: false, latencySamples: plan.outputLatencySamples, unsupportedTypes: [], dispose: () => {
        if (disposed) return; disposed = true; stage.acceptEvents = false; this.preparing.delete(stage); clearTimeout(readyTimer); readyReject(Error('Audio processor was replaced or stopped'));
        for (const binding of bindings) if (!binding.eventOnly) { try { binding.node.disconnect(node, binding.output, binding.index); } catch {} }
        try { node.port.postMessage({type: 'close'}); } catch {} try { node.port.close(); } catch {}
        node.onprocessorerror = null; node.port.onmessage = null;
        try { node.disconnect(); } catch {} try { gain.disconnect(); } catch {} try { tapGain.disconnect(); } catch {}
      }};
      this.preparing.add(stage);
      node.port.onmessage = ({data}) => {
        if (disposed || epoch !== this.epoch) return;
        if (data?.type === 'ready') { clearTimeout(readyTimer); readyResolve(); return; }
        if (this.stage !== stage || !stage.acceptEvents || !this.running) return;
        if (data?.type === 'external-events') { this.forwardExternalEvents(data, stage); return; }
        if (data?.type !== 'meter') return;
        this.stats = {...data, externalEventDrops: this.externalMetrics.eventDrops, externalFaults: this.externalMetrics.faults}; this.onStep(data.step); this.onMeter(this.stats);
      };
      node.onprocessorerror = () => {
        clearTimeout(readyTimer); readyReject(Error('Audio processor failed during initialization')); this.fadeStage(stage, 0, ctx.currentTime, 0.005);
        if (!disposed && epoch === this.epoch && this.stage === stage) { stage.acceptEvents = false; this.panic(); this.onError('Audio processor failed. Its output has been muted; stop and restart to recover.'); }
      };
      // Own the whole partial stage before any external connection can fail.
      for (const binding of bindings) if (!binding.eventOnly) binding.node.connect(node, binding.output, binding.index);
      return stage;
    } catch (error) {
      if (stage) stage.dispose();
      else { clearTimeout(readyTimer); try { node?.port.close(); node?.disconnect(); } catch {} try { gain?.disconnect(); } catch {} try { tapGain?.disconnect(); } catch {} }
      throw error;
    }
  }
  fadeStage(stage, value, when, duration) {
    for (const target of [stage?.gain, stage?.tapGain]) if (target) {
      try { target.gain.cancelScheduledValues(when); target.gain.setValueAtTime(target.gain.value, when); target.gain.linearRampToValueAtTime(value, when + duration); } catch {}
    }
  }
  prepareReference(project, transport) {
    const gain = this.ctx.createGain(); gain.gain.value = 0; gain.connect(this.analyser); let reference;
    try { reference = new ReferenceGraph(this.ctx, project, gain, this.onStep, this.onMeter); reference.playing = transport; reference.start(); }
    catch (error) { try { reference?.stop(); } catch {} gain.disconnect(); throw error; }
    return {gain, reference, unsupportedTypes: reference.unsupportedTypes, dispose: () => { reference.stop(); gain.disconnect(); }};
  }
  replaceProject(project) { validateProject(project); validateSendRoutes(project); return this.queueOperation(epoch => this.replacePrepared(project, epoch)); }
  resolveTap(project) {
    if (!this.sendEnabled) return null;
    const sendNode = project.nodes.find(n => n.type === 'audio-send');
    if (sendNode) { if (sendNode.enabled === false) return null; const route = project.edges.find(e => e.to === sendNode.id && e.kind === 'audio'); return route ? validateSendTap(project, route.from) : null; }
    if (this.sendUsesGraph) return null;
    return this.sendFallbackId && project.nodes.some(n => n.id === this.sendFallbackId) ? validateSendTap(project, this.sendFallbackId) : null;
  }
  async replacePrepared(project, epoch, beforeSelect = null) {
    validateSendRoutes(project);
    if (!this.ctx || !this.running) { this.project = project; return; }
    const ctx = this.ctx, old = this.stage, tapId = this.resolveTap(project);
    const replacement = this.mode === 'AudioWorklet' ? await this.prepare(project, this.playing, tapId, epoch) : this.prepareReference(project, false);
    try {
      if (replacement.ready) await replacement.ready;
      if (replacement.node) await this.prewarmStage(replacement, ctx, epoch);
      if (epoch !== this.epoch || this.ctx !== ctx) throw Error('Graph replacement was cancelled');
      if (old) old.acceptEvents = false;
      // Retire a replaced adapter only after staging succeeds, before the new
      // owner can receive events. Its final Panic must follow its last note.
      if (beforeSelect) await beforeSelect();
      await this.panicExternal();
      if (epoch !== this.epoch || this.ctx !== ctx) throw Error('Graph replacement was cancelled');
      this.preparing.delete(replacement); this.stage = replacement; this.project = project; this.tapId = tapId; this.unsupportedTypes = replacement.unsupportedTypes || []; this.revision++;
      replacement.acceptEvents = true; replacement.acceptFromFrame = Math.round(ctx.currentTime * ctx.sampleRate);
      if (this.unsupportedTypes.length) this.onError(`${this.unsupportedTypes.join(', ')} requires AudioWorklet and remains silent in Web Audio reference mode.`);
      if (replacement.node) replacement.node.port.postMessage({type: 'transport', playing: this.playing, frame: this.origin}); else replacement.reference.setTransport(this.playing);
      const t = ctx.currentTime; this.fadeStage(replacement, 1, t, 0.025);
      if (old) { this.fadeStage(old, 0, t, 0.025); this.retiring.add(old); setTimeout(() => { try { old.dispose(); } catch {} this.retiring.delete(old); }, 60); }
      for (const [id, binding] of this.external) if (!project.nodes.some(n => n.id === id)) {
        this.external.delete(id); this.disconnectBinding(binding); this.disposeBinding(binding).catch(error => { if (epoch === this.epoch) this.onError(error.message); });
      }
    } catch (error) { replacement.dispose(); if (old && epoch === this.epoch) old.acceptEvents = true; throw error; }
  }
  async prewarmStage(stage, ctx, epoch) {
    if (!stage.latencySamples) return;
    // A suspended audio clock cannot fill delay lines merely by waiting.
    const seconds = Math.min(4, stage.latencySamples / ctx.sampleRate) + 2 * (this.stats.quantum || 128) / ctx.sampleRate;
    const target = ctx.currentTime + seconds, timeout = performance.now() + seconds * 1000 + 1500;
    while (ctx.currentTime < target) {
      if (epoch !== this.epoch || this.ctx !== ctx) throw Error('Graph warmup was cancelled');
      if (performance.now() > timeout) throw Error('Audio clock did not advance while preparing compensated routing');
      await new Promise(resolve => setTimeout(resolve, 16));
    }
  }
  attachExternal(id, node, {latencySamples = 0, output = 0, onParameter, onNote, onPanic, dispose, state = 'active'} = {}) {
    return this.queueOperation(async epoch => {
      if (!this.running || this.mode !== 'AudioWorklet') throw Error('Start the AudioWorklet engine before attaching external audio');
      const described = this.project.nodes.find(n => n.id === id);
      if (!described || (['audio-worklet', 'web-audio'].includes(described.backend) && LOCAL_TYPES.has(described.type))) throw Error('External audio requires a preserved external device in the project');
      if (!node || node.context !== this.ctx) throw Error('External source and rack must use the same AudioContext');
      if (!Number.isInteger(output) || output < 0 || output >= (node.numberOfOutputs ?? 1)) throw Error('Invalid external source output');
      if (!Number.isInteger(latencySamples) || latencySamples < 0 || latencySamples > this.ctx.sampleRate * 4) throw Error('Unsupported external buffering latency');
      if (state !== 'active') throw Error('Attaching an audio source requires explicit active state');
      for (const callback of [onParameter, onNote, onPanic, dispose]) if (callback !== undefined && typeof callback !== 'function') throw Error('External adapter callbacks must be functions');
      if (onNote && !onPanic) throw Error('An external note adapter must provide onPanic to cancel scheduled notes');
      const previous = this.external.get(id), binding = {id, serial: ++this.bindingSerial, epoch, node, latencySamples, output, onParameter, onNote, onPanic, dispose, state, disposed: false, events: [], notes: new Set(), eventGeneration: 0, draining: false, panicBarrier: Promise.resolve(), noteInFlight: null, parameterRunning: false, pendingParameters: null};
      if (previous) this.pendingBindings.set(previous, previous.node !== node);
      this.external.set(id, binding);
      try { await this.replacePrepared(this.project, epoch, async () => {
        if (!previous || previous === binding) return;
        this.disconnectBinding(previous);
        await this.disposeBinding(previous, {disposeAdapter: previous.node !== node}).catch(error => this.onError(error.message));
      }); }
      catch (error) { if (epoch === this.epoch && this.external.get(id) === binding) { if (previous && !previous.disposed) this.external.set(id, previous); else this.external.delete(id); } this.disconnectBinding(binding); throw error; }
      finally { if (previous) this.pendingBindings.delete(previous); }
    });
  }
  attachEventDevice(id, {owner, onNote, onPanic, dispose, state = 'active'} = {}) {
    return this.queueOperation(async epoch => {
      if (!this.running || this.mode !== 'AudioWorklet') throw Error('Start the AudioWorklet engine before attaching an external note device');
      const described = this.project.nodes.find(n => n.id === id);
      if (!described || LOCAL_TYPES.has(described.type) || !portSpecs(described, 'inputs').some(port => port.kind === 'midi') || portSpecs(described, 'outputs').some(port => port.kind === 'audio')) throw Error('Event-only attachment requires an external MIDI-input descriptor with no audio output');
      if (!owner || typeof owner !== 'object' || typeof onNote !== 'function' || typeof onPanic !== 'function' || (dispose !== undefined && typeof dispose !== 'function') || state !== 'active') throw Error('External note attachment requires an owner, note handler and Panic handler');
      const previous = this.external.get(id), binding = {id, serial: ++this.bindingSerial, epoch, owner, eventOnly: true, node: null, latencySamples: 0, latencyMeasured: false, onNote, onPanic, dispose, state, disposed: false, events: [], notes: new Set(), eventGeneration: 0, draining: false, panicBarrier: Promise.resolve(), noteInFlight: null, parameterRunning: false, pendingParameters: null};
      if (previous) this.pendingBindings.set(previous, previous.owner !== owner);
      this.external.set(id, binding);
      try { await this.replacePrepared(this.project, epoch, async () => {
        if (!previous || previous === binding) return;
        await this.disposeBinding(previous, {disposeAdapter: previous.owner !== owner}).catch(error => this.onError(error.message));
      }); }
      catch (error) { if (epoch === this.epoch && this.external.get(id) === binding) { if (previous && !previous.disposed) this.external.set(id, previous); else this.external.delete(id); } throw error; }
      finally { if (previous) this.pendingBindings.delete(previous); }
    });
  }
  detachEventDevice(id, {dispose = true, expectedOwner} = {}) { return this.detachExternal(id, {dispose, expectedOwner, eventOnly: true}); }
  detachExternal(id, {dispose = true, expectedNode, expectedOwner, eventOnly = false} = {}) {
    return this.queueOperation(async epoch => {
      const binding = this.external.get(id); if (!binding || (expectedNode && binding.node !== expectedNode) || (expectedOwner && binding.owner !== expectedOwner) || (eventOnly && !binding.eventOnly)) return;
      this.disconnectBinding(binding); await this.panicBinding(binding);
      if (this.external.get(id) === binding) this.external.delete(id);
      let failure;
      try { await this.replacePrepared(this.project, epoch); } catch (error) { failure = error; }
      if (dispose) await this.disposeBinding(binding).catch(error => { failure ||= error; });
      if (failure) throw failure;
    });
  }
  disconnectBinding(binding) {
    if (binding.eventOnly) return;
    for (const stage of [this.stage, ...this.retiring, ...this.preparing]) if (stage?.node) {
      for (const entry of stage.bindings || []) if (entry.serial === binding.serial) { try { binding.node.disconnect(stage.node, binding.output, entry.index); } catch {} }
    }
  }
  disposeBinding(binding, {disposeAdapter = true} = {}) {
    if (binding.disposePromise) return binding.disposePromise;
    binding.disposed = true; if (binding.state !== 'failed') binding.state = 'disabled'; binding.eventGeneration++; binding.events.length = 0; binding.pendingParameters = null;
    const previous = binding.panicBarrier, inFlight = binding.noteInFlight;
    binding.notes.clear();
    // Terminal cleanup owns this exact adapter even after its map entry or
    // engine epoch has changed. Do not use currentBinding here: that would
    // skip the final note cancellation on Stop or owner replacement.
    binding.disposePromise = (async () => {
      let failure;
      await Promise.allSettled([previous, inFlight]);
      try { if (binding.onPanic) await deadline(Promise.resolve().then(() => binding.onPanic({generation: binding.serial, eventGeneration: binding.eventGeneration, terminal: true})), 1000, 'External terminal Panic timed out'); }
      catch (error) { failure = error; }
      try { if (disposeAdapter) await deadline(Promise.resolve().then(() => binding.dispose?.()), 2000, 'External adapter cleanup timed out'); }
      catch (error) { failure ||= error; }
      if (failure) throw failure;
    })(); return binding.disposePromise;
  }
  currentBinding(binding) { return !!binding && !binding.disposed && binding.epoch === this.epoch && this.external.get(binding.id) === binding; }
  externalStatus(id) {
    const b = this.external.get(id); if (!b) return null;
    const selected = !!this.stage?.acceptEvents && !!this.stage?.bindings?.some(entry => entry.serial === b.serial);
    const state = b.state === 'active' && !selected ? (this.project.nodes.find(n => n.id === id)?.enabled === false ? 'disabled' : 'initializing') : b.state;
    return {state, attached: selected, kind: b.eventOnly ? 'events' : 'audio', latencySamples: b.latencySamples, ...(b.eventOnly ? {physicalLatencyMeasured: false} : {}), generation: b.serial};
  }
  failBinding(binding, error) {
    if (!this.currentBinding(binding)) return;
    binding.state = 'failed'; binding.eventGeneration++; binding.events.length = 0; binding.pendingParameters = null; this.disconnectBinding(binding); this.externalMetrics.faults++;
    this.onError(`External device ${binding.id}: ${error.message || String(error)}. ${binding.eventOnly ? 'Scheduled notes were stopped.' : 'Its audio has been muted.'}`); void this.disposeBinding(binding).catch(() => {});
  }
  queueNote(binding, note, on, velocity, metadata = {}) {
    if (!this.currentBinding(binding) || binding.state !== 'active' || !binding.onNote) return;
    if (on && (this.project.nodes.find(node => node.id === binding.id)?.enabled === false || !this.stage?.acceptEvents || !this.stage?.bindings?.some(entry => entry.serial === binding.serial))) return;
    if (!Number.isInteger(note) || note < 0 || note > 127 || !Number.isFinite(velocity)) { this.externalMetrics.eventDrops++; return; }
    if (binding.events.length >= MAX_EXTERNAL_EVENTS) { this.externalMetrics.eventDrops++; this.panicBinding(binding); return; }
    if (on) binding.notes.add(note); else binding.notes.delete(note);
    binding.events.push({note, on: !!on, velocity: Math.max(0, Math.min(1, velocity)), metadata, generation: binding.eventGeneration}); this.drainNotes(binding);
  }
  async drainNotes(binding) {
    if (binding.draining) return; binding.draining = true;
    try {
      while (binding.events.length && this.currentBinding(binding) && binding.state === 'active') {
        const event = binding.events.shift(); if (event.generation !== binding.eventGeneration) continue;
        await binding.panicBarrier;
        if (!this.currentBinding(binding) || event.generation !== binding.eventGeneration) continue;
        const pending = deadline(Promise.resolve().then(() => {
          if (this.currentBinding(binding) && event.generation === binding.eventGeneration) return binding.onNote?.(event.note, event.on, event.velocity, {...event.metadata, generation: binding.serial, eventGeneration: event.generation});
        }), 1000, 'External note command timed out');
        binding.noteInFlight = pending; try { await pending; } finally { if (binding.noteInFlight === pending) binding.noteInFlight = null; }
      }
    } catch (error) { this.failBinding(binding, error); } finally { binding.draining = false; }
  }
  forwardExternalEvents(message, stage) {
    if (stage !== this.stage || !stage.acceptEvents || stage.epoch !== this.epoch || !Array.isArray(message.events)) return;
    const count = Math.min(MAX_EXTERNAL_EVENTS, message.events.length, Number.isInteger(message.count) ? Math.max(0, message.count) : message.events.length);
    for (let i = 0; i < count; i++) if (message.events[i]?.on && message.events[i].frame < (stage.acceptFromFrame || 0)) return;
    for (let i = 0; i < count; i++) {
      const event = message.events[i], binding = this.external.get(event?.id);
      // A selected old graph can still drain while a replacement owner is
      // staging. Neither its note-on nor its note-off belongs to that owner.
      if (binding && stage.bindings?.some(entry => entry.serial === binding.serial) && Number.isFinite(event.frame)) this.queueNote(binding, event.note, event.on, event.velocity, {frame: event.frame, source: 'sequencer'});
    }
    if (Number.isInteger(message.count) && message.count > count) this.externalMetrics.eventDrops += message.count - count;
  }
  panicBinding(binding) {
    if (!this.currentBinding(binding)) return Promise.resolve();
    const generation = ++binding.eventGeneration; binding.events.length = 0; const notes = [...binding.notes]; binding.notes.clear();
    if (!binding.onPanic) { for (const note of notes) this.queueNote(binding, note, false, 0, {frame: Math.round((this.ctx?.currentTime || 0) * (this.ctx?.sampleRate || 48000)), source: 'panic'}); return Promise.resolve(); }
    const previous = binding.panicBarrier, inFlight = binding.noteInFlight;
    const barrier = Promise.allSettled([previous, inFlight]).then(() => deadline(Promise.resolve().then(() => { if (this.currentBinding(binding)) return binding.onPanic({generation: binding.serial, eventGeneration: generation}); }), 1000, 'External panic command timed out')).catch(error => { this.failBinding(binding, error); });
    binding.panicBarrier = barrier; return barrier;
  }
  async panicExternal() { await Promise.allSettled([...this.external.values()].map(binding => this.panicBinding(binding))); }
  update(node) {
    if (!this.stage) return;
    const binding = this.external.get(node.id); if (binding) { this.updateExternalParameters(binding, node.params); return; }
    if (this.stage.node) for (const [key, value] of Object.entries(node.params)) this.stage.node.port.postMessage({type: 'param', id: node.id, key, value}); else this.stage.reference.update(node);
  }
  async updateExternalParameters(binding, params) {
    if (!this.currentBinding(binding) || binding.state !== 'active' || !binding.onParameter) return;
    binding.pendingParameters = {...params}; if (binding.parameterRunning) return; binding.parameterRunning = true;
    try {
      while (binding.pendingParameters && this.currentBinding(binding) && binding.state === 'active') {
        const next = binding.pendingParameters; binding.pendingParameters = null;
        await deadline(Promise.resolve().then(() => { if (this.currentBinding(binding)) return binding.onParameter(next, {generation: binding.serial}); }), 2000, 'External parameter command timed out');
      }
    } catch (error) { this.failBinding(binding, error); } finally { binding.parameterRunning = false; }
  }
  updateSequence(project = this.project) {
    this.project = project;
    if (this.stage?.node) this.stage.node.port.postMessage({type: 'sequence', project: {tempo: project.tempo, steps: project.steps, nodes: project.nodes.map(n => ({id: n.id, pattern: n.pattern})), automation: project.automation}}); else if (this.stage?.reference) this.stage.reference.project = project;
  }
  setTransport(playing) {
    this.playing = !!playing; this.panic();
    if (playing && this.ctx) this.origin = Math.round((this.ctx.currentTime + 0.02) * this.ctx.sampleRate);
    if (this.stage?.node) this.stage.node.port.postMessage({type: 'transport', playing: this.playing, frame: this.origin}); else if (this.stage?.reference) this.stage.reference.setTransport(this.playing);
    if (!playing) this.onStep(-1);
  }
  noteOn(note, velocity = 0.7, id = null) {
    if (!this.ctx || !this.stage) return;
    const external = this.external.get(id), frame = Math.round((this.ctx.currentTime + 0.004) * this.ctx.sampleRate);
    if (external) { this.queueNote(external, note, true, velocity, {frame, source: 'live'}); return external.serial; }
    if (this.stage.node) this.stage.node.port.postMessage({type: 'note', action: 'on', note, velocity, id, frame}); else this.stage.reference.noteOn(note, velocity, id);
    return null;
  }
  noteOff(note, id = null, expectedGeneration = undefined) {
    if (!this.ctx || !this.stage) return;
    const external = this.external.get(id), frame = Math.round((this.ctx.currentTime + 0.004) * this.ctx.sampleRate);
    if (expectedGeneration !== undefined && (external?.serial ?? null) !== expectedGeneration) return;
    if (external) { this.queueNote(external, note, false, 0, {frame, source: 'live'}); return; }
    if (this.stage.node) this.stage.node.port.postMessage({type: 'note', action: 'off', note, id, frame}); else this.stage.reference.noteOff(note, id);
  }
  panic() { if (this.stage?.node) this.stage.node.port.postMessage({type: 'panic'}); this.stage?.reference?.allNotesOff(); void this.panicExternal(); }
  setSendTap(id = null) {
    return this.queueOperation(async epoch => {
      if (!this.running || this.mode !== 'AudioWorklet') throw Error('Start the AudioWorklet engine before choosing a physical effect send');
      const selected = validateSendTap(this.project, id), previous = {enabled: this.sendEnabled, fallback: this.sendFallbackId, graph: this.sendUsesGraph};
      this.sendEnabled = selected !== null; this.sendFallbackId = selected; this.sendUsesGraph = !!this.project.nodes.find(n => n.type === 'audio-send');
      try { await this.replacePrepared(this.project, epoch); }
      catch (error) { if (epoch === this.epoch) { this.sendEnabled = previous.enabled; this.sendFallbackId = previous.fallback; this.sendUsesGraph = previous.graph; } throw error; }
      return this.getSendTap();
    });
  }
  getSendTap() { return this.running && this.mode === 'AudioWorklet' && this.tapId ? this.sendTap : null; }
  async stop() {
    this.running = false; this.playing = false; this.revision++; this.epoch++;
    const ctx = this.ctx; this.ctx = null; this.mode = 'stopped'; this.unsupportedTypes = [];
    if (ctx) ctx.onstatechange = null;
    for (const stage of [this.stage, ...this.retiring, ...this.preparing]) { try { stage?.dispose(); } catch {} }
    this.stage = null; this.retiring.clear(); this.preparing.clear();
    // A selected old owner remains ours while its replacement is preparing.
    // It may no longer occupy the public device map, but Stop still owns it.
    const bindings = new Map(this.pendingBindings);
    for (const binding of this.external.values()) bindings.set(binding, true);
    this.external.clear(); this.pendingBindings.clear();
    await Promise.allSettled([...bindings].map(([binding, disposeAdapter]) => this.disposeBinding(binding, {disposeAdapter})));
    try { this.analyser?.disconnect(); } catch {} this.analyser = null;
    try { this.sendTap?.disconnect(); } catch {} this.sendTap = null; this.tapId = null; this.sendEnabled = false; this.sendFallbackId = null; this.sendUsesGraph = false;
    if (ctx && ctx.state !== 'closed') await deadline(ctx.close(), 4000, 'Browser audio context did not close promptly'); this.onStep(-1);
  }
}

// Portable reference: main-thread lookahead and built-in Web Audio nodes.
// This is explicitly identified; the convolver and filter are not claimed
// numerically equivalent to the original worklet DSP.
class ReferenceGraph {
  constructor(ctx, project, destination, onStep, onMeter) {
    this.ctx = ctx; this.project = project; this.destination = destination; this.onStep = onStep; this.onMeter = onMeter;
    this.devices = new Map(); this.voices = []; this.playing = false; this.step = 0; this.next = 0; this.alive = true; this.reverbRetiring = new Set();
    this.unsupportedTypes = [...new Set(project.nodes.filter(n => n.enabled !== false && ['audio-worklet', 'web-audio'].includes(n.backend) && n.type === 'fx05').map(n => n.type))];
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
    if (!canRun(n) || n.type === 'fx05') return {input, output, params: {}};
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
      convolution.buffer = this.makeImpulse(p); dry.gain.value = 1 - p.mix; wet.gain.value = p.mix;
      input.connect(dry).connect(output); input.connect(convolution).connect(wet).connect(output); d = {...d, dry, wet, convolution, reverbConfig: {size: p.size, damping: p.damping}, reverbTimer: null};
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
  makeImpulse(p) {
    const c = this.ctx, length = Math.round(c.sampleRate * (0.4 + p.size * 2.5)), impulse = c.createBuffer(2, length, c.sampleRate); let seed = 7141;
    for (let channel = 0; channel < 2; channel++) { const data = impulse.getChannelData(channel); let smooth = 0;
      for (let i = 0; i < length; i++) { seed = (1664525 * seed + 1013904223) >>> 0; smooth += ((seed / 4294967296 * 2 - 1) - smooth) * (1 - p.damping * 0.85); data[i] = smooth * (1 - i / length) ** 3; }
    }
    return impulse;
  }
  scheduleReverb(n, d) {
    clearTimeout(d.reverbTimer); d.reverbTimer = null;
    if (d.reverbConfig.size === n.params.size && d.reverbConfig.damping === n.params.damping) return;
    const next = {size: n.params.size, damping: n.params.damping};
    // Coalesce control motion; construction never runs on the audio thread.
    d.reverbTimer = setTimeout(() => {
      d.reverbTimer = null; if (!this.alive || this.ctx.state === 'closed') return;
      const convolution = this.ctx.createConvolver(), wet = this.ctx.createGain();
      convolution.buffer = this.makeImpulse(next); wet.gain.value = 0;
      d.input.connect(convolution).connect(wet).connect(d.output);
      const old = {convolution: d.convolution, wet: d.wet, input: d.input}, t = this.ctx.currentTime;
      d.convolution = convolution; d.wet = wet; d.reverbConfig = next;
      wet.gain.setValueAtTime(0, t); wet.gain.linearRampToValueAtTime(n.params.mix, t + .04);
      old.wet.gain.cancelScheduledValues(t); old.wet.gain.setValueAtTime(old.wet.gain.value, t); old.wet.gain.linearRampToValueAtTime(0, t + .04);
      this.reverbRetiring.add(old);
      setTimeout(() => { try { old.input.disconnect(old.convolution); old.convolution.disconnect(); old.wet.disconnect(); } catch {} this.reverbRetiring.delete(old); }, 80);
    }, 50);
  }
  apply(n, d) {
    const p = n.params, t = this.ctx.currentTime;
    for (const [key, target] of Object.entries(d.params)) if (Number.isFinite(p[key])) target.setTargetAtTime(n.type === 'mixer' && key === 'level' ? p[key] * Math.SQRT1_2 : p[key], t, 0.012);
    if (d.dry) { d.dry.gain.setTargetAtTime(1 - p.mix, t, 0.012); d.wet.gain.setTargetAtTime(p.mix, t, 0.012); }
    if (d.depth) d.depth.gain.setTargetAtTime(p.depth * 0.007, t, 0.012);
    if (d.shape) { const curve = new Float32Array(1024), amount = 1 + p.amount * 15; for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((2 * i / 1023 - 1) * amount) / Math.sqrt(amount); d.shape.curve = curve; }
  }
  update(n) { const d = this.devices.get(n.id); if (d) { this.apply(n, d); if (d.convolution) this.scheduleReverb(n, d); } }
  start() { this.next = this.ctx.currentTime + 0.04; this.timer = setInterval(() => this.tick(), 20); this.tick(); }
  setTransport(playing) { this.playing = playing; this.step = 0; this.next = this.ctx.currentTime + 0.02; if (!playing) this.allNotesOff(); }
  makeVoice(n, note, velocity, when, duration = null) {
    if (!canRun(n) || !['synth', 'fm'].includes(n.type)) return;
    const c = this.ctx, p = n.params, active = this.voices.filter(v => v.id === n.id);
    if (active.length >= 16) active[0].stop(c.currentTime, true);
    const osc = c.createOscillator(), env = c.createGain();
    osc.type = n.type === 'fm' ? 'sine' : waves[Math.round(p.wave)] || 'sawtooth'; osc.frequency.value = noteHz(note);
    const amp = p.level * velocity, attack = Math.max(0.002, p.attack || 0.008), release = p.release || 0.18;
    env.gain.setValueAtTime(0, when); env.gain.linearRampToValueAtTime(amp, when + attack);
    env.gain.setTargetAtTime(amp * 0.28, when + attack, p.decay || 0.22); if (duration !== null) env.gain.setTargetAtTime(0, when + duration, release / 6.9);
    let mod;
    if (n.type === 'fm') { mod = c.createOscillator(); const amount = c.createGain(); mod.frequency.value = noteHz(note) * p.ratio; amount.gain.value = p.index * noteHz(note); mod.connect(amount).connect(osc.frequency); mod.start(when); if (duration !== null) mod.stop(when + duration + release + 0.02); }
    osc.connect(env).connect(this.devices.get(n.id).output); osc.start(when); if (duration !== null) osc.stop(when + duration + release + 0.02);
    const voice = {id: n.id, note, stop: (at, immediate = false) => {
      try {
        if (env.gain.cancelAndHoldAtTime) env.gain.cancelAndHoldAtTime(at); else env.gain.cancelScheduledValues(at);
        env.gain.setTargetAtTime(0, at, 0.015); osc.stop(at + (immediate ? 0 : 0.15)); mod?.stop(at + (immediate ? 0 : 0.15));
        if (immediate) { osc.disconnect(); env.disconnect(); mod?.disconnect(); this.voices = this.voices.filter(v => v !== voice); }
      } catch {}
    }};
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
    for (const d of this.devices.values()) { clearTimeout(d.reverbTimer); try { d.osc?.stop(); d.convolution?.disconnect(); d.input?.disconnect(); d.output?.disconnect(); } catch {} }
    for (const old of this.reverbRetiring) { try { old.input.disconnect(old.convolution); old.convolution.disconnect(); old.wet.disconnect(); } catch {} } this.reverbRetiring.clear();
  }
}
