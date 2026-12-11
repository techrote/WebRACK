// Explicit browser-test replacement for Web MIDI. No physical output or PCM.
const fixture = window.__midiFixture = {
  accessCalls: 0, permissions: [], opens: 0, closes: 0, clears: 0,
  history: [], queue: [], active: new Set(), frames: [], contexts: [], worklets: [], pcmSources: 0,
  physicalCalls: {serial: 0, hid: 0, capture: 0, output: 0}
};
fixture.flush = () => {
  const now = performance.now();
  while (fixture.queue.length && fixture.queue[0].timestamp <= now) {
    const [command, note, velocity] = fixture.queue.shift().bytes;
    if (command === 0x90 && velocity) fixture.active.add(note);
    else if (command === 0x80 || command === 0x90) fixture.active.delete(note);
  }
  return {pending: fixture.queue.length, active: [...fixture.active]};
};
const access = new EventTarget(); access.inputs = new Map();
const output = {
  id: 'explicit-midi-fixture', name: 'TEST FIXTURE / NOT HARDWARE', manufacturer: 'WebRACK deterministic fixture',
  version: '1', type: 'output', state: 'connected', connection: 'closed',
  async open() { fixture.opens++; this.connection = 'open'; access.dispatchEvent(new Event('statechange')); return this; },
  async close() { fixture.flush(); fixture.closes++; fixture.queue.length = 0; this.connection = 'closed'; access.dispatchEvent(new Event('statechange')); return this; },
  send(bytes, timestamp) {
    if (this.state !== 'connected') throw new DOMException('Fixture disconnected', 'InvalidStateError');
    if (fixture.history.length >= 4096) throw Error('Fixture receipt bound exceeded');
    const now = performance.now(), when = timestamp === undefined || timestamp <= now ? now : timestamp;
    const event = {bytes: [...bytes], timestamp: when, suppliedTimestamp: timestamp ?? null, sentAt: now};
    fixture.history.push(event); fixture.queue.push(event); fixture.queue.sort((a, b) => a.timestamp - b.timestamp); fixture.flush();
  },
  clear() { fixture.flush(); fixture.clears++; fixture.queue.length = 0; }
};
access.outputs = new Map([[output.id, output]]); fixture.port = output;
fixture.unplug = () => { output.state = 'disconnected'; output.connection = 'pending'; access.dispatchEvent(new Event('statechange')); };
fixture.replug = () => { output.state = 'connected'; access.dispatchEvent(new Event('statechange')); };
Object.defineProperty(navigator, 'requestMIDIAccess', {configurable: true, value: async options => {
  fixture.accessCalls++; fixture.permissions.push(options); return access;
}});
for (const [owner, key, name] of [[navigator.serial, 'requestPort', 'serial'], [navigator.hid, 'requestDevice', 'hid'],
  [navigator.mediaDevices, 'getUserMedia', 'capture'], [navigator.mediaDevices, 'selectAudioOutput', 'output']]) {
  if (owner && typeof owner[key] === 'function') Object.defineProperty(owner, key, {configurable: true, value: () => {
    fixture.physicalCalls[name]++; throw Error('Physical API forbidden in MIDI fixture');
  }});
}
const NativeContext = window.AudioContext, NativeWorklet = window.AudioWorkletNode;
window.AudioContext = class extends NativeContext {
  constructor(options) {
    super(options); fixture.contexts.push(this);
    const analyser = this.createAnalyser.bind(this), source = this.createMediaStreamSource.bind(this);
    this.createAnalyser = () => { const node = analyser(); if (!fixture.master || fixture.master.context !== this) fixture.master = node; return node; };
    this.createMediaStreamSource = (...args) => { fixture.pcmSources++; return source(...args); };
  }
};
window.AudioWorkletNode = class extends NativeWorklet {
  constructor(context, name, options) {
    super(context, name, options); fixture.worklets.push({name, numberOfInputs: options?.numberOfInputs,
      externalInputs: options?.processorOptions?.externalInputs || [], externalEventIds: options?.processorOptions?.externalEventIds || []});
  }
};
fixture.masterPeak = () => {
  if (!fixture.master) return 0;
  const data = new Float32Array(fixture.master.fftSize); fixture.master.getFloatTimeDomainData(data);
  let peak = 0; for (const sample of data) peak = Math.max(peak, Math.abs(sample)); return peak;
};
