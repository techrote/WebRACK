/** A persistent event-only rack description for an explicitly chosen MIDI port.
 * This helper never requests permission, chooses an output or creates audio PCM.
 */
export function midiOutputRackNode(output, {id = 'midi_out', saved = null} = {}) {
  if (!output || typeof output.id !== 'string' || !output.id || typeof output.name !== 'string') throw Error('An explicitly selected MIDI output identity is required');
  const node = {id, type: 'midi-output', backend: 'web-midi',
    name: output.name.slice(0, 128), description: 'Physical MIDI · channel 1 · audio capture is separate', color: '#bd9869',
    enabled: saved?.enabled !== false, collapsed: saved?.collapsed === true,
    position: saved?.position ? {...saved.position} : {x: 60, y: 980}, params: {}, parameterSpecs: {},
    ports: {inputs: [{id: 'notes', kind: 'midi', maxConnections: 1}], outputs: []},
    state: {output: {id: output.id.slice(0, 512), name: output.name.slice(0, 160),
      manufacturer: String(output.manufacturer || '').slice(0, 160), version: String(output.version || '').slice(0, 160)},
      channel: 1, requiresExplicitSelection: true, firmwareIdentity: 'not authenticated by Web MIDI',
      physicalLatencyMs: null, physicalAudioQualified: false}};
  if (saved?.pattern) node.pattern = structuredClone(saved.pattern);
  return node;
}

