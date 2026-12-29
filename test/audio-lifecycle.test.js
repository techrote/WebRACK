import test from 'node:test';
import assert from 'node:assert/strict';
import {RackAudio} from '../src/audio.js';
import {defaultProject, cable} from '../src/graph.js';

class Parameter {
  constructor(value = 0) { this.value = value; }
  setValueAtTime(value) { this.value = value; }
  linearRampToValueAtTime(value) { this.value = value; }
  setTargetAtTime(value) { this.value = value; }
  cancelScheduledValues() {}
}
class AudioNodeFixture {
  constructor(context, outputs = 1) { this.context = context; this.numberOfOutputs = outputs; this.connections = []; this.gain = new Parameter(); this.disconnected = false; }
  connect(target, output = 0, input = 0) { if (this.rejectConnect) throw Error('Source was closed during attachment'); this.connections.push({target, output, input}); return target; }
  disconnect(target, output, input) { this.disconnected = true; this.connections = target ? this.connections.filter(c => !(c.target === target && (output === undefined || c.output === output) && (input === undefined || c.input === input))) : []; }
}
class ContextFixture {
  constructor() { this.sampleRate = 48000; this.currentTime = 0; this.state = 'running'; this.nodes = []; this.destination = new AudioNodeFixture(this); this.audioWorklet = {addModule: async () => {}}; }
  createGain() { const node = new AudioNodeFixture(this); this.nodes.push(node); return node; }
  createAnalyser() { return this.createGain(); }
  createMediaStreamDestination() { const n = this.createGain(); n.stream = {}; return n; }
  async resume() { this.state = 'running'; }
  async close() { this.state = 'closed'; }
}
class WorkletFixture extends AudioNodeFixture {
  static created = []; static autoReady = true;
  constructor(context, name, options) {
    super(context, options.numberOfOutputs); this.options = options; this.messages = []; this.port = {onmessage: null, postMessage: message => this.messages.push(message), close: () => { this.closed = true; }};
    WorkletFixture.created.push(this); if (WorkletFixture.autoReady) queueMicrotask(() => this.ready());
  }
  ready() { this.port.onmessage?.({data: {type: 'ready'}}); }
}
const oldNode = globalThis.AudioWorkletNode; globalThis.AudioWorkletNode = WorkletFixture;
test.after(() => { globalThis.AudioWorkletNode = oldNode; });
const turn = () => new Promise(resolve => setImmediate(resolve));
const externalNode = id => ({id, type: 'fixture', backend: 'usb-audio', params: {}, ports: {inputs: [], outputs: [{id: 'out', kind: 'audio', channels: 2}]}});
const eventNode = id => ({id,type:'midi-output',backend:'web-midi',enabled:true,params:{},ports:{inputs:[{id:'notes',kind:'midi',maxConnections:1}],outputs:[]}});
function setup() {
  WorkletFixture.autoReady = true;
  const project = defaultProject(); project.nodes.push(externalNode('external_a'), externalNode('external_b')); project.edges.push(cable('external_a', 'out'), cable('external_b', 'out'));
  const engine = new RackAudio(project), context = new ContextFixture(); engine.ctx = context; engine.epoch = 1;
  engine.running = true; engine.mode = 'AudioWorklet'; engine.analyser = context.createGain(); engine.sendTap = context.createGain(); return {engine, context, project};
}

