import test from 'node:test';
import assert from 'node:assert/strict';
import {HardwareMidiOutput, audioFrameTimestamp} from '../src/hardware/midi.js';
import {createMidiRackDevice, midiOutputRackNode} from '../src/runtime/midi-device.js';
import {makeNode, validateProject} from '../src/graph.js';

function clockContext(overrides = {}) {
  return {state: 'running', sampleRate: 48000, currentTime: 10.04,
    getOutputTimestamp: () => ({contextTime: 9.98, performanceTime: 9980}), ...overrides};
}

async function midiFixture(options = {}) {
  let now = 10000;
  const history = [], scheduled = [], states = [], access = new EventTarget();
  const output = {id: 'fixture-output', name: 'TEST FIXTURE / NOT HARDWARE', manufacturer: 'WebRACK fixture',
    version: 'fixture-1', state: 'connected', connection: 'closed', opens: 0, closes: 0, clears: 0,
    async open() { this.opens++; this.connection = 'open'; },
    async close() { this.closes++; this.connection = 'closed'; scheduled.length = 0; },
    send(bytes, timestamp) {
      if (this.state !== 'connected') throw Error('Output disconnected');
      history.push({bytes: [...bytes], timestamp});
      if (timestamp > now) scheduled.push({bytes: [...bytes], timestamp});
    },
    clear() { this.clears++; scheduled.length = 0; }};
  access.outputs = new Map([[output.id, output]]);
  let permissionCalls = 0;
  const midi = new HardwareMidiOutput({navigator: {requestMIDIAccess: async request => {
    permissionCalls++; assert.deepEqual(request, {sysex: false}); return access;
  }}, performance: {now: () => now}, onChange: state => states.push(state), ...options});
  await midi.request(); await midi.select(output.id);
  return {midi, output, access, history, scheduled, states, setNow: value => { now = value; }, permissions: () => permissionCalls};
}

test('MIDI maps absolute sample frames with the actual output clock pair', () => {
  const mapped = audioFrameTimestamp(clockContext(), 481920, {now: 10000});
  assert.equal(mapped.mode, 'output-timestamp');
  assert.ok(Math.abs(mapped.timestamp - 10040) < 1e-9);
  assert.equal(mapped.lateMs, 0);
});

test('MIDI clock fallback is explicit for missing, zero, stale and invalid anchors', () => {
  for (const anchor of [undefined, () => ({contextTime: 0, performanceTime: 0}), () => ({contextTime: 1, performanceTime: 100}),
    () => ({contextTime: NaN, performanceTime: 10000}), () => ({contextTime: 11, performanceTime: 10000}),
    () => ({contextTime: 10, performanceTime: 10200}), () => { throw Error('Unavailable'); }]) {
    const mapped = audioFrameTimestamp(clockContext({getOutputTimestamp: anchor}), 482400, {now: 10000});
    assert.equal(mapped.mode, 'current-time-estimate'); assert.ok(Math.abs(mapped.timestamp - 10010) < 1e-9);
  }
});

test('MIDI frame conversion reports lateness and refuses invalid or excessive schedules', () => {
  const mapped = audioFrameTimestamp(clockContext(), 475200, {now: 10000});
  assert.equal(mapped.timestamp, 10000); assert.ok(Math.abs(mapped.lateMs - 100) < 1e-9);
  for (const frame of [-1, .5, NaN, Infinity, 600000]) assert.throws(() => audioFrameTimestamp(clockContext(), frame, {now: 10000}));
  assert.throws(() => audioFrameTimestamp(clockContext({state: 'suspended'}), 480000, {now: 10000}), /running/);
});

test('scheduled MIDI note-off remains owned until its timestamp and Panic cancels it safely', async () => {
  const f = await midiFixture();
  try {
    f.midi.sendNote(60, 90, true); f.midi.sendNote(60, 0, false, {timestamp: 10200});
    assert.equal(f.midi.snapshot().ownedNotes, 1); assert.equal(f.scheduled.length, 1);
    f.midi.panic(); assert.equal(f.scheduled.length, 0);
    assert.deepEqual(f.history.at(-1), {bytes: [0x80, 60, 0], timestamp: undefined});
    assert.equal(f.midi.snapshot().ownedNotes, 0); assert.equal(f.midi.snapshot().pendingEvents, 0);
    assert.ok(f.history.every(event => event.bytes[0] !== 0xb0));
  } finally { await f.midi.destroy(); }
});

