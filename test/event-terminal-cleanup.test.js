import test from 'node:test';
import assert from 'node:assert/strict';
import {RackAudio} from '../src/audio.js';
import {defaultProject} from '../src/graph.js';

class Parameter {
  constructor() { this.value = 0; }
  cancelScheduledValues() {}
  setValueAtTime(value) { this.value = value; }
  linearRampToValueAtTime(value) { this.value = value; }
}
class NodeFixture {
  constructor() { this.gain = new Parameter(); }
  connect(node) { return node; }
  disconnect() {}
}
class WorkletFixture extends NodeFixture {
  static autoReady = true;
  static latest;
  constructor() {
    super(); WorkletFixture.latest = this;
    this.port = {postMessage() {}, close() {}, onmessage: null};
    if (WorkletFixture.autoReady) queueMicrotask(() => this.ready());
  }
  ready() { this.port.onmessage?.({data: {type: 'ready'}}); }
}
const originalWorklet = globalThis.AudioWorkletNode;
globalThis.AudioWorkletNode = WorkletFixture;
test.after(() => { globalThis.AudioWorkletNode = originalWorklet; });
const turn = () => new Promise(resolve => setImmediate(resolve));
async function setup() {
  const project = defaultProject();
  project.nodes.push({id: 'physical', type: 'midi-output', backend: 'web-midi', enabled: true, params: {}, ports: {inputs: [{id: 'notes', kind: 'midi'}], outputs: []}});
  const engine = new RackAudio(project);
  engine.ctx = {sampleRate: 48000, currentTime: 0, state: 'running', createGain: () => new NodeFixture(), async close() { this.state = 'closed'; }};
  engine.analyser = new NodeFixture(); engine.sendTap = new NodeFixture(); engine.running = true; engine.mode = 'AudioWorklet'; engine.epoch = 1;
  WorkletFixture.autoReady = true; await engine.replaceProject(project); return engine;
}

test('Stop cancels held physical notes when the event adapter has no optional dispose callback', async () => {
  const engine = await setup(); let panics = 0;
  await engine.attachEventDevice('physical', {owner: {}, onNote() {}, onPanic() { panics++; }});
  engine.noteOn(60, .7, 'physical'); await turn(); const before = panics;
  await engine.stop(); assert.equal(panics, before + 1);
});

test('replacing physical output ownership cancels notes belonging to the previous owner', async () => {
  const engine = await setup(); let firstPanics = 0;
  await engine.attachEventDevice('physical', {owner: {}, onNote() {}, onPanic() { firstPanics++; }});
  engine.noteOn(60, .7, 'physical'); await turn(); const before = firstPanics;
  await engine.attachEventDevice('physical', {owner: {}, onNote() {}, onPanic() {}});
  const after = firstPanics; await engine.stop(); assert.equal(after, before + 1);
});

test('old selected-stage note-offs cannot reach a replacement owner awaiting preparation', async () => {
  const engine = await setup(), received = [];
  await engine.attachEventDevice('physical', {owner: {}, onNote() {}, onPanic() {}});
  const old = engine.stage; WorkletFixture.autoReady = false;
  const replacing = engine.attachEventDevice('physical', {owner: {}, onNote: (...args) => received.push(args), onPanic() {}});
  await turn();
  engine.forwardExternalEvents({count: 2, events: [{id: 'physical', note: 60, on: true, velocity: .7, frame: 100}, {id: 'physical', note: 60, on: false, velocity: 0, frame: 4000}]}, old);
  await turn(); const duringPreparation = [...received];
  WorkletFixture.latest.ready(); await replacing; await engine.stop(); WorkletFixture.autoReady = true;
  assert.deepEqual(duringPreparation, []);
});

test('same-owner reattachment waits for the old note before Panic without closing its transport', async () => {
  const engine = await setup(), owner = {}, calls = []; let release, disposed = 0;
  const held = new Promise(resolve => { release = resolve; });
  await engine.attachEventDevice('physical', {owner, onNote: async () => { calls.push('note:start'); await held; calls.push('note:done'); }, onPanic: () => { calls.push('old:panic'); }, dispose: () => { disposed++; }});
  calls.length = 0; engine.noteOn(60, .7, 'physical'); await turn();
  const replacing = engine.attachEventDevice('physical', {owner, onNote() {}, onPanic: () => { calls.push('new:panic'); }, dispose: () => { disposed++; }});
  await turn(); const beforeRelease = [...calls]; release(); await replacing;
  const afterReplacement = [...calls], beforeStop = disposed; await engine.stop();
  assert.deepEqual(beforeRelease, ['note:start']);
  assert.deepEqual(afterReplacement, ['note:start', 'note:done', 'old:panic', 'new:panic']);
  assert.equal(beforeStop, 0); assert.equal(disposed, 1);
});

test('Stop during replacement preparation still cancels the previously selected physical owner', async () => {
  const engine = await setup(); let oldPanics = 0, oldDisposed = 0;
  await engine.attachEventDevice('physical', {owner: {}, onNote() {}, onPanic() { oldPanics++; }, dispose() { oldDisposed++; }});
  engine.noteOn(60, .7, 'physical'); await turn(); const before = oldPanics;
  WorkletFixture.autoReady = false;
  const replacing = engine.attachEventDevice('physical', {owner: {}, onNote() {}, onPanic() {}});
  replacing.catch(() => {}); await turn(); await engine.stop(); await assert.rejects(replacing, /replaced|stopped|cancelled/);
  WorkletFixture.autoReady = true;
  assert.equal(oldPanics, before + 1); assert.equal(oldDisposed, 1);
});

test('a held live key release cannot cancel a newer owner under the same saved device ID', async () => {
  const engine = await setup(), received = [];
  await engine.attachEventDevice('physical', {owner: {}, onNote() {}, onPanic() {}});
  const oldGeneration = engine.noteOn(60, .7, 'physical'); await turn();
  await engine.attachEventDevice('physical', {owner: {}, onNote: (note, on) => received.push({note, on}), onPanic() {}});
  const newGeneration = engine.noteOn(60, .7, 'physical'); await turn();
  engine.noteOff(60, 'physical', oldGeneration); await turn();
  assert.deepEqual(received, [{note: 60, on: true}]);
  engine.noteOff(60, 'physical', newGeneration); await turn();
  assert.deepEqual(received, [{note: 60, on: true}, {note: 60, on: false}]);
  await engine.stop();
});
