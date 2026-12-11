import {EmulatedVST, BINARY_CANDIDATE, binaryCapabilities} from '../backends/binary.js';
import {pluginRackNode} from './external-devices.js';

const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const option = (value, label) => { const n = el('option', label); n.value = value; return n; };
const field = (label, input) => { const n = el('label', undefined, 'external-field'); n.append(el('span', label), input); return n; };
const encode = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
const decode = text => { if (typeof text !== 'string' || text.length > 256000) throw Error('Saved plugin state exceeds the experiment limit'); const raw = atob(text); return Uint8Array.from(raw, x => x.charCodeAt(0)); };

/** Optional guest execution feeds the ordinary rack; importing a description never boots it. */
export function mountPluginRackPanel(host, {getEngine, ensureAudio, getProject, upsertDevice, retainState, onParameterChange = () => {}, onState = () => {}}) {
  host.replaceChildren(); host.classList.add('external-panel');
  let instance = null, rack = null, deviceId = null, source = null, epoch = 0, starting = false, installed = false, disposed = false;
  let observed = {state: 'missing', stage: 'runtime', reason: 'Checking optional runtime'}, description = null, checkingRuntime = false;
  const caps = binaryCapabilities(), title = el('h3', 'WINDOWS INSTRUMENT BAY'), detail = el('p', '32-bit Windows VST instruments, running locally in a browser emulator. Audio enters the shared rack and its ordinary patch cables.');
  const status = el('p', '', 'external-status'), metrics = el('pre', '', 'external-metrics'); status.setAttribute('role', 'status');
  const plugin = el('select'); plugin.setAttribute('aria-label', 'Windows instrument');
  plugin.append(option('PoCSynth.vst3', 'PoCSynth · VST3 test instrument'), option('PoCSynth.dll', 'PoCSynth · VST2 test instrument'), option('Dexed.dll', 'Dexed · six-operator FM / VST2'));
  const buffer = el('select'); buffer.setAttribute('aria-label', 'Guest render-ahead');
  for (const n of [4096, 2048, 8192]) buffer.append(option(String(n), `${n} frames / ${(n / 48).toFixed(1)} ms at 48 kHz`));
  const controls = el('div', undefined, 'external-parameters'), search = el('input'); search.type = 'search'; search.placeholder = 'Find a plugin parameter'; search.setAttribute('aria-label', 'Find plugin parameter');
  const act = (label, action) => { const n = el('button', label); n.type = 'button'; n.onclick = () => Promise.resolve().then(action).catch(error => { status.textContent = error.message; }); return n; };
  const start = act('Start Windows instrument', launch), stop = act('Stop Windows instrument', halt);
  const note = act('Play test C3', async () => { if (!instance?.node) return; const active = instance, target = rack, id = deviceId; target.noteOn(48, 85 / 127, id); setTimeout(() => { if (instance === active && getEngine() === target) target.noteOff(48, id); }, 250); });
  const capture = act('Capture plugin state', async () => {
    const active = instance, id = deviceId, current = epoch; if (!active) throw Error('Start an instrument first');
    const bytes = await active.getState(); if (active !== instance || current !== epoch) return;
    if (bytes.length > 192000) throw Error('Plugin state exceeds the portable project allowance');
    retainState(id, {opaqueStateBase64: encode(bytes)}); status.textContent = `Captured ${bytes.length} state bytes and the current parameter values. Save project to export them.`;
  });
  const actions = el('div', undefined, 'external-actions'); actions.append(start, stop, note, capture);
  const link = el('a', 'Open independent binary experiment'); link.href = 'research/binary/index.html'; link.target = '_blank'; link.rel = 'noopener';
  const help = el('p', 'Run research/binary/000INSTALL-VST-RUNTIME.bat once to install the pinned optional runtime. Its download is separate from the ordinary evaluator. This bay loads only the three qualified instrument fixtures; the independent experiment also tests an effect.');
  const limitations = el('p', 'Render-ahead plus a 20 ms control allowance is declared to the graph for local-path compensation. This is not measured speaker or hardware latency. Arbitrary commercial plugins, 64-bit VSTs and native plugin editors are not qualified.');
  host.append(title, detail, field('Instrument', plugin), field('Buffered guest audio', buffer), actions, status, metrics, field('Parameters', search), controls, help, limitations, link);
  function emit(next) { observed = {...observed, ...next}; if (deviceId) onState(deviceId, {...observed}); refresh(); }
  function refresh() {
    if (disposed) return;
    const active = !!instance?.node; start.disabled = starting || active || !installed || !caps.available;
    stop.disabled = !instance && !starting; note.disabled = capture.disabled = !active || starting; plugin.disabled = buffer.disabled = starting || active;
    status.textContent = `${observed.state.toUpperCase()} · ${observed.reason || observed.stage || ''}`;
    const stream = instance?.metrics?.stream;
    metrics.textContent = JSON.stringify({architecture: 'x86-32', runtimeInstalled: installed, deviceId, bufferFrames: instance?.metrics?.bufferingFrames ?? null,
      declaredGraphCompensationFrames: deviceId ? getProject().nodes.find(n => n.id === deviceId)?.latencySamples ?? null : null,
      underrunBlocks: stream?.underrunBlocks ?? null, droppedEvents: stream?.droppedEvents ?? null, lateEvents: stream?.lateEventCount ?? null}, null, 2);
  }
  function renderParameters() {
    controls.replaceChildren(); const n = getProject().nodes.find(n => n.id === deviceId); if (!n) return;
    const query = search.value.trim().toLowerCase();
    for (const [key, spec] of Object.entries(n.parameterSpecs || {})) {
      if (query && !(key + ' ' + spec.label).toLowerCase().includes(query)) continue;
      const input = el('input'), output = el('output', Number(n.params[key]).toFixed(3)); input.type = 'range'; input.min = 0; input.max = 1; input.step = .001; input.value = n.params[key];
      input.setAttribute('aria-label', `Plugin ${spec.label}`); input.dataset.pluginParam = key;
      input.oninput = () => {
        const value = Number(input.value);
        if (onParameterChange(deviceId, key, value) === false) {
          const current = getProject().nodes.find(node => node.id === deviceId)?.params[key];
          if (Number.isFinite(current)) { input.value = current; output.textContent = current.toFixed(3); }
          status.textContent = 'Rack preparation is in progress. This parameter edit was not applied; try again in a moment.';
          return;
        }
        output.textContent = value.toFixed(3);
      };
      const row = field(`${key} · ${spec.label}`, input); row.append(output); controls.append(row);
    }
  }
  search.oninput = renderParameters;
  async function launch() {
    if (starting || instance) return; const current = ++epoch; starting = true; emit({state: 'initializing', reason: 'Starting the rack audio context'});
    let active = null, pcm = null, target = null, launchId = null;
    const currentLaunch = () => current === epoch && !disposed && (!target || getEngine() === target);
    const check = () => { if (!currentLaunch()) throw Error('Instrument start cancelled'); };
    try {
      target = await ensureAudio(false); check(); if (!target?.running || target.mode !== 'AudioWorklet') throw Error('The Windows instrument requires the AudioWorklet engine');
      rack = target;
      const saved = getProject().nodes.find(n => n.backend === 'boxedwine' && n.state?.plugin === plugin.value);
      let serial = 1; while (getProject().nodes.some(n => n.id === `vst_${serial}`)) serial++;
      launchId = saved?.id || `vst_${serial}`; deviceId = launchId;
      active = new EmulatedVST({onStatus: next => {
        if (current !== epoch || (instance && instance !== active)) return;
        emit(starting && next.state === 'active' ? {...next, state: 'initializing', reason: 'Guest streaming; preparing rack and restoring saved controls'} : next);
        if (next.state === 'failed' && pcm && target) void target.detachExternal(launchId, {expectedNode: pcm}).catch(() => {});
      }}); instance = active;
      await active.boot(); check();
      description = await active.load({plugin: plugin.value, sampleRate: target.ctx.sampleRate, blockFrames: 256}); check();
      const renderAhead = Number(buffer.value), controlAllowanceFrames = Math.round(target.ctx.sampleRate * .02);
      const latencySamples = renderAhead + (description.latency || 0) + controlAllowanceFrames;
      const parameters = (description.params || []).map((p, i) => ({id: `p${i}`, name: p.name || p.title || `Parameter ${i + 1}`, value: Number(p.value ?? p.defaultValue ?? p.default ?? 0)}));
      const node = pluginRackNode({id: launchId, format: plugin.value.endsWith('.vst3') ? 'vst3' : 'vst2', name: description.name || plugin.value, parameters, latencySamples,
        position: saved?.position || {x: 60, y: 600}, state: {...saved?.state, plugin: plugin.value, runtimeCommit: BINARY_CANDIDATE.commit, renderAheadFrames: renderAhead, controlAllowanceFrames}});
      if (saved) { for (const key of Object.keys(node.params)) if (Number.isFinite(saved.params[key])) node.params[key] = Math.max(0, Math.min(1, saved.params[key])); if (saved.pattern) node.pattern = structuredClone(saved.pattern); }
      const guest = await active.createAudioNode(target.ctx, {latencyFrames: renderAhead, tempo: getProject().tempo, sequence: false}); check();
      // A host gate makes Panic decisive even when a guest interprets CC123 as
      // an envelope release. Reopen only at a newly scheduled audible note.
      pcm = target.ctx.createGain(); pcm.gain.value = 0; guest.connect(pcm); source = pcm;
      if (!await upsertDevice(node, {connect: true, sequence: true})) throw Error('Rack rejected the instrument description'); check();
      const applied = {...node.params};
      await target.attachExternal(launchId, pcm, {latencySamples,
        onParameter: values => { for (const [key, value] of Object.entries(values)) if (applied[key] !== value) { active.parameter(Number(key.slice(1)), value); applied[key] = value; } },
        onNote: (number, on, velocity, {frame}) => { const when = (frame + latencySamples) / target.ctx.sampleRate; if (on) pcm.gain.setValueAtTime(1, Math.max(target.ctx.currentTime, when)); active.note(number, on, Math.round(velocity * 127), {when}); },
        onPanic: () => { pcm.gain.cancelScheduledValues(0); pcm.gain.setValueAtTime(0, target.ctx?.currentTime || 0); active.allNotesOff(); },
        dispose: () => { active.dispose(); pcm.disconnect(); if (current === epoch && instance === active) { instance = null; source = null; if (observed.state !== 'failed') emit({state: 'disabled', reason: 'Guest stopped; saved rack state retained'}); } }
      }); check();
      if (node.state.opaqueStateBase64) { await active.setState(decode(node.state.opaqueStateBase64)); check(); }
      if (Object.keys(node.params).length) { await active.restoreParameters(Object.values(node.params)); check(); }
      starting = false; renderParameters(); emit({state: 'active', reason: 'Guest DSP is connected to the editable rack. Press Play or choose this instrument for live notes.'});
    } catch (error) {
      if (pcm && target) { try { await target.detachExternal(launchId, {expectedNode: pcm}); } catch {} }
      active?.dispose();
      if (current === epoch) { instance = null; source = null; emit({state: 'failed', reason: error.message}); }
    } finally { if (current === epoch) { starting = false; refresh(); } }
  }
  async function halt() {
    const current = ++epoch, active = instance, target = rack, id = deviceId, pcm = source;
    starting = false; instance = null; source = null; active?.dispose();
    if (pcm && target) { try { await target.detachExternal(id, {expectedNode: pcm}); } catch {} }
    if (current === epoch) emit({state: 'disabled', reason: 'Guest stopped. The saved instrument will need an explicit Start next session.'});
  }
  async function checkRuntime() {
    if (checkingRuntime || instance || starting || disposed) return;
    if (!caps.available) { emit({state: 'missing', reason: caps.missing.join('; ')}); return; }
    checkingRuntime = true;
    const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 5000);
    try { const response = await fetch('/optional/vstloader/webrack-receipt.json', {cache: 'no-store', signal: abort.signal}); if (!response.ok) throw Error('Pinned optional runtime is not installed'); const receipt = await response.json();
      installed = receipt.commit === BINARY_CANDIDATE.commit && receipt.archiveSha256 === BINARY_CANDIDATE.runtimeSha256;
      if (!installed) throw Error('Runtime receipt does not match the selected candidate');
      emit({state: 'ready', reason: 'Pinned runtime found. Start explicitly to load an instrument.'});
    } catch (error) { installed = false; emit({state: 'missing', reason: error.message}); } finally { clearTimeout(timeout); checkingRuntime = false; }
  }
  refresh(); void checkRuntime();
  return {get deviceId() { return deviceId; }, stop: halt, refresh: () => { refresh(); renderParameters(); void checkRuntime(); }, snapshot: () => ({...observed, deviceId, runtimeInstalled: installed, metrics: instance?.metrics || null}), destroy: async () => { await halt(); disposed = true; host.replaceChildren(); }};
}