test('future chord events are retained in timestamp order with bounded note ownership', async () => {
  const f = await midiFixture();
  try {
    f.midi.sendNote(60, 70, true, {timestamp: 10020}); f.midi.sendNote(60, 0, false, {timestamp: 10200});
    f.midi.sendNote(64, 80, true, {timestamp: 10020}); f.midi.sendNote(64, 0, false, {timestamp: 10200});
    assert.deepEqual(f.midi.pending.map(event => event.timestamp), [10020, 10020, 10200, 10200]);
    f.setNow(10030); assert.equal(f.midi.snapshot().ownedNotes, 2); assert.equal(f.midi.snapshot().pendingEvents, 2);
    f.setNow(10201); assert.equal(f.midi.snapshot().ownedNotes, 0); assert.equal(f.midi.snapshot().pendingEvents, 0);
    const before = f.history.length; f.midi.panic(); assert.equal(f.history.length, before);
  } finally { await f.midi.destroy(); }
});

test('overlapping immediate notes share one physical pitch until the last owner releases it', async () => {
  const f = await midiFixture();
  try {
    f.midi.sendNote(60, 80, true); f.midi.sendNote(60, 120, true);
    assert.equal(f.midi.snapshot().ownedNotes, 1);
    assert.equal(f.midi.snapshot().ownedNoteInstances, 2);
    assert.deepEqual(f.history.map(e=>e.bytes), [[0x90, 60, 80]]);
    f.midi.sendNote(60, 0, false);
    assert.equal(f.midi.snapshot().ownedNoteInstances, 1);
    assert.deepEqual(f.history.map(e=>e.bytes), [[0x90, 60, 80]]);
    f.midi.sendNote(60, 0, false);
    assert.deepEqual(f.history.map(e=>e.bytes), [[0x90, 60, 80], [0x80, 60, 0]]);
    assert.equal(f.midi.snapshot().ownedNotes, 0);
  } finally { await f.midi.destroy(); }
});

test('overlapping scheduled notes reconcile earlier insertions on the bounded host queue', async () => {
  const f = await midiFixture();
  try {
    f.midi.sendNote(60, 90, true, {timestamp: 10100});
    f.midi.sendNote(60, 80, true, {timestamp: 10200});
    f.midi.sendNote(60, 0, false, {timestamp: 10300});
    f.midi.sendNote(60, 0, false, {timestamp: 10400});
    assert.deepEqual(f.scheduled.map(e=>e.bytes), [[0x90, 60, 90], [0x80, 60, 0]]);
    const clears = f.output.clears;
    f.midi.sendNote(60, 70, true, {timestamp: 10250});
    assert.equal(f.output.clears, clears + 1);
    assert.deepEqual(f.scheduled.map(e=>e.bytes), [[0x90, 60, 90]]);
    f.setNow(10350);assert.equal(f.midi.snapshot().ownedNoteInstances,2);
    f.setNow(10450);assert.equal(f.midi.snapshot().ownedNoteInstances,1);
    f.midi.sendNote(60, 0, false);
    assert.equal(f.midi.snapshot().ownedNoteInstances,0);
    assert.deepEqual(f.history.at(-1).bytes,[0x80,60,0]);
  } finally { await f.midi.destroy(); }
});

test('live note overlapping a queued sequencer release does not silence the other owner', async () => {
  const f = await midiFixture();
  try {
    f.midi.sendNote(60,100,true);
    f.midi.sendNote(60,0,false,{timestamp:10200});
    assert.equal(f.scheduled.length,1);
    f.midi.sendNote(60,110,true);
    assert.equal(f.midi.snapshot().ownedNoteInstances,2);
    assert.equal(f.scheduled.length,0);
    f.setNow(10201);
    assert.equal(f.midi.snapshot().ownedNoteInstances,1);
    f.midi.sendNote(60,0,false);
    assert.equal(f.midi.snapshot().ownedNoteInstances,0);
    assert.deepEqual(f.history.at(-1).bytes,[0x80,60,0]);
  } finally { await f.midi.destroy(); }
});

