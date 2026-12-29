/** Explicitly selected standard MIDI output. No SysEx or firmware identity claim.
 * Scheduling uses DOM performance timestamps; physical MIDI/audio latency remains
 * unmeasured. One instance owns one output and only its own note messages.
 */
export const MIDI_MAX_PENDING = 256;
export const MIDI_MAX_AHEAD_MS = 1000;
export const MIDI_MAX_OWNERS_PER_PITCH = 16;
export const MIDI_OPERATION_TIMEOUT_MS = 8000;
function midiDeadline(promise,timeoutMs,label){
  let timer;
  return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error(label+' timed out')),timeoutMs);
  })]).finally(()=>clearTimeout(timer));
}

/** Translate an absolute AudioContext sample frame into the Web MIDI timebase. */
export function audioFrameTimestamp(context, frame, {now = performance.now(), maxAheadMs = MIDI_MAX_AHEAD_MS} = {}) {
  if (!context || context.state !== 'running') throw Error('A running audio context is required for MIDI scheduling');
  if (!Number.isSafeInteger(frame) || frame < 0 || !Number.isFinite(context.sampleRate) || context.sampleRate <= 0 || !Number.isFinite(context.currentTime)) throw Error('Invalid audio frame or context clock');
  if (!Number.isFinite(now) || now < 0 || !Number.isFinite(maxAheadMs) || maxAheadMs <= 0 || maxAheadMs > MIDI_MAX_AHEAD_MS) throw Error('Invalid MIDI clock limits');
  const eventTime = frame / context.sampleRate;
  let timestamp = now + (eventTime - context.currentTime) * 1000, mode = 'current-time-estimate';
  try {
    const clock = context.getOutputTimestamp?.();
    // The API returns two zeroes before the output has processed its first block.
    // Stale/invalid anchors are not used to schedule a burst in another epoch.
    if (clock && Number.isFinite(clock.contextTime) && clock.contextTime >= 0 && Number.isFinite(clock.performanceTime) && clock.performanceTime > 0 &&
        clock.contextTime <= context.currentTime + 1 / context.sampleRate && clock.performanceTime <= now + 20 && now - clock.performanceTime <= 1000) {
      timestamp = clock.performanceTime + (eventTime - clock.contextTime) * 1000;
      mode = 'output-timestamp';
    }
  } catch { /* A currentTime estimate remains explicit in diagnostics. */ }
  if (!Number.isFinite(timestamp) || timestamp > now + maxAheadMs) throw Error('MIDI event exceeds the bounded scheduling horizon');
  return {timestamp: Math.max(now, timestamp), mode, lateMs: Math.max(0, now - timestamp)};
}