test('failed source connection disposes the whole staged graph and restores the binding map', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const old = engine.stage, bad = new AudioNodeFixture(context); bad.rejectConnect = true; const before = context.nodes.length;
  await assert.rejects(engine.attachExternal('external_a', bad), /Source was closed/);
  assert.equal(engine.stage, old); assert.equal(engine.external.has('external_a'), false); assert.equal(engine.preparing.size, 0);
  assert.ok(context.nodes.slice(before).every(node => node.disconnected)); assert.equal(WorkletFixture.created.at(-1).closed, true); await engine.stop();
});
test('concurrent attachments are serialized without rolling back a later graph', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); WorkletFixture.autoReady = false;
  const a = engine.attachExternal('external_a', new AudioNodeFixture(context)), b = engine.attachExternal('external_b', new AudioNodeFixture(context));
  await turn(); assert.equal(engine.external.size, 1); WorkletFixture.created.at(-1).ready(); await a; await turn(); WorkletFixture.created.at(-1).ready(); await b;
  assert.deepEqual([...engine.external.keys()], ['external_a', 'external_b']); assert.deepEqual(engine.stage.externalIds, ['external_a', 'external_b']); await engine.stop(); WorkletFixture.autoReady = true;
});
test('shutdown cancels a graph that is awaiting readiness and rejects stale attachment callbacks', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); WorkletFixture.autoReady = false;
  const pending = engine.attachExternal('external_a', new AudioNodeFixture(context)); pending.catch(() => {}); await turn(); const node = WorkletFixture.created.at(-1); await engine.stop(); await assert.rejects(pending, /stopped|cancelled/); node.ready();
  assert.equal(engine.ctx, null); assert.equal(engine.stage, null); assert.equal(engine.external.size, 0); assert.equal(node.closed, true); WorkletFixture.autoReady = true;
});
test('detach disconnects the actual source even when replacement preparation fails', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const source = new AudioNodeFixture(context); await engine.attachExternal('external_a', source); assert.ok(source.connections.length > 0);
  engine.prepare = async () => { throw Error('Preparation fixture failure'); };
  await assert.rejects(engine.detachExternal('external_a', {dispose: false}), /Preparation fixture/); assert.equal(engine.external.has('external_a'), false); assert.equal(source.connections.length, 0); await engine.stop();
});
test('expectedNode prevents a stale detach from disconnecting a replacement device', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const old = new AudioNodeFixture(context), replacement = new AudioNodeFixture(context);
  await engine.attachExternal('external_a', old); await engine.attachExternal('external_a', replacement); await engine.detachExternal('external_a', {expectedNode: old});
  assert.equal(engine.external.get('external_a').node, replacement); assert.ok(replacement.connections.some(c => c.target === engine.stage.node)); await engine.stop();
});
test('synchronous parameter callback failure is contained, muted and reported', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const source = new AudioNodeFixture(context), errors = []; let disposed = 0; engine.onError = error => errors.push(error);
  await engine.attachExternal('external_a', source, {onParameter: () => { throw Error('Parameter fixture failure'); }, dispose: () => { disposed++; }});
  assert.doesNotThrow(() => engine.update({id: 'external_a', params: {gain: .4}})); await turn(); await turn();
  assert.equal(engine.externalStatus('external_a').state, 'failed'); assert.equal(source.connections.length, 0); assert.equal(disposed, 1); assert.ok(errors.some(e => e.includes('Parameter fixture failure'))); await engine.stop(); assert.equal(disposed, 1);
});
test('synchronous adapter disposal cannot roll back a successfully selected project', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const errors = []; engine.onError = message => errors.push(message);
  await engine.attachExternal('external_a', new AudioNodeFixture(context), {dispose: () => { throw Error('Dispose fixture failure'); }});
  const next = structuredClone(project); next.nodes = next.nodes.filter(n => n.id !== 'external_a'); next.edges = next.edges.filter(e => e.from !== 'external_a');
  await engine.replaceProject(next); await turn(); assert.equal(engine.project, next); assert.equal(engine.external.has('external_a'), false); assert.ok(errors.some(e => e.includes('Dispose fixture failure'))); await engine.stop();
});
test('external MIDI needs a panic handler and forwards only the counted current-stage events', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const messages = []; let panics = 0;
  await assert.rejects(engine.attachExternal('external_a', new AudioNodeFixture(context), {onNote: () => {}}), /onPanic/);
  await engine.attachExternal('external_a', new AudioNodeFixture(context), {onNote: (...args) => messages.push(args), onPanic: () => { panics++; }}); const old = engine.stage;
  engine.forwardExternalEvents({count: 2, events: [{id: 'external_a', note: 60, on: true, velocity: .8, frame: 100}, {id: 'external_a', note: 60, on: false, velocity: 0, frame: 500}, {id: 'external_a', note: 99, on: true, velocity: 1, frame: 0}]}, old);
  await turn(); await turn(); assert.deepEqual(messages.map(m => [m[0], m[1], m[3].frame]), [[60, true, 100], [60, false, 500]]); engine.panic(); await turn(); assert.ok(panics >= 2);
  await engine.replaceProject(structuredClone(project)); engine.forwardExternalEvents({count: 1, events: [{id: 'external_a', note: 77, on: true, velocity: 1, frame: 0}]}, old); await turn(); assert.equal(messages.some(m => m[0] === 77), false); await engine.stop();
});
test('panic drops queued old-generation notes while preserving the next live generation', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const notes = []; let release; const pending = new Promise(resolve => { release = resolve; });
  await engine.attachExternal('external_a', new AudioNodeFixture(context), {onNote: async note => { notes.push(note); if (note === 60) await pending; }, onPanic: () => {}});
  engine.noteOn(60, .8, 'external_a'); await turn(); engine.noteOn(62, .8, 'external_a'); engine.panic(); engine.noteOn(65, .8, 'external_a'); release(); await turn(); await turn(); assert.deepEqual(notes, [60, 65]); await engine.stop();
});
test('persistent hardware send follows graph cables, mutes on removal and refuses return ancestry', async () => {
  const {engine, project} = setup(); const send = {id: 'physical_send', type: 'audio-send', backend: 'usb-output', params: {}, ports: {inputs: [{id: 'in', kind: 'audio', channels: 2}], outputs: []}};
  project.nodes.push(send); project.edges.push(cable('s1', 'physical_send')); await engine.replaceProject(project);
  const tap = await engine.setSendTap('s1'); assert.equal(tap, engine.sendTap); assert.deepEqual(engine.stage.node.options.processorOptions.taps, ['s1']);
  const reroute = structuredClone(project); reroute.edges.at(-1).from = 'f1'; await engine.replaceProject(reroute); assert.equal(engine.getSendTap(), tap); assert.deepEqual(engine.stage.node.options.processorOptions.taps, ['f1']);
  const disconnected = structuredClone(reroute); disconnected.edges.pop(); await engine.replaceProject(disconnected); assert.equal(engine.getSendTap(), null); assert.deepEqual(engine.stage.node.options.processorOptions.taps, []);
  await engine.replaceProject(reroute); assert.equal(engine.getSendTap(), tap); const unsafe = structuredClone(reroute); unsafe.edges.at(-1).from = 'external_a'; assert.throws(() => engine.replaceProject(unsafe), /physical audio return/); assert.equal(engine.project, reroute); await engine.stop(); assert.equal(tap.disconnected, true);
});
test('an AudioContext that cannot resume times out and releases all staging resources', async () => {
  const previous = globalThis.AudioContext;
  class SuspendedContext extends ContextFixture { constructor() { super(); this.state = 'suspended'; } resume() { return new Promise(() => {}); } }
  globalThis.AudioContext = SuspendedContext;
  try { const engine = new RackAudio(defaultProject()); await assert.rejects(engine.start({startupTimeoutMs: 20}), /Audio output did not start/); assert.equal(engine.ctx, null); assert.equal(engine.stage, null); assert.equal(engine.preparing.size, 0); assert.equal(engine.mode, 'stopped'); } finally { globalThis.AudioContext = previous; }
});
test('a delayed panic finishes before notes in the new generation are submitted', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const calls = []; let releasePanic, delay = false;
  await engine.attachExternal('external_a', new AudioNodeFixture(context), {onNote: note => { calls.push(`note:${note}`); }, onPanic: async () => { if (delay) { calls.push('panic:start'); await new Promise(resolve => { releasePanic = resolve; }); calls.push('panic:end'); } }});
  delay = true; engine.panic(); await turn(); engine.noteOn(69, .7, 'external_a'); await turn(); assert.deepEqual(calls, ['panic:start']); releasePanic(); await turn(); await turn(); assert.deepEqual(calls, ['panic:start', 'panic:end', 'note:69']); await engine.stop();
});
test('compensated replacement keeps the old graph selected until its actual audio clock has warmed', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const old = engine.stage;
  const attachment = engine.attachExternal('external_a', new AudioNodeFixture(context), {latencySamples: 5120}); await turn(); assert.equal(engine.stage, old); assert.equal(old.acceptEvents, true); assert.equal(engine.preparing.size, 1); assert.equal(engine.preparing.values().next().value.gain.gain.value, 0);
  context.currentTime = .15; await attachment; assert.notEqual(engine.stage, old); assert.equal(engine.stage.latencySamples, 5120); assert.equal(engine.stage.gain.gain.value, 1); await engine.stop();
});
test('external status stays initializing through prewarm and becomes active only on the selected stage', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const old = engine.stage;
  const pending = engine.attachExternal('external_a', new AudioNodeFixture(context), {latencySamples: 5120});
  await turn(); assert.equal(engine.stage, old); assert.equal(engine.externalStatus('external_a').state, 'initializing');
  context.currentTime = .15; await pending; assert.equal(engine.externalStatus('external_a').state, 'active');
  const muted = structuredClone(project); muted.nodes.find(node => node.id === 'external_a').enabled = false;
  const replacing = engine.replaceProject(muted); await turn(); context.currentTime = .3; await replacing;
  assert.equal(engine.externalStatus('external_a').state, 'disabled'); await engine.stop();
});
test('detach cancels scheduled notes even when the adapter retains source ownership', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); let panics = 0, disposals = 0; const source = new AudioNodeFixture(context);
  await engine.attachExternal('external_a', source, {onNote: () => {}, onPanic: () => { panics++; }, dispose: () => { disposals++; }}); const before = panics;
  await engine.detachExternal('external_a', {dispose: false, expectedNode: source}); assert.equal(panics, before + 1); assert.equal(disposals, 0); assert.equal(source.connections.length, 0); await engine.stop();
});
test('late prewarm MIDI batches cannot reactivate a pre-commit note or release a new live note', async () => {
  const {engine, context, project} = setup(); await engine.replaceProject(project); const received = []; await engine.attachExternal('external_a', new AudioNodeFixture(context), {onNote: (...args) => received.push(args), onPanic: () => {}});
  const stage = engine.stage; stage.acceptFromFrame = 1000; engine.forwardExternalEvents({count: 2, events: [{id:'external_a',note:60,on:true,velocity:.5,frame:900},{id:'external_a',note:60,on:false,velocity:0,frame:2000}]}, stage); await turn(); assert.equal(received.length, 0); await engine.stop();
});
test('physical MIDI attaches as an event-only binding without a fabricated PCM node', async () => {
  const {engine,project}=setup();project.nodes.push(eventNode('physical'));project.edges.push(cable('seq','physical','midi','notes','notes'));
  await engine.replaceProject(project);const owner={},notes=[];let panics=0,disposed=0;
  await engine.attachEventDevice('physical',{owner,onNote:(...args)=>notes.push(args),onPanic:()=>{panics++;},dispose:()=>{disposed++;}});
  assert.equal(engine.external.get('physical').node,null);assert.equal(engine.stage.node.options.numberOfInputs,0);assert.deepEqual(engine.stage.node.options.processorOptions.externalEventIds,['physical']);
  assert.equal(engine.externalStatus('physical').state,'active');assert.equal(engine.externalStatus('physical').kind,'events');assert.equal(engine.externalStatus('physical').physicalLatencyMeasured,false);
  engine.noteOn(60,.7,'physical');await turn();assert.equal(notes.length,1);assert.equal(notes[0][3].frame,192);
  const muted=structuredClone(project);muted.nodes.find(n=>n.id==='physical').enabled=false;await engine.replaceProject(muted);engine.noteOn(62,.7,'physical');await turn();assert.equal(notes.length,1);assert.equal(engine.externalStatus('physical').state,'disabled');assert.ok(panics>=2);
  await engine.stop();assert.equal(disposed,1);
});
test('stale MIDI ownership cannot detach a subsequently selected physical output', async () => {
  const {engine,project}=setup();project.nodes.push(eventNode('physical'));await engine.replaceProject(project);const first={},second={};let firstDisposed=0,secondDisposed=0;
  await engine.attachEventDevice('physical',{owner:first,onNote:()=>{},onPanic:()=>{},dispose:()=>{firstDisposed++;}});
  await engine.attachEventDevice('physical',{owner:second,onNote:()=>{},onPanic:()=>{},dispose:()=>{secondDisposed++;}});
  await engine.detachEventDevice('physical',{expectedOwner:first});assert.equal(engine.external.get('physical').owner,second);assert.equal(firstDisposed,1);assert.equal(secondDisposed,0);
  await engine.detachEventDevice('physical',{expectedOwner:second});assert.equal(engine.external.has('physical'),false);assert.equal(secondDisposed,1);await engine.stop();
});
test('event-only attachment rejects audio descriptors and a stopped preparation cannot revive it', async () => {
  const {engine,project}=setup();project.nodes.push(eventNode('physical'));await engine.replaceProject(project);
  await assert.rejects(engine.attachEventDevice('external_a',{owner:{},onNote:()=>{},onPanic:()=>{}}),/descriptor/);
  WorkletFixture.autoReady=false;const pending=engine.attachEventDevice('physical',{owner:{},onNote:()=>{},onPanic:()=>{}});pending.catch(()=>{});await turn();const node=WorkletFixture.created.at(-1);await engine.stop();await assert.rejects(pending,/stopped|cancelled/);node.ready();assert.equal(engine.external.size,0);assert.equal(engine.stage,null);WorkletFixture.autoReady=true;
});

test('one hundred transactional graph revisions leave no stale selected stage after Stop', async () => {
  const {engine, project} = setup();
  const stages = [];
  await engine.replaceProject(project); stages.push(engine.stage);
  for (let index=0; index<100; index++) {
    const updated = structuredClone(project);
    updated.nodes.find(node=>node.id==='f1').params.cutoff = 600 + index * 40;
    await engine.replaceProject(updated);
    assert.equal(engine.project, updated);
    assert.equal(engine.preparing.size, 0);
    assert.equal(engine.stage.acceptEvents, true);
    stages.push(engine.stage);
    if (index) assert.equal(stages.at(-2).acceptEvents, false);
  }
  assert.equal(engine.revision, 101);
  await engine.stop();
  assert.equal(engine.ctx, null);
  assert.equal(engine.stage, null);
  assert.equal(engine.retiring.size, 0);
  assert.equal(engine.preparing.size, 0);
  assert.ok(stages.every(stage=>stage.node.closed===true));
});