test('MIDI queue pressure clears scheduled events and releases only session-owned pitches', async () => {
  const f = await midiFixture({maxPending: 2});
  try {
    f.midi.sendNote(60, 90, true, {timestamp: 10100}); f.midi.sendNote(60, 0, false, {timestamp: 10200});
    assert.throws(() => f.midi.sendNote(65, 90, true, {timestamp: 10300}), /schedule is full/);
    assert.equal(f.scheduled.length, 0); assert.equal(f.midi.snapshot().pendingEvents, 0);
    assert.deepEqual(f.history.filter(event => event.timestamp === undefined).map(event => event.bytes), [[0x80, 60, 0]]);
    assert.equal(f.midi.snapshot().stats.queueDrops, 1);
  } finally { await f.midi.destroy(); }
});

test('frame-based sends expose actual clock mode and counted late events', async () => {
  const f = await midiFixture();
  try {
    f.midi.sendNoteAtFrame(48, 80, true, {context: clockContext(), frame: 481920});
    assert.ok(Math.abs(f.history.at(-1).timestamp - 10040) < 1e-9);
    f.midi.sendNoteAtFrame(48, 0, false, {context: clockContext(), frame: 475200});
    assert.equal(f.midi.snapshot().stats.lateEvents, 1);
    assert.equal(f.midi.snapshot().ownedNotes, 0);
    assert.deepEqual(f.history.at(-1).bytes,[0x90,48,80]); // The scheduled Note Off was requeued, not transmitted early.
    // A late release can be reconciled into the host's immediate ownership
    // without constructing a duplicate future Note Off.
    assert.equal(f.midi.snapshot().ownedNotes,0);
    f.midi.sendNoteAtFrame(52, 80, true, {context: clockContext({getOutputTimestamp: undefined}), frame: 481920});
    assert.equal(f.midi.snapshot().stats.timestampMode, 'current-time-estimate'); assert.equal(f.midi.snapshot().stats.clockFallbacks, 1);
    assert.equal(f.midi.snapshot().physicalLatencyMs, null); assert.equal(f.midi.snapshot().audioConnected, false);
  } finally { await f.midi.destroy(); }
});

test('unplug cancels the pending MIDI port instead of automatically reopening it', async () => {
  const f = await midiFixture();
  f.midi.sendNote(60, 80, true, {timestamp: 10100});
  f.output.state = 'disconnected'; f.output.connection = 'pending'; f.access.dispatchEvent(new Event('statechange'));
  assert.equal(f.midi.output, null); assert.equal(f.output.connection, 'closed'); assert.equal(f.scheduled.length, 0);
  f.output.state = 'connected'; f.access.dispatchEvent(new Event('statechange'));
  assert.equal(f.output.opens, 1); assert.throws(() => f.midi.sendNote(60), /Select/);
  await f.midi.select(f.output.id); assert.equal(f.output.opens, 2); assert.equal(f.permissions(), 1);
  await f.midi.destroy();
});

test('invalid MIDI messages cannot reach the output, and uncancellable output cannot accept future work', async () => {
  const f = await midiFixture();
  try {
    for (const args of [[128, 80, true], [60, 128, true], [60, 1.5, true], [60, 80, 'yes']]) assert.throws(() => f.midi.sendNote(...args), /Invalid/);
    assert.throws(() => f.midi.sendNote(60, 80, true, {timestamp: 12000}), /excessive/);
    assert.equal(f.history.length, 0); f.output.clear = undefined;
    assert.throws(() => f.midi.sendNote(60, 80, true, {timestamp: 10100}), /cannot cancel/);
    assert.equal(f.history.length, 0);
  } finally { await f.midi.destroy(); }
});