export function createMidiRackDevice({getMidi, getEngine, getProject, upsertDevice, ensureAudio,
  onState = () => {}, onError = () => {}}) {
  for (const hook of [getMidi, getEngine, getProject, upsertDevice]) if (typeof hook !== 'function') throw Error('MIDI rack integration hooks are required');
  let current = null, epoch = 0, disposed = false, starting = false, state = 'disconnected', lastId = null, reason = '';
  const portMatches = record => record && getMidi() === record.midi && record.midi.output === record.output && record.midi.generation === record.generation;
  const live = record => current === record && !record.released && portMatches(record) &&
    getEngine() === record.engine && record.engine?.ctx === record.context && record.context?.state === 'running';
  function snapshot() {
    return {state, deviceId: current?.id || lastId, starting, reason,
      midi: getMidi()?.snapshot?.() || null, eventOnly: true, audioConnected: false, physicalLatencyMs: null};
  }
  function emit() { try { onState(snapshot()); } catch {} }
  function report(error) { try { onError(error.message || String(error)); } catch {} }
  function releaseResources(record, closeOutput) {
    if (!record || record.released) return record?.resourceRelease || Promise.resolve();
    record.released = true;
    record.context?.removeEventListener?.('statechange', record.contextChanged);
    // A retired binding can share the same physical port object with a newer
    // binding. It owns neither that binding nor a newer explicit selection.
    const owns = portMatches(record) && (!current || current === record);
    if (owns) {
      try { record.midi.panic(); } catch (error) { report(error); }
      record.resourceRelease = closeOutput ? Promise.resolve(record.midi.disconnect()) : Promise.resolve();
    } else record.resourceRelease = Promise.resolve();
    return record.resourceRelease;
  }
  async function releaseRecord(record, {detach = true, closeOutput = false} = {}) {
    const resources = releaseResources(record, closeOutput);
    if (!record || !detach || !record.engine || !record.id) return resources;
    // The engine's disposer must never await its own queued graph detachment.
    const detaching = record.engine.detachEventDevice(record.id, {expectedOwner: record.owner, dispose: false});
    const results = await Promise.allSettled([resources, detaching]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  async function detach({closeOutput = false, reason: message = 'MIDI rack binding released'} = {}) {
    epoch++; starting = false;
    const record = current; current = null;
    state = 'disconnected'; reason = message; emit();
    await releaseRecord(record, {closeOutput});
    return snapshot();
  }
  async function attachSelected() {
    if (disposed) throw Error('MIDI rack integration has been destroyed');
    const midi = getMidi(), output = midi?.output;
    if (!output || output.state !== 'connected') throw Error('Select the physical MIDI output explicitly first');
    const generation = midi.generation, mine = ++epoch, previous = current;
    current = null; starting = true; state = 'initializing'; reason = 'Preparing the selected MIDI output in the shared rack'; emit();
    try { await releaseRecord(previous, {closeOutput: false}); }
    catch (error) {
      if (mine !== epoch || disposed) return null;
      starting = false; state = 'failed'; reason = error.message; emit(); report(error); throw error;
    }
    if (mine !== epoch || disposed || midi.output !== output || midi.generation !== generation) return null;
    const record = {owner: {}, midi, output, generation, engine: null, context: null, id: null, released: false, resourceRelease: null};
    current = record;
    const check = () => {
      if (mine !== epoch || disposed || current !== record || !portMatches(record)) throw Error('MIDI rack attachment cancelled');
    };
    try {
      // This method is reached only by explicit selection, never passive status.
      const engine = ensureAudio ? await ensureAudio(false) : getEngine(); check();
      if (!engine?.running || engine.mode !== 'AudioWorklet' || engine.ctx?.state !== 'running') throw Error('Start the AudioWorklet engine for shared MIDI performance');
      if (typeof engine.attachEventDevice !== 'function' || typeof engine.detachEventDevice !== 'function') throw Error('This rack does not implement event-only device bindings');
      if (getEngine() !== engine) throw Error('Rack audio changed while preparing MIDI');
      record.engine = engine; record.context = engine.ctx;
      const saved = getProject().nodes.find(node => node.type === 'midi-output' && node.backend === 'web-midi' && node.state?.output?.id === output.id) ||
        getProject().nodes.find(node => node.type === 'midi-output' && node.backend === 'web-midi');
      let id = saved?.id || 'midi_out', suffix = 1;
      while (!saved && getProject().nodes.some(node => node.id === id)) id = 'midi_out_' + suffix++;
      record.id = id; lastId = id;
      record.contextChanged = () => {
        if (current === record && record.context.state !== 'running') void detach({closeOutput: true, reason: 'Audio clock stopped; MIDI released'}).catch(report);
      };
      record.context.addEventListener?.('statechange', record.contextChanged);
      const identity = midi.snapshot().output;
      if (!await upsertDevice(midiOutputRackNode(identity, {id, saved}), {connect: false, sequence: true})) throw Error('Rack rejected the MIDI output description');
      check(); if (getEngine() !== engine || engine.ctx !== record.context || record.context.state !== 'running') throw Error('Rack stopped while preparing MIDI');
      await engine.attachEventDevice(id, {owner: record.owner, state: 'active',
        onNote: (note, on, velocity, metadata = {}) => {
          if (!live(record)) return false;
          if (!Number.isFinite(velocity)) throw Error('Invalid normalized MIDI velocity');
          if (on && getProject().nodes.find(node => node.id === id)?.enabled === false) return false;
          return midi.sendNoteAtFrame(note, Math.round(Math.max(0, Math.min(1, velocity)) * 127), !!on, {context: record.context, frame: metadata.frame});
        },
        onPanic: () => { if (!record.released && portMatches(record) && (!current || current === record)) midi.panic(); },
        dispose: () => {
          if (current === record) { current = null; starting = false; state = 'disconnected'; reason = 'Rack released the physical MIDI binding'; emit(); }
          return releaseRecord(record, {detach: false, closeOutput: true});
        }
      });
      check(); if (!live(record)) throw Error('Audio clock stopped while attaching MIDI');
      starting = false; state = 'active'; reason = 'MIDI events connected; capture audio separately'; emit();
      return snapshot();
    } catch (error) {
      const cancelled = mine !== epoch || disposed || current !== record;
      if (current === record) current = null;
      try { await releaseRecord(record, {closeOutput: false}); } catch (cleanup) { if (!cancelled) report(cleanup); }
      if (cancelled) return null;
      starting = false; state = 'failed'; reason = error.message; emit(); report(error); throw error;
    }
  }
  async function onMidiState(next) {
    if (disposed) return null;
    if (next?.explicitSelection === true) return attachSelected();
    if (next?.status === 'disconnected' || next?.status === 'failed') {
      if (current || starting) return detach({reason: next.reason || 'Selected MIDI output disconnected'});
      state = 'disconnected'; reason = next.reason || ''; emit();
    }
    // Enumeration, metrics and passive connected notifications never start audio.
    return snapshot();
  }
  async function destroy() {
    disposed = true; await detach({closeOutput: true, reason: 'MIDI rack integration destroyed'});
  }
  return {onMidiState, attachSelected, detach, snapshot, destroy};
}