export class HardwareMidiOutput {
  constructor({navigator = globalThis.navigator, onChange = () => {}, performance = globalThis.performance,
    maxPending = MIDI_MAX_PENDING, maxAheadMs = MIDI_MAX_AHEAD_MS,
    operationTimeoutMs = MIDI_OPERATION_TIMEOUT_MS} = {}) {
    if (!Number.isInteger(maxPending) || maxPending < 1 || maxPending > MIDI_MAX_PENDING || !Number.isFinite(maxAheadMs) || maxAheadMs <= 0 || maxAheadMs > MIDI_MAX_AHEAD_MS) throw Error('Invalid bounded MIDI limits');
    if (!Number.isInteger(operationTimeoutMs) || operationTimeoutMs < 10 || operationTimeoutMs > 30000) throw Error('Invalid MIDI operation deadline');
    this.operationTimeoutMs = operationTimeoutMs;
    this.navigator = navigator; this.onChange = onChange; this.performance = performance;
    this.maxPending = maxPending; this.maxAheadMs = maxAheadMs;
    this.access = null; this.output = null; this.notes = new Set(); this.noteCounts = new Map(); this.pending = [];
    this.opening = null; this.portClosures = new WeakMap();
    this.generation = 0; this.eventGeneration = 0; this.status = 'disconnected'; this.lastError = '';
    this.stats = {messages: 0, scheduled: 0, lateEvents: 0, maxLateMs: 0, queueDrops: 0, invalidEvents: 0,
      panics: 0, clearFailures: 0, sendFailures: 0, clockFallbacks: 0, timestampMode: 'not scheduled'};
    this.handleState = () => {
      if (this.output?.state === 'disconnected') {
        const old = this.output; this.output = null; this.generation++; this.eventGeneration++;
        try { old.clear?.(); } catch { this.stats.clearFailures++; }
        this.notes.clear(); this.noteCounts.clear(); this.pending.length = 0; this.status = 'disconnected';
        // Closing the disconnected port cancels its implicit pending reopen.
        void this.closePort(old).catch(() => {});
        this.emit({reason: 'Selected MIDI output unplugged; reconnect explicitly'});
      }
    };
  }
  now() {
    const now = this.performance?.now();
    if (!Number.isFinite(now) || now < 0) throw Error('DOM performance clock unavailable');
    return now;
  }
  reap(now = this.now()) {
    let count = 0;
    while (count < this.pending.length && this.pending[count].timestamp <= now) {
      const event = this.pending[count++];
      this.applyNoteCount(event.note, event.on);
    }
    if (count) this.pending.splice(0, count);
  }
  applyNoteCount(note, on) {
    const count = this.noteCounts.get(note) || 0;
    const next = on ? count + 1 : Math.max(0, count - 1);
    if (next) { this.noteCounts.set(note, next); this.notes.add(note); }
    else { this.noteCounts.delete(note); this.notes.delete(note); }
  }
  snapshot() {
    this.reap();
    const output = this.output;
    return {status: this.status, generation: this.generation, eventGeneration: this.eventGeneration,
      output: output ? {id: String(output.id || '').slice(0, 512), name: String(output.name || 'Unnamed MIDI output').slice(0, 160),
        manufacturer: String(output.manufacturer || '').slice(0, 160), version: String(output.version || '').slice(0, 160)} : null,
      pendingEvents: this.pending.length, ownedNotes: this.notes.size, ownedNoteInstances: [...this.noteCounts.values()].reduce((a,b)=>a+b,0), maxPending: this.maxPending, maxAheadMs: this.maxAheadMs,
      stats: {...this.stats}, lastError: this.lastError, channel: 1, audioConnected: false,
      physicalLatencyMs: null, firmwareIdentity: 'not authenticated by Web MIDI'};
  }
  emit(extra = {}) {
    const data = {...this.snapshot(), ...extra};
    try { Promise.resolve(this.onChange(data)).catch(() => {}); } catch {}
  }
  async request() {
    if (this.access) return this.outputs();
    if (!this.navigator?.requestMIDIAccess) throw Error('Web MIDI unavailable in this browser');
    const generation = this.generation;
    const access = await midiDeadline(this.navigator.requestMIDIAccess({sysex: false}), this.operationTimeoutMs, 'MIDI permission');
    if (generation !== this.generation) throw Error('MIDI access request cancelled');
    this.access?.removeEventListener('statechange', this.handleState); this.access = access;
    this.access.addEventListener('statechange', this.handleState); return this.outputs();
  }
  outputs() {
    return this.access ? [...this.access.outputs.values()].map(output => ({id: output.id, name: output.name || 'Unnamed MIDI output', manufacturer: output.manufacturer || '', state: output.state})) : [];
  }
  closePort(output) {
    const pending = this.portClosures.get(output); if (pending) return pending;
    let closing;
    try { closing = Promise.resolve(output.close()); } catch (error) { closing = Promise.reject(error); }
    const tracked = closing.finally(() => { if (this.portClosures.get(output) === tracked) this.portClosures.delete(output); });
    this.portClosures.set(output, tracked); return tracked;
  }
  async retireOpen(output, opening) {
    if (this.opening === opening) this.opening = null;
    // A newer explicit selection may own the same MIDIPort object, either
    // already open or still opening. A stale completion owns neither lifetime.
    if (this.output !== output && this.opening?.output !== output) {
      try { await this.closePort(output); } catch {}
    }
  }
  async select(id) {
    if (!this.access) throw Error('Allow MIDI access first');
    const output = this.access.outputs.get(id);
    if (!output || output.state !== 'connected') throw Error('MIDI output not connected');
    const generation = this.generation + 1;
    await this.disconnect(); if (generation !== this.generation) throw Error('MIDI selection cancelled');
    // A previous close may still be pending even though output was cleared.
    // Reopening waits for that port-specific close instead of racing its result.
    const closing = this.portClosures.get(output);
    if (closing) {
      try { await midiDeadline(closing,this.operationTimeoutMs,'Previous MIDI output close'); }
      catch { throw Error('Previous MIDI output close is still pending; reconnect only after it finishes'); }
    }
    if (generation !== this.generation || output.state !== 'connected') throw Error('MIDI selection cancelled or output disconnected');
    const opening = {output, generation}; this.opening = opening;
    const openingPromise = Promise.resolve().then(()=>output.open());
    try { await midiDeadline(openingPromise,this.operationTimeoutMs,'MIDI output open'); }
    catch (error) {
      if (error.message === 'MIDI output open timed out') {
        // Web MIDI has no cancellation for an in-flight open. Retire it after
        // its eventual completion without touching a newer explicit owner.
        if (this.opening === opening) { this.opening = null; this.generation++; }
        void openingPromise.then(()=>this.retireOpen(output,opening)).catch(()=>{});
      } else await this.retireOpen(output, opening);
      throw error;
    }
    if (generation !== this.generation || output.state !== 'connected') {
      await this.retireOpen(output, opening);
      throw Error('MIDI selection cancelled or output disconnected');
    }
    if (this.opening === opening) this.opening = null;
    this.output = output; this.status = 'connected-unqualified'; this.lastError = '';
    this.emit({name: output.name}); return this.snapshot();
  }
  checkOutput() {
    if (!this.output || this.output.state !== 'connected') throw Error('Select a connected MIDI output');
    return this.output;
  }
  requeueWith(output, added, now) {
    // A live note may overlap an already timestamped sequencer release.
    // Rebuild the bounded host queue in chronological order instead of either
    // prematurely sending Note Off or refusing a legitimate live performance.
    const candidate = [...this.pending, added].sort((a,b)=>a.timestamp-b.timestamp);
    const counts = new Map(this.noteCounts);
    for (const event of candidate) {
      const count = counts.get(event.note) || 0;
      if (event.on && count >= MIDI_MAX_OWNERS_PER_PITCH) throw Error('MIDI per-pitch ownership limit reached');
      event.transmitted = event.on ? count === 0 : count <= 1;
      const next = event.on ? count + 1 : Math.max(0,count - 1);
      if(next) counts.set(event.note,next); else counts.delete(event.note);
    }
    try {
      output.clear();
      for (const event of candidate) if(event.transmitted) {
        output.send([event.on ? 0x90 : 0x80,event.note,event.on ? event.velocity : 0],
          event.timestamp > now ? event.timestamp : undefined);
        this.stats.messages++;
        if(event.timestamp>now)this.stats.scheduled++;
      }
    }catch(error){
      if(added.on)this.notes.add(added.note);
      this.stats.sendFailures++;this.lastError=error.message;
      try{this.panic();}catch{}
      throw error;
    }
    if(added.timestamp<=now)this.applyNoteCount(added.note,added.on);
    this.pending=candidate.filter(event=>event.timestamp>now);
  }
  sendNote(note, velocity = 100, on = true, {timestamp} = {}) {
    const output = this.checkOutput();
    if (!Number.isInteger(note) || note < 0 || note > 127 || !Number.isInteger(velocity) || velocity < 0 || velocity > 127 || typeof on !== 'boolean') {
      this.stats.invalidEvents++; throw Error('Invalid note event');
    }
    const now = this.now(); this.reap(now);
    if (timestamp !== undefined && (!Number.isFinite(timestamp) || timestamp < 0 || timestamp > now + this.maxAheadMs)) {
      this.stats.invalidEvents++; throw Error('Invalid or excessive MIDI timestamp');
    }
    const when = timestamp === undefined ? now : Math.max(now, timestamp), noteOn = on && velocity > 0;
    if (when > now && typeof output.clear !== 'function') throw Error('This MIDI output cannot cancel scheduled messages');
    if (when > now && this.pending.length >= this.maxPending) {
      this.stats.queueDrops++; this.panic(); throw Error('Bounded MIDI schedule is full; owned notes were released');
    }
    // Web MIDI does not identify note instances. Aggregate repeated pitches so
    // an earlier note-off cannot prematurely silence a second owned note.
    // Timed batches may require a bounded host clear/requeue on overlap.
    let projected = this.noteCounts.get(note) || 0;
    let lastPitchTime = -Infinity;
    for (const event of this.pending) if (event.note === note) {
      projected = event.on ? projected + 1 : Math.max(0, projected - 1);
      lastPitchTime = event.timestamp;
    }
    if (when < lastPitchTime) {
      if (typeof output.clear !== 'function') throw Error('This MIDI output cannot reconcile scheduled pitch overlap');
      this.requeueWith(output,{timestamp:when,note,on:noteOn,velocity:noteOn?velocity:0},now);
      return when;
    }
    if (noteOn && projected >= MIDI_MAX_OWNERS_PER_PITCH) throw Error('MIDI per-pitch ownership limit reached');
    const transmit = noteOn ? projected === 0 : projected <= 1;
    if (transmit) {
      try { output.send([noteOn ? 0x90 : 0x80, note, noteOn ? velocity : 0], timestamp === undefined ? undefined : when); }
      catch (error) {
        // A failed host send has no physical acknowledgement. Include a possibly
        // started owned note in the cleanup attempt, without broadcasting CC panic.
        if (noteOn) this.notes.add(note);
        this.stats.sendFailures++; this.lastError = error.message;
        try { this.panic(); } catch {}
        throw error;
      }
      this.stats.messages++;
    }
    if (when > now) {
      const event = {timestamp: when, note, on: noteOn, velocity: noteOn ? velocity : 0, transmitted: transmit};
      let index = this.pending.length;
      while (index > 0 && this.pending[index - 1].timestamp > when) index--;
      this.pending.splice(index, 0, event);
      if (transmit) this.stats.scheduled++;
    } else this.applyNoteCount(note, noteOn);
    return when;
  }
  sendNoteAtFrame(note, velocity, on, {context, frame} = {}) {
    const mapped = audioFrameTimestamp(context, frame, {now: this.now(), maxAheadMs: this.maxAheadMs});
    this.stats.timestampMode = mapped.mode;
    if (mapped.mode === 'current-time-estimate') this.stats.clockFallbacks++;
    if (mapped.lateMs > 0) { this.stats.lateEvents++; this.stats.maxLateMs = Math.max(this.stats.maxLateMs, mapped.lateMs); }
    return this.sendNote(note, velocity, on, {timestamp: mapped.timestamp});
  }
  setPreset(preset) {
    const output = this.checkOutput();
    if (!Number.isInteger(preset) || preset < 0 || preset > 127) throw Error('Invalid preset');
    output.send([0xc0, preset]); this.stats.messages++;
  }
  panic() {
    const output = this.output; this.reap(); this.eventGeneration++; this.stats.panics++;
    const owned = new Set(this.notes);
    for (const event of this.pending) if (event.on) owned.add(event.note);
    let failure = null;
    if (output) {
      try { output.clear?.(); } catch (error) { failure = error; this.stats.clearFailures++; }
      if (output.state === 'connected') for (const note of owned) {
        try { output.send([0x80, note, 0]); this.stats.messages++; }
        catch (error) { failure ||= error; this.stats.sendFailures++; }
      }
    }
    this.notes.clear(); this.noteCounts.clear(); this.pending.length = 0;
    if (failure) { this.lastError = failure.message; throw failure; }
  }
  async disconnect() {
    this.generation++; this.opening = null;
    const output = this.output;
    try { this.panic(); } catch {}
    this.output = null; this.status = 'disconnected'; this.emit({reason: 'MIDI output released'});
    if (output) {
      try { await midiDeadline(this.closePort(output),this.operationTimeoutMs,'MIDI output close'); }
      catch(error) { this.lastError = error.message; }
    }
  }
  async destroy() {
    await this.disconnect(); this.access?.removeEventListener('statechange', this.handleState); this.access = null;
  }
}