test('a failed MIDI send attempts bounded owned-note cleanup before surfacing the fault', async () => {
  const f = await midiFixture();
  const send = f.output.send.bind(f.output); let fail = true;
  f.output.send = (bytes, timestamp) => { if (fail) { fail = false; throw Error('Injected driver failure'); } send(bytes, timestamp); };
  assert.throws(() => f.midi.sendNote(63, 80, true), /driver failure/);
  assert.deepEqual(f.history.map(event => event.bytes), [[0x80, 63, 0]]);
  assert.equal(f.midi.snapshot().stats.sendFailures, 1); assert.equal(f.midi.snapshot().ownedNotes, 0);
  await f.midi.destroy();
});

test('MIDI permission deadline rejects without adopting late permission', async () => {
  let grant;
  const access = new EventTarget(); access.outputs = new Map();
  const midi = new HardwareMidiOutput({navigator:{requestMIDIAccess:()=>new Promise(resolve=>grant=resolve)},
    performance:{now:()=>10000},operationTimeoutMs:15});
  await assert.rejects(midi.request(),/permission timed out/);
  grant(access);await tick();assert.equal(midi.access,null);
  await midi.destroy();
});

test('MIDI port open timeout retires a late completion and never auto-reconnects', async () => {
  const f = await midiFixture({operationTimeoutMs:15});
  let resolveOpen;
  f.output.open = function(){return new Promise(resolve=>{
    resolveOpen=()=>{this.connection='open';resolve(this);};
  });};
  await assert.rejects(f.midi.select(f.output.id),/open timed out/);
  assert.equal(f.midi.output,null);
  resolveOpen();await tick();await tick();
  assert.equal(f.output.connection,'closed');
  assert.equal(f.midi.output,null);
  await f.midi.destroy();
});

test('stalled MIDI close keeps the port quarantined against early reopen', async () => {
  const f = await midiFixture({operationTimeoutMs:15});
  let resolveClose;
  f.output.close = function(){this.closes++;return new Promise(resolve=>{
    resolveClose=()=>{this.connection='closed';resolve(this);};
  });};
  await f.midi.disconnect();
  assert.equal(f.midi.output,null);
  const opens=f.output.opens;
  await assert.rejects(f.midi.select(f.output.id),/close is still pending/);
  assert.equal(f.output.opens,opens);
  resolveClose();await tick();
  f.output.close=async function(){this.connection='closed';};
  await f.midi.select(f.output.id);
  assert.equal(f.output.connection,'open');
  await f.midi.destroy();
});

test('a stale open cannot close a newer explicit selection of the same MIDI port', async () => {
  const f = await midiFixture(); let finishOld, opens = 0;
  f.output.open = function() {
    if (++opens === 1) return new Promise(resolve => { finishOld = () => { this.connection = 'open'; resolve(this); }; });
    this.connection = 'open'; return Promise.resolve(this);
  };
  const old = f.midi.select(f.output.id); const rejected = assert.rejects(old, /cancelled/); await tick();
  await f.midi.select(f.output.id); const closes = f.output.closes;
  finishOld(); await rejected;
  assert.equal(f.midi.output, f.output); assert.equal(f.output.connection, 'open'); assert.equal(f.output.closes, closes);
  f.midi.sendNote(60, 80); assert.deepEqual(f.history.at(-1).bytes, [0x90, 60, 80]);
  await f.midi.destroy();
});

test('a stale open cannot close a newer still-opening selection of the same MIDI port', async () => {
  const f = await midiFixture(), finishes = [];
  f.output.open = function() { return new Promise(resolve => { finishes.push(() => { this.connection = 'open'; resolve(this); }); }); };
  const old = f.midi.select(f.output.id); const rejected = assert.rejects(old, /cancelled/); await tick();
  const newer = f.midi.select(f.output.id); await tick(); const closes = f.output.closes;
  finishes[0](); await rejected; assert.equal(f.output.closes, closes);
  finishes[1](); await newer;
  assert.equal(f.midi.output, f.output); assert.equal(f.output.connection, 'open');
  await f.midi.destroy();
});

