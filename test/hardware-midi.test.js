import test from 'node:test';
import assert from 'node:assert/strict';
import {HardwareMidiOutput, audioFrameTimestamp} from '../src/hardware/midi.js';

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
    () => ({contextTime: NaN, performanceTime: 10000}), () => ({contextTime: 11, performanceTime: 10000}), () => { throw Error('Unavailable'); }]) {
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
    assert.equal(f.history.at(-1).timestamp, 10000); assert.equal(f.midi.snapshot().stats.lateEvents, 1);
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