test('explicit reselection waits for an older pending close before reopening the same MIDI port', async () => {
  const f = await midiFixture(); let finishClose;
  f.output.close = function() { this.closes++; return new Promise(resolve => { finishClose = () => { this.connection = 'closed'; resolve(this); }; }); };
  const releasing = f.midi.disconnect(), selecting = f.midi.select(f.output.id); await tick();
  assert.equal(f.output.opens, 1); finishClose(); await releasing; await selecting;
  assert.equal(f.output.opens, 2); assert.equal(f.output.connection, 'open'); assert.equal(f.midi.output, f.output);
  f.output.close = async function() { this.connection = 'closed'; };
  await f.midi.destroy();
});

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function rackFixture(options = {}) {
  const f = await midiFixture();
  const context = Object.assign(new EventTarget(), clockContext()), states = [], errors = [], upserts = [];
  const project = {version: 2, name: 'Event-only MIDI fixture', tempo: 120, steps: Array(16).fill(null), nodes: [makeNode('out', 'master')], edges: [], automation: []};
  let starts = 0;
  const engine = {ctx: context, running: true, mode: 'AudioWorklet', binding: null, attachments: [], detachments: [],
    async attachEventDevice(id, binding) { this.attachments.push({id, ...binding}); this.binding = {id, ...binding}; },
    async detachEventDevice(id, {expectedOwner, dispose = true} = {}) {
      this.detachments.push({id, expectedOwner});
      if (this.binding?.id !== id || (expectedOwner && expectedOwner !== this.binding.owner)) return;
      const previous = this.binding; this.binding = null;
      if (dispose) await previous.dispose?.();
    }};
  const helper = createMidiRackDevice({getMidi: () => f.midi, getEngine: () => engine, getProject: () => project,
    ensureAudio: async () => { starts++; return engine; },
    upsertDevice: async (node, flags) => {
      upserts.push({node, flags}); const index = project.nodes.findIndex(n => n.id === node.id);
      if (index < 0) project.nodes.push(node); else project.nodes[index] = node;
      validateProject(project); return true;
    }, onState: value => states.push(value), onError: value => errors.push(value), ...options});
  f.midi.onChange = next => { f.states.push(next); void helper.onMidiState({...next, explicitSelection: false}).catch(error => errors.push(error.message)); };
  return {...f, helper, engine, context, project, states, errors, upserts, starts: () => starts};
}

test('MIDI rack descriptions persist identity and patterns without any audio ports or executable permission', () => {
  const saved = {enabled: false, collapsed: true, position: {x: 12, y: 24}, pattern: [60, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null]};
  const node = midiOutputRackNode({id: 'port-id', name: 'Fixture', manufacturer: 'Test'}, {saved});
  assert.equal(node.backend, 'web-midi'); assert.equal(node.type, 'midi-output');
  assert.deepEqual(node.ports, {inputs: [{id: 'notes', kind: 'midi', maxConnections: 1}], outputs: []});
  assert.deepEqual(node.params, {}); assert.equal(node.state.requiresExplicitSelection, true);
  assert.equal(node.state.physicalLatencyMs, null); assert.equal(node.enabled, false);
  assert.deepEqual(node.pattern, saved.pattern); assert.notEqual(node.pattern, saved.pattern);
});

test('passive MIDI enumeration and connected status never start audio or attach a rack device', async () => {
  const f = await rackFixture();
  await f.helper.onMidiState({...f.midi.snapshot(), explicitSelection: false});
  assert.equal(f.starts(), 0); assert.equal(f.upserts.length, 0); assert.equal(f.engine.attachments.length, 0);
  assert.equal(f.permissions(), 1); await f.helper.destroy(); await f.midi.destroy();
});

test('explicit MIDI selection creates one event-only binding and sends sample-indexed notes', async () => {
  const f = await rackFixture();
  try {
    const result = await f.helper.onMidiState({...f.midi.snapshot(), explicitSelection: true});
    assert.equal(result.state, 'active'); assert.equal(f.starts(), 1); assert.equal(f.permissions(), 1);
    assert.deepEqual(f.upserts[0].flags, {connect: false, sequence: true});
    const binding = f.engine.binding; assert.equal(binding.id, 'midi_out'); assert.ok(binding.owner);
    assert.equal(Object.hasOwn(binding, 'node'), false); assert.equal(Object.hasOwn(binding, 'latencySamples'), false);
    binding.onNote(60, true, .5, {frame: 481920});
    assert.deepEqual(f.history.at(-1).bytes, [0x90, 60, 64]); assert.ok(Math.abs(f.history.at(-1).timestamp - 10040) < 1e-9);
    binding.onPanic(); assert.equal(f.scheduled.length, 0);
    assert.deepEqual(f.history.at(-1).bytes, [0x80, 60, 0]);
  } finally { await f.helper.destroy(); await f.midi.destroy(); }
});

test('disabled saved MIDI devices suppress note-on while still accepting note-off cleanup', async () => {
  const f = await rackFixture();
  try {
    await f.helper.attachSelected(); const binding = f.engine.binding;
    f.project.nodes.find(node => node.id === binding.id).enabled = false;
    const before = f.history.length; assert.equal(binding.onNote(60, true, .8, {frame: 481920}), false); assert.equal(f.history.length, before);
    binding.onNote(60, false, 0, {frame: 481920}); assert.deepEqual(f.history.at(-1).bytes, [0x80, 60, 0]);
  } finally { await f.helper.destroy(); await f.midi.destroy(); }
});

test('an old MIDI binding disposer cannot close or send into a newer explicit selection', async () => {
  const f = await rackFixture();
  try {
    await f.helper.attachSelected(); const old = f.engine.binding;
    await f.midi.select(f.output.id); await f.helper.attachSelected(); const newer = f.engine.binding;
    const closes = f.output.closes, messages = f.history.length;
    await old.dispose(); old.onNote(61, true, 1, {frame: 481920}); old.onPanic();
    assert.equal(f.output.closes, closes); assert.equal(f.history.length, messages);
    assert.equal(f.midi.output, f.output); assert.equal(f.engine.binding.owner, newer.owner);
    assert.equal(f.project.nodes.filter(node => node.backend === 'web-midi').length, 1);
  } finally { await f.helper.destroy(); await f.midi.destroy(); }
});

test('suspending the audio clock releases queued MIDI immediately and requires explicit reattachment', async () => {
  const f = await rackFixture();
  await f.helper.attachSelected(); f.engine.binding.onNote(60, true, .7, {frame: 481920});
  f.context.state = 'suspended'; f.context.dispatchEvent(new Event('statechange')); await tick();
  assert.equal(f.midi.output, null); assert.equal(f.scheduled.length, 0); assert.equal(f.helper.snapshot().state, 'disconnected');
  const attachments = f.engine.attachments.length;
  f.context.state = 'running'; f.context.dispatchEvent(new Event('statechange')); await tick();
  assert.equal(f.engine.attachments.length, attachments); assert.equal(f.midi.output, null);
  await f.helper.destroy(); await f.midi.destroy();
});

test('Stop during MIDI project preparation closes the selected port and cannot attach later', async () => {
  let finish;
  const f = await rackFixture({upsertDevice: () => new Promise(resolve => { finish = resolve; })});
  const attaching = f.helper.attachSelected(); await tick();
  f.context.state = 'closed'; f.context.dispatchEvent(new Event('statechange')); await tick();
  assert.equal(f.midi.output, null); finish(true); assert.equal(await attaching, null);
  assert.equal(f.engine.attachments.length, 0); assert.equal(f.helper.snapshot().state, 'disconnected');
  await f.helper.destroy(); await f.midi.destroy();
});

test('a rejected MIDI project edit stays unbound and never manufactures a PCM route', async () => {
  const f = await rackFixture({upsertDevice: async () => false});
  await assert.rejects(f.helper.attachSelected(), /rejected/);
  assert.equal(f.helper.snapshot().state, 'failed'); assert.equal(f.engine.attachments.length, 0);
  assert.equal(f.midi.output, f.output); assert.equal(f.history.length, 0);
  await f.helper.destroy(); await f.midi.destroy();
});
