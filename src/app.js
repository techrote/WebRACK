import {catalog, defaultProject, makeNode, cable, validateProject, importProject, nodeSpec, portSpecs, waves} from './graph.js';
import {RackAudio} from './audio.js';
import {detectCapabilities, backendSupport} from './capabilities.js';
import {OutputMonitor} from './visualizer.js';
import {factoryProject} from './factories.js';
import {validateSendRoutes} from './runtime/send-routing.js';

const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const button = (label, action, cls) => { const n = el('button', label, cls); n.onclick = action; return n; };
const option = (value, label) => { const n = el('option', label); n.value = value; return n; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clone = obj => JSON.parse(JSON.stringify(obj));
const signalColors = {audio: '#d4ac78', midi: '#b49ad3', cv: '#7ab9af', clock: '#98b98d', gate: '#98b98d', trigger: '#98b98d', hardware: '#7baacf'};
const glyphs = {synth: 'ϟ', fm: '∿', filter: '⌁', delay: '⋮', fx05: '⋈', reverb: '≋', chorus: '≈', drive: '∩', mixer: '☷', lfo: '∿', sequencer: '▥', master: '◧'};
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteName = note => `${names[note % 12]}${Math.floor(note / 12) - 1}`;
const localNode = n => ['audio-worklet', 'web-audio'].includes(n.backend) && Object.hasOwn(catalog, n.type);
const format = (key, v, def) => {
  if (key === 'wave') return waves[Math.round(v)] || String(v);
  if (def.unit === 'Hz' && v >= 1000) return `${(v / 1000).toFixed(2)} kHz`;
  if (def.unit === 's') return v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`;
  if (def.unit) return `${Math.round(v * 100) / 100} ${def.unit}`;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
};
let p = defaultProject(), view = 'front', editor = 'steps', trackId = 'seq', engine = null, busy = false, editing = false;
let currentStep = -1, selectedCable = -1, patchStart = null, pointerPoint = null, zoom = 1, selectedNode = null;
const viewScroll = {front: {x: 0, y: 0}, rear: {x: 0, y: 0}, graph: {x: 0, y: 0}};
let octave = 3, recorder = null, recordingTimer = null, renderWorker = null, hardware = null, hardwareSnapshot = null, binaryPanel = null;
const externalStates = new Map(), activeParameters = new Map(), deferredReadback = new Map(), controlViews = new Map();
let midiAccess = null, sustain = false, sustainNotes = new Set();
const midiHeld = new Map();
const heldKeys = new Map(), history = [], future = [];
let recoveryMessage = '', saveTimer;
try {
  const stored = localStorage.getItem('webrack-project-v2') || localStorage.getItem('webrack-v1');
  if (stored) { const recovered = importProject(stored); validateSendRoutes(recovered); p = recovered; recoveryMessage = 'Your last session has been restored.'; }
} catch (error) { recoveryMessage = `Stored session could not be restored: ${error.message}. The factory session is open.`; }

function status(message, error = false) { $('status').textContent = message; $('status').classList.toggle('toast-error', error); }
function rejectWhilePreparing(restore) {
  if (!busy && !editing) return false;
  restore?.(); status('A rack change is still preparing. This edit was not applied; try it again in a moment.'); return true;
}
function remember(snapshot = JSON.stringify(p)) { if (history.at(-1) !== snapshot) { history.push(snapshot); if (history.length > 50) history.shift(); } future.length = 0; updateButtons(); }
function persist() {
  $('save-state').textContent = 'Saving…'; clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem('webrack-project-v2', JSON.stringify(p)); $('save-state').textContent = 'Saved locally'; }
    catch { $('save-state').textContent = 'Export to keep changes'; }
  }, 120);
}
function executionLabel(n) {
  if (n.enabled === false) return 'DEVICE MUTED';
  if (localNode(n)) {
    if (n.type === 'fx05' && engine?.mode === 'Web Audio reference') return 'REQUIRES AUDIOWORKLET · SILENT';
    return engine ? `${engine.mode.toUpperCase()} · LOCAL` : 'BROWSER DSP · READY';
  }
  const binding = engine?.externalStatus(n.id), external = externalStates.get(n.id);
  if (binding?.state === 'failed' || external?.state === 'failed') return 'FAILED · OUTPUT MUTED';
  const physical = hardware?.stateFor(n); if (physical) return physical;
  if (binding?.state === 'active') return binding.kind === 'events' ? 'ACTIVE MIDI · AUDIO SEPARATE' : n.type === 'audio-input' ? 'ACTIVE INPUT · LATENCY UNMEASURED' : 'ACTIVE GUEST DSP · BUFFERED';
  if (external?.state === 'initializing' || binding?.state === 'initializing') return 'INITIALIZING · OUTPUT SILENT';
  return `UNAVAILABLE · ${n.backend.toUpperCase()}`;
}
function retainParameters(id, values) {
  const n = p.nodes.find(n => n.id === id); if (!n) return;
  let changed = false;
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(n.params, key) || !Number.isFinite(value)) continue;
    const def = nodeSpec(n).params[key]; if (!def || value < def.min || value > def.max) continue;
    const identity = `${id}|${key}`;
    if (activeParameters.has(identity)) { deferredReadback.set(identity, value); continue; }
    if (n.params[key] !== value) { n.params[key] = value; changed = true; }
    controlViews.get(identity)?.();
  }
  if (changed) persist(); updateButtons();
}
function retainState(id, changes) {
  const n = p.nodes.find(n => n.id === id); if (!n) return;
  const state = {...n.state, ...changes};
  if (JSON.stringify(state) === JSON.stringify(n.state)) return;
  validateProject({...p, nodes: p.nodes.map(item => item === n ? {...n, state} : item)});
  n.state = state; persist();
}
async function upsertExternalDevice(node, {connect = false, sequence = false} = {}) {
  return edit(q => {
    const old = q.nodes.find(n => n.id === node.id), descriptor = clone(node);
    if (old) { descriptor.position = old.position; descriptor.collapsed = old.collapsed; descriptor.enabled = old.enabled; q.nodes[q.nodes.indexOf(old)] = descriptor; }
    else q.nodes.push(descriptor);
    if (connect && !q.edges.some(e => e.from === node.id && e.kind === 'audio')) {
      const output = portSpecs(descriptor, 'outputs').find(port => port.kind === 'audio');
      const dest = descriptor.type === 'audio-input' ? q.nodes.find(n => n.type === 'master') : q.nodes.find(n => n.type === 'mixer') || q.nodes.find(n => n.type === 'master');
      if (output && dest) q.edges.push(cable(node.id, dest.id, 'audio', output.id, 'in'));
    }
    if (sequence && !q.edges.some(e => e.to === node.id && e.kind === 'midi')) {
      const sequencer = q.nodes.find(n => n.type === 'sequencer');
      if (sequencer) q.edges.push(cable(sequencer.id, node.id, 'midi', 'notes', 'notes'));
    }
  }, `${node.name || node.type} retained in the shared rack.`);
}
function updateButtons() {
  $('play').disabled = busy; $('stop').disabled = busy || !engine; $('engine-mode').disabled = !!engine || busy;
  $('play').classList.toggle('playing', !!engine?.playing); $('play-label').textContent = engine?.playing ? 'PAUSE' : 'PLAY';
  $('play').firstElementChild.textContent = engine?.playing ? 'Ⅱ' : '▶';
  $('audio-led').classList.toggle('active', !!engine?.running); $('audio-state').textContent = engine?.running ? 'AUDIO ON' : 'AUDIO OFF';
  $('sample-rate').textContent = engine?.ctx ? `${engine.ctx.sampleRate / 1000} kHz · ${engine.mode === 'AudioWorklet' ? 'AW' : 'REF'}` : '48 kHz target';
  $('undo').disabled = busy || !history.length; $('redo').disabled = busy || !future.length;
  for (const module of document.querySelectorAll('.module')) {
    const n = p.nodes.find(n => n.id === module.dataset.nodeId), badge = module.querySelector('.backend-badge'); if (!n || !badge) continue;
    badge.textContent = executionLabel(n);
  }
  for (const label of document.querySelectorAll('[data-runtime-label]')) { const n = p.nodes.find(n => n.id === label.dataset.runtimeLabel); if (n) label.textContent = `${n.id} · ${executionLabel(n)}`; }
}
function displayStep(step) {
  if (step === currentStep) return; currentStep = step;
  $('position').replaceChildren(document.createTextNode('01 '), el('i', ':'), document.createTextNode(` ${String(step < 0 ? 1 : step + 1).padStart(2, '0')}`));
  document.querySelectorAll('[data-step]').forEach(n => n.classList.toggle('current', Number(n.dataset.step) === step));
}
function meterUpdate(data) {
  for (const n of data.nodes || []) {
    const meter = document.querySelector(`[data-meter="${n.id}"]`);
    if (meter) meter.style.width = `${clamp((20 * Math.log10(Math.max(1e-6, n.peak)) + 60) / 60 * 100, 0, 100)}%`;
  }
}
async function ensureAudio(transport = false) {
  if (engine) { if (transport && !engine.playing) engine.setTransport(true); return engine; }
  if (busy) return null; busy = true; updateButtons();
  try {
    const next = new RackAudio(p, displayStep, meterUpdate);
    next.onError = message => status(message, true);
    await next.start({transport, reference: $('engine-mode').value === 'reference'}); engine = next;
    status(`${next.mode} active at ${next.ctx.sampleRate / 1000} kHz. ${transport ? 'Factory sequence playing.' : 'Live keyboard ready.'}`);
    return next;
  } catch (error) { status(`Audio could not start: ${error.message}`, true); return null; }
  finally { busy = false; updateButtons(); }
}
async function stopAudio() {
  if (busy) return; busy = true; updateButtons(); stopRecording();
  const old = engine; engine = null; heldKeys.clear(); sustain = false; sustainNotes.clear(); midiHeld.clear(); document.querySelectorAll('.piano-key.held').forEach(n => n.classList.remove('held'));
  try { await binaryPanel?.stop(); await old?.stop(); hardware?.audio?.disconnect?.(); hardware?.audio?.detachSend?.(); await hardware?.midi?.disconnect?.(); status('Audio stopped. Your session is saved locally.'); }
  catch (error) { status(error.message, true); }
  finally { busy = false; displayStep(-1); updateButtons(); meterUpdate({nodes: p.nodes.map(n => ({id: n.id, peak: 0}))}); }
}
$('play').onclick = async () => {
  if (engine) { engine.setTransport(!engine.playing); status(engine.playing ? 'Sequence playing.' : 'Sequence paused. Live keyboard remains available.'); }
  else await ensureAudio(true); updateButtons();
};
$('stop').onclick = stopAudio;
$('panic').onclick = () => { engine?.panic(); heldKeys.clear(); sustainNotes.clear(); midiHeld.clear(); sustain = false; document.querySelectorAll('.piano-key.held').forEach(n => n.classList.remove('held')); status('All voices released.'); };
$('tempo').onchange = () => {
  if (rejectWhilePreparing(() => { $('tempo').value = p.tempo; })) return;
  const tempo = Number($('tempo').value); if (!Number.isFinite(tempo) || tempo < 40 || tempo > 220) { $('tempo').value = p.tempo; return; }
  remember(); p.tempo = tempo; engine?.updateSequence(p); persist();
};
$('project-name').onchange = () => { if (rejectWhilePreparing(() => { $('project-name').value = p.name; })) return; remember(); p.name = $('project-name').value.trim().slice(0, 160) || 'Untitled rack'; persist(); };

async function edit(change, message = 'Rack updated.', {audio = true} = {}) {
  if (busy || editing) { status('Audio is preparing this rack. Try this edit again in a moment.'); return false; }
  const candidate = clone(p);
  editing = true;
  try {
    change(candidate); validateProject(candidate); validateSendRoutes(candidate);
    if (audio && engine) await engine.replaceProject(candidate);
    remember(); p = candidate;
    persist(); renderAll(); status(message); return true;
  } catch (error) { status(`Edit rejected: ${error.message}`, true); return false; }
  finally { editing = false; }
}
async function replace(project, message = 'Project loaded.', addHistory = true) {
  if (busy || editing) { status('A rack change is already being prepared.'); return false; }
  editing = true;
  try {
    validateProject(project); validateSendRoutes(project);
    if (engine) await engine.replaceProject(project);
    if (addHistory) remember(); p = project;
    selectedCable = -1; patchStart = null;
    persist(); renderAll(); status(message); return true;
  } catch (error) { status(`Project could not load: ${error.message}`, true); return false; }
  finally { editing = false; updateButtons(); }
}
$('undo').onclick = async () => { if (!history.length || busy || editing) return; const previous = JSON.stringify(p), saved = history.at(-1); if (await replace(importProject(saved), 'Undo.', false)) { history.pop(); future.push(previous); updateButtons(); } };
$('redo').onclick = async () => { if (!future.length || busy || editing) return; const previous = JSON.stringify(p), saved = future.at(-1); if (await replace(importProject(saved), 'Redo.', false)) { future.pop(); history.push(previous); updateButtons(); } };
const uniqueId = type => { let i = 1; while (p.nodes.some(n => n.id === type + i)) i++; return type + i; };
function addDevice(type) {
  edit(q => { const n = makeNode(uniqueId(type), type); n.position = {x: 70 + q.nodes.length % 4 * 300, y: 70 + Math.floor(q.nodes.length / 4) * 220}; q.nodes.push(n); }, `${catalog[type].name.split(' / ')[0]} added. Open Patchbay to connect its ports.`).then(ok => { if (ok && view === 'front') $('panel').scrollTo({top: $('panel').scrollHeight, behavior: 'smooth'}); });
}
function renderLibrary() {
  const root = $('device-library'); root.replaceChildren();
  const search = $('device-search').value.toLowerCase();
  const groups = [['INSTRUMENTS', ['synth', 'fm']], ['EFFECTS', ['filter', 'delay', 'fx05', 'reverb', 'chorus', 'drive']], ['UTILITIES', ['mixer', 'lfo', 'sequencer']]];
  for (const [name, types] of groups) {
    const group = el('section', undefined, 'library-group'); group.append(el('h3', name)); let count = 0;
    for (const type of types) {
      const spec = catalog[type]; if (!(spec.name + spec.description + type).toLowerCase().includes(search)) continue;
      const b = button('', () => addDevice(type), 'library-device'); b.style.setProperty('--device', spec.color); b.setAttribute('aria-label', `Add ${spec.name.split(' / ')[0]} ${spec.description}`);
      const text = el('span'); text.append(el('strong', spec.name.split(' / ')[0]), el('small', spec.description));
      b.append(el('span', glyphs[type], 'device-glyph'), text, el('span', '+', 'add-symbol')); group.append(b); count++;
    }
    if (count) root.append(group);
  }
  if (!root.childElementCount) root.append(el('p', 'No matching device.', 'empty-editor'));
}
$('device-search').oninput = renderLibrary;
function renderLibraryDrawer() {
  const root = $('library-panel'); root.replaceChildren();
  const searchBox = el('label', undefined, 'search-box'), search = el('input'); search.type = 'search'; search.placeholder = 'Find an instrument, effect or utility'; search.setAttribute('aria-label', 'Find device in instrument room'); searchBox.append(el('span', '⌕'), search);
  const list = el('div', undefined, 'drawer-device-grid');
  const refresh = () => {
    list.replaceChildren(); const query = search.value.toLowerCase();
    for (const [type, spec] of Object.entries(catalog)) {
      if (type === 'master' || !(spec.name + spec.description + type).toLowerCase().includes(query)) continue;
      const b = button('', () => { $('drawer').close(); addDevice(type); }, 'library-device'); b.style.setProperty('--device', spec.color); b.setAttribute('aria-label', `Add ${spec.name.split(' / ')[0]} ${spec.description}`);
      const label = el('span'); label.append(el('strong', spec.name.split(' / ')[0]), el('small', spec.description));
      b.append(el('span', glyphs[type], 'device-glyph'), label, el('span', '+', 'add-symbol')); list.append(b);
    }
    if (!list.childElementCount) list.append(el('p', 'No matching device.', 'empty-editor'));
  };
  search.oninput = refresh; root.append(searchBox, list); refresh();
}

const presets = {
  synth: [['Warm current', {wave: 2, attack: .008, decay: .22, release: .18, detune: 7}], ['Soft triangle', {wave: 1, attack: .04, decay: .8, release: .5, detune: 4}], ['Square relay', {wave: 3, attack: .004, decay: .12, release: .08, detune: 0}], ['Sine lantern', {wave: 0, attack: .012, decay: .5, release: .3, detune: 2}]],
  fm: [['Glass bell', {ratio: 2, index: 2.4, decay: .55}], ['Metal choir', {ratio: 3.5, index: 5.8, decay: 1.2}], ['Velvet phase', {ratio: 1, index: 1.2, decay: .8}]],
  filter: [['Warm lowpass', {cutoff: 2200, q: .8}], ['Acid peak', {cutoff: 750, q: 5}], ['Open air', {cutoff: 14000, q: .7}]],
  delay: [['Eighth note', {time: .268, feedback: .32, mix: .24}], ['Dub trail', {time: .402, feedback: .64, mix: .4}], ['Short room', {time: .065, feedback: .18, mix: .2}]],
  reverb: [['Observatory', {size: .55, damping: .5, mix: .22}], ['Long hall', {size: .9, damping: .35, mix: .45}], ['Small chamber', {size: .25, damping: .7, mix: .18}]],
  chorus: [['Slow tide', {rate: .3, depth: .45, mix: .35}], ['Wide ensemble', {rate: 1.2, depth: .6, mix: .5}]],
  drive: [['Warm tape', {amount: .18, mix: .35}], ['Broken circuit', {amount: .8, mix: .75}]],
  lfo: [['Slow orbit', {rate: .3, depth: .1}], ['Pulse shimmer', {rate: 3.7, depth: .22}]],
};
function control(n, key, def) {
  const label = el('label', undefined, 'rotary'), title = el('span', def.label || key, 'control-label');
  const dial = el('span', undefined, 'dial'), face = el('span', undefined, 'dial-face'), out = el('output'), input = el('input');
  input.type = 'range'; input.min = def.min; input.max = def.max; input.step = def.step || .01; input.value = n.params[key];
  input.setAttribute('aria-label', `${nodeSpec(n).name.split(' / ')[0]} ${def.label || key}`); input.dataset.param = key; input.dataset.node = n.id;
  const updateView = () => { input.value = n.params[key]; out.textContent = format(key, n.params[key], def); face.style.setProperty('--rotation', `${-137 + (n.params[key] - def.min) / (def.max - def.min) * 274}deg`); input.setAttribute('aria-valuetext', out.textContent); };
  const identity = `${n.id}|${key}`; controlViews.set(identity, updateView);
  let snapshot = null, token = null;
  const begin = () => { if (rejectWhilePreparing(updateView)) return false; if (!snapshot) { snapshot = JSON.stringify(p); token = {}; activeParameters.set(identity, token); deferredReadback.delete(identity); } return true; };
  const finish = async () => {
    if (!snapshot) return; const mine = token;
    if (snapshot !== JSON.stringify(p)) remember(snapshot); snapshot = null; persist();
    try { if (['hardware', 'audio-input', 'audio-send'].includes(n.type)) await hardware?.setParameters(n, [key]); }
    catch (error) { status(`Device control: ${error.message}`, true); }
    finally { if (activeParameters.get(identity) === mine) { activeParameters.delete(identity); if (deferredReadback.has(identity)) { const value = deferredReadback.get(identity); deferredReadback.delete(identity); retainParameters(n.id, {[key]: value}); } } }
  };
  const set = value => {
    if (rejectWhilePreparing(updateView)) return;
    const snapped = Math.round((value - def.min) / (def.step || .01)) * (def.step || .01) + def.min;
    n.params[key] = Number(clamp(snapped, def.min, def.max).toFixed(6));
    if (!['hardware', 'audio-input', 'audio-send'].includes(n.type)) engine?.update(n); updateView(); persist();
  };
  input.onpointerdown = begin; input.onkeydown = begin; input.oninput = () => { if (begin()) set(Number(input.value)); }; input.onchange = finish; input.onblur = finish;
  dial.onpointerdown = event => {
    if (event.button !== 0) return; event.preventDefault(); if (!begin()) return; const y = event.clientY, start = n.params[key], factor = event.shiftKey ? .15 : 1;
    dial.setPointerCapture(event.pointerId);
    const move = e => set(start + (y - e.clientY) / 170 * (def.max - def.min) * factor);
    const end = () => { dial.removeEventListener('pointermove', move); dial.removeEventListener('pointerup', end); dial.removeEventListener('pointercancel', end); finish(); };
    dial.addEventListener('pointermove', move); dial.addEventListener('pointerup', end); dial.addEventListener('pointercancel', end);
  };
  dial.ondblclick = () => { if (!begin()) return; set(def.initial ?? def.min); finish(); };
  dial.append(face); label.append(title, dial, out, input); updateView(); return label;
}
function renderFront() {
  controlViews.clear();
  const root = $('panel'), rack = el('div', undefined, 'rack');
  for (const [index, n] of p.nodes.entries()) {
    const spec = nodeSpec(n), module = el('article', undefined, `module${n.enabled === false ? ' disabled' : ''}${n.collapsed ? ' collapsed' : ''}`);
    module.dataset.nodeId = n.id; module.style.setProperty('--device', spec.color || '#9eaaa9');
    const heading = el('div', undefined, 'module-heading'), titleParts = spec.name.split(' / ');
    heading.append(el('span', `WR—${titleParts[1] || 'EXT'}  /  ${n.id.toUpperCase()}`, 'model'), el('h3', titleParts[0]), el('span', spec.description, 'description'));
    const badgeText = executionLabel(n);
    heading.append(el('span', badgeText, `backend-badge${!localNode(n) ? ' unavailable' : ''}`));
    const controls = el('div', undefined, 'module-controls');
    const defs = Object.entries(spec.params || {}).filter(([, def]) => Number.isFinite(def.min) && Number.isFinite(def.max) && def.max > def.min);
    for (const [key, def] of localNode(n) ? defs : defs.slice(0, 8)) controls.append(control(n, key, def));
    if (!localNode(n)) {
      const text = n.type === 'midi-output' ? 'Channel 1 notes reach only the explicitly selected MIDI output. Connect a separate audio return to hear its hardware sound in this rack.' : n.type === 'hardware' ? 'Device controls share the connected profile. Its described audio ports remain silent until you open an explicit audio return.' : n.type === 'audio-input' || n.type === 'audio-send' ? 'Audio endpoints connect explicitly and start muted. Loopback latency is unmeasured.' : 'The saved device is preserved. Start its optional backend explicitly; its output is silent while unavailable.';
      controls.append(el('p', text, 'module-placeholder'));
      controls.append(button(n.backend === 'boxedwine' ? 'Full plugin controls / connection' : 'Physical connection / controls', () => openDrawer(n.backend === 'boxedwine' ? 'binary' : 'hardware'), 'external-open'));
    }
    const side = el('div', undefined, 'module-side'), actions = el('div', undefined, 'module-actions');
    const act = (symbol, title, fn, disabled = false) => { const b = button(symbol, fn); b.title = title; b.setAttribute('aria-label', `${title} ${titleParts[0]}`); b.disabled = disabled; actions.append(b); };
    act(n.collapsed ? '▸' : '▾', 'Collapse or expand', () => { if (rejectWhilePreparing()) return; remember(); n.collapsed = !n.collapsed; persist(); renderRack(); });
    act('↑', 'Move up', () => edit(q => { [q.nodes[index - 1], q.nodes[index]] = [q.nodes[index], q.nodes[index - 1]]; }, 'Device moved.', {audio: false}), index === 0);
    act('↓', 'Move down', () => edit(q => { [q.nodes[index + 1], q.nodes[index]] = [q.nodes[index], q.nodes[index + 1]]; }, 'Device moved.', {audio: false}), index === p.nodes.length - 1);
    if (n.type !== 'master') {
      act('⧉', 'Duplicate', () => edit(q => { const copy = clone(n); copy.id = uniqueId(n.type); copy.position = {x: (n.position?.x || 60) + 40, y: (n.position?.y || 60) + 40}; q.nodes.splice(index + 1, 0, copy); }, 'Device duplicated with independent controls. Patch the copy to connect it.'));
      act('×', 'Remove', () => edit(q => { q.nodes = q.nodes.filter(x => x.id !== n.id); q.edges = q.edges.filter(e => e.from !== n.id && e.to !== n.id); q.automation = (q.automation || []).filter(a => a.nodeId !== n.id); }, 'Device removed. Undo restores its routing and state.'));
    }
    side.append(actions);
    const toggle = button(n.enabled === false ? 'MUTED' : 'POWER', () => edit(q => { q.nodes.find(x => x.id === n.id).enabled = n.enabled === false; }, n.enabled === false ? 'Device enabled.' : 'Device muted.'), 'module-switch');
    toggle.setAttribute('aria-pressed', String(n.enabled !== false)); toggle.setAttribute('aria-label', `Enable ${titleParts[0]}`); side.append(toggle);
    if (presets[n.type]) {
      const select = el('select', undefined, 'module-preset'); select.setAttribute('aria-label', `${titleParts[0]} preset`); select.append(option('', 'DEVICE PRESET'));
      presets[n.type].forEach(([label], i) => select.append(option(String(i), label)));
      select.onchange = () => { if (select.value === '' || rejectWhilePreparing(() => { select.value = ''; })) return; remember(); Object.assign(n.params, presets[n.type][Number(select.value)][1]); engine?.update(n); persist(); renderRack(); status(`${titleParts[0]} preset applied.`); }; side.append(select);
    }
    const meter = el('span', undefined, 'module-meter'), fill = el('i'); fill.dataset.meter = n.id; meter.append(fill); side.append(meter);
    const screws = el('span', undefined, 'right-screws'); screws.setAttribute('aria-hidden', 'true'); screws.append(el('span', '⊖'), el('span', '⊖'));
    module.append(heading, controls, side, screws); rack.append(module);
  }
  rack.append(el('div', '+ Add instruments and effects from the instrument room. Flip the rack to wire them together.', 'empty-rack-hint')); root.append(rack);
}

function portElement(n, port, direction) {
  const group = el('span', undefined, 'port-group'), jack = el('button', undefined, 'jack');
  jack.style.setProperty('--signal', signalColors[port.kind] || '#aaa');
  Object.assign(jack.dataset, {node: n.id, port: port.id, direction, kind: port.kind});
  jack.title = `${n.id} · ${port.id} · ${port.kind} ${direction}`; jack.setAttribute('aria-label', jack.title);
  jack.classList.toggle('connected', p.edges.some(e => direction === 'outputs' ? e.from === n.id && e.output === port.id : e.to === n.id && e.input === port.id));
  const label = el('span', port.id.replace('cv:', '') + (port.kind === 'cv' && direction === 'inputs' ? ' CV' : ''), 'port-name');
  if (direction === 'inputs') group.append(jack, label); else group.append(label, jack);
  jack.onclick = event => { event.stopPropagation(); handlePort(jack); };
  jack.onpointerdown = event => {
    if (event.button !== 0) return;
    const origin = {x: event.clientX, y: event.clientY}; let moved = false;
    const move = e => { if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 5) { moved = true; patchStart = jack; jack.classList.add('pending'); pointerPoint = {x: e.clientX, y: e.clientY}; drawCables(); } };
    const up = e => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      if (moved) { const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('.jack'); if (target && target !== jack) connectPorts(jack, target); else { patchStart = null; drawCables(); } suppressPortClick = true; setTimeout(() => { suppressPortClick = false; }, 20); }
    };
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up, {once: true});
  };
  return group;
}
let suppressPortClick = false;
function handlePort(jack) {
  if (suppressPortClick) return;
  if (!patchStart) { patchStart = jack; pointerPoint = null; jack.classList.add('pending'); status(`Selected ${jack.dataset.node}.${jack.dataset.port}. Choose a compatible ${jack.dataset.direction === 'outputs' ? 'input' : 'output'}.`); }
  else if (patchStart === jack) { patchStart.classList.remove('pending'); patchStart = null; drawCables(); }
  else connectPorts(patchStart, jack);
}
function connectPorts(first, second) {
  const a = first.dataset, b = second.dataset;
  if (a.direction === b.direction || a.kind !== b.kind) { status('Choose an output and input with the same signal type.', true); return; }
  const source = a.direction === 'outputs' ? a : b, dest = a.direction === 'inputs' ? a : b;
  patchStart = null; pointerPoint = null;
  edit(q => q.edges.push(cable(source.node, dest.node, source.kind, source.port, dest.port)), `${source.kind.toUpperCase()} cable connected: ${source.node} → ${dest.node}.`);
}
function renderPatchToolbar() {
  const root = $('patch-toolbar'); root.replaceChildren(); root.hidden = view === 'front'; if (view === 'front') return;
  const selected = p.edges[selectedCable];
  const chooser = el('select'); chooser.setAttribute('aria-label', 'Select cable'); chooser.append(option('-1', 'New cable'));
  p.edges.forEach((edge, i) => chooser.append(option(String(i), `${String(i + 1).padStart(2, '0')} · ${edge.from}.${edge.output} → ${edge.to}.${edge.input}`)));
  chooser.value = String(selected ? selectedCable : -1); chooser.onchange = () => { selectedCable = Number(chooser.value); drawCables(); renderPatchToolbar(); };
  const from = el('select'), to = el('select'); from.setAttribute('aria-label', 'Patch source'); to.setAttribute('aria-label', 'Patch destination');
  for (const n of p.nodes) for (const port of portSpecs(n, 'outputs')) from.append(option(`${n.id}|${port.id}|${port.kind}`, `${n.id} · ${port.id} (${port.kind})`));
  if (selected) from.value = `${selected.from}|${selected.output}|${selected.kind}`;
  const destinations = () => {
    const kind = from.value.split('|')[2]; to.replaceChildren();
    for (const n of p.nodes) for (const port of portSpecs(n, 'inputs')) if (port.kind === kind) to.append(option(`${n.id}|${port.id}`, `${n.id} · ${port.id}`));
  };
  from.onchange = destinations; destinations(); if (selected) to.value = `${selected.to}|${selected.input}`;
  const connect = button(selected ? 'Reroute' : 'Connect', () => { const [source, output, kind] = from.value.split('|'), [dest, input] = to.value.split('|'), index = selectedCable; edit(q => { const next = cable(source, dest, kind, output, input); if (selected && index >= 0) q.edges[index] = next; else q.edges.push(next); }, selected ? 'Cable rerouted.' : 'Cable connected.'); });
  const disconnect = button('Remove cable', () => { if (selectedCable < 0 || !p.edges[selectedCable]) return; const index = selectedCable; selectedCable = -1; edit(q => q.edges.splice(index, 1), 'Cable removed.'); });
  disconnect.disabled = selectedCable < 0; disconnect.id = 'disconnect-cable'; root.append(chooser, from, el('span', '→'), to, connect, disconnect);
  if (view === 'graph') {
    const range = el('input'); range.type = 'range'; range.min = .5; range.max = 1.4; range.step = .1; range.value = zoom; range.setAttribute('aria-label', 'Graph zoom');
    range.oninput = () => { zoom = Number(range.value); const world = $('panel').querySelector('.graph-world'); if (world) { world.style.transform = `scale(${zoom})`; drawCables(); } };
    root.append(range, button('Arrange', autoArrange));
  }
  root.append(el('span', view === 'graph' ? 'Drag headers to arrange · click or drag jacks to patch' : 'Audio / Notes / CV · click a cable to select it', 'patch-hint'));
}
function renderRear() {
  const world = el('div', undefined, 'cable-world'), rack = el('div', undefined, 'rear-rack');
  for (const n of p.nodes) {
    const spec = nodeSpec(n), module = el('article', undefined, 'rear-module'); module.style.setProperty('--device', spec.color || '#aaa');
    const title = el('h3', spec.name.split(' / ')[0]), state = el('small', `${n.id} · ${executionLabel(n)}`, 'runtime-label'); state.dataset.runtimeLabel = n.id; title.append(state); module.append(title);
    for (const direction of ['inputs', 'outputs']) {
      const bank = el('div', undefined, `port-bank ${direction}`);
      for (const port of portSpecs(n, direction)) bank.append(portElement(n, port, direction)); module.append(bank);
    }
    rack.append(module);
  }
  world.append(rack); $('panel').append(world); requestAnimationFrame(drawCables);
}
function renderGraph() {
  const world = el('div', undefined, 'cable-world graph-world'); world.style.transform = `scale(${zoom})`;
  for (const [i, n] of p.nodes.entries()) {
    const spec = nodeSpec(n), node = el('article', undefined, `graph-node${selectedNode === n.id ? ' selected' : ''}`);
    node.dataset.graphNode = n.id; node.style.setProperty('--device', spec.color || '#aaa');
    node.style.left = `${n.position?.x ?? 50 + i % 4 * 300}px`; node.style.top = `${n.position?.y ?? 50 + Math.floor(i / 4) * 230}px`;
    const header = el('div', undefined, 'node-handle'), state = el('small', `${n.id} · ${executionLabel(n)}`, 'runtime-label'); state.dataset.runtimeLabel = n.id; header.append(el('h3', spec.name.split(' / ')[0]), state);
    header.tabIndex = 0; header.setAttribute('aria-label', `Move graph node ${n.id} with arrow keys`);
    let keyboardSnapshot;
    header.onkeydown = event => {
      const delta = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key]; if (!delta) return;
      event.preventDefault(); if (rejectWhilePreparing()) return; keyboardSnapshot ||= JSON.stringify(p); const step = event.shiftKey ? 50 : 10;
      n.position = {x: clamp(parseFloat(node.style.left) + delta[0] * step, 0, 9500), y: clamp(parseFloat(node.style.top) + delta[1] * step, 0, 9500)};
      node.style.left = `${n.position.x}px`; node.style.top = `${n.position.y}px`; drawCables();
    };
    header.onkeyup = () => { if (keyboardSnapshot) { remember(keyboardSnapshot); keyboardSnapshot = null; persist(); } };
    header.onblur = header.onkeyup;
    header.onpointerdown = event => {
      if (event.button !== 0) return; event.preventDefault(); if (rejectWhilePreparing()) return; selectedNode = n.id; document.querySelectorAll('.graph-node').forEach(x => x.classList.toggle('selected', x === node));
      const snapshot = JSON.stringify(p), x = event.clientX, y = event.clientY, initial = {x: parseFloat(node.style.left), y: parseFloat(node.style.top)};
      header.setPointerCapture(event.pointerId);
      const move = e => { if (rejectWhilePreparing()) return; n.position = {x: clamp(initial.x + (e.clientX - x) / zoom, 0, 9500), y: clamp(initial.y + (e.clientY - y) / zoom, 0, 9500)}; node.style.left = `${n.position.x}px`; node.style.top = `${n.position.y}px`; drawCables(); };
      const end = () => { header.removeEventListener('pointermove', move); header.removeEventListener('pointerup', end); header.removeEventListener('pointercancel', end); if (snapshot !== JSON.stringify(p)) remember(snapshot); persist(); };
      header.addEventListener('pointermove', move); header.addEventListener('pointerup', end); header.addEventListener('pointercancel', end);
    };
    const ports = el('div', undefined, 'node-ports');
    for (const direction of ['inputs', 'outputs']) {
      const bank = el('div', undefined, `port-bank ${direction}`), specs = portSpecs(n, direction), cv = specs.filter(s => s.kind === 'cv' && direction === 'inputs');
      for (const port of specs.filter(s => !cv.includes(s))) bank.append(portElement(n, port, direction));
      const connectedCV = cv.filter(port => p.edges.some(e => e.to === n.id && e.input === port.id));
      for (const port of connectedCV) bank.append(portElement(n, port, direction));
      const availableCV = cv.filter(port => !connectedCV.includes(port));
      if (availableCV.length) {
        const chosen = availableCV[0];
        const group = portElement(n, chosen, direction), select = el('select', undefined, 'port-select'); select.setAttribute('aria-label', `${n.id} modulation input`);
        for (const port of availableCV) select.append(option(port.id, port.id.replace('cv:', '') + ' CV'));
        select.value = chosen.id; group.querySelector('.port-name').replaceWith(select);
        select.onchange = () => { const jack = group.querySelector('.jack'); jack.dataset.port = select.value; jack.title = `${n.id} · ${select.value} · cv inputs`; jack.setAttribute('aria-label', jack.title); drawCables(); };
        bank.append(group);
      }
      ports.append(bank);
    }
    node.append(header, ports); world.append(node);
  }
  $('panel').append(world); requestAnimationFrame(drawCables);
}
function drawCables() {
  const world = $('panel').querySelector('.cable-world'); if (!world) return;
  let svg = world.querySelector('.patch-svg'); if (!svg) { svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.classList.add('patch-svg'); world.append(svg); }
  svg.replaceChildren(); const rect = world.getBoundingClientRect(), scale = view === 'graph' ? zoom : 1;
  svg.setAttribute('width', String(Math.max(world.scrollWidth, world.clientWidth))); svg.setAttribute('height', String(Math.max(world.scrollHeight, world.clientHeight)));
  const position = jack => { const r = jack.getBoundingClientRect(); return {x: (r.x + r.width / 2 - rect.x) / scale, y: (r.y + r.height / 2 - rect.y) / scale}; };
  const jackFor = (node, port, direction) => [...world.querySelectorAll('.jack')].find(j => j.dataset.node === node && j.dataset.port === port && j.dataset.direction === direction);
  const path = (a, b, color, index = -1) => {
    if (index >= 0) { a = {x: a.x + 9, y: a.y}; b = {x: b.x - 9, y: b.y}; }
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path'), curve = view === 'graph' ? Math.max(60, Math.abs(b.x - a.x) * .5) : 50;
    line.setAttribute('d', view === 'graph' ? `M${a.x},${a.y} C${a.x + curve},${a.y} ${b.x - curve},${b.y} ${b.x},${b.y}` : `M${a.x},${a.y} C${a.x + 90},${a.y + curve} ${b.x - 90},${b.y + curve} ${b.x},${b.y}`);
    line.setAttribute('stroke', color); line.setAttribute('class', `cable-path${index === selectedCable && index >= 0 ? ' selected' : ''}${index < 0 ? ' pending-cable' : ''}`);
    if (index >= 0) { line.dataset.cable = index; line.setAttribute('role', 'button'); line.setAttribute('tabindex', '0'); line.setAttribute('aria-label', `Select cable ${p.edges[index].from} to ${p.edges[index].to}`); line.onclick = () => { selectedCable = index; drawCables(); renderPatchToolbar(); status(`${p.edges[index].kind.toUpperCase()} cable selected. Use Remove cable or Delete.`); }; line.onkeydown = e => { if (e.key === 'Enter') line.onclick(); }; }
    svg.append(line);
  };
  p.edges.forEach((edge, i) => {
    let source = jackFor(edge.from, edge.output, 'outputs'), target = jackFor(edge.to, edge.input, 'inputs');
    if (source && target) path(position(source), position(target), signalColors[edge.kind] || '#aaa', i);
  });
  if (patchStart?.isConnected && pointerPoint) path(position(patchStart), {x: (pointerPoint.x - rect.x) / scale, y: (pointerPoint.y - rect.y) / scale}, signalColors[patchStart.dataset.kind]);
}
function autoArrange() {
  edit(q => {
    const order = validateProject(q), depth = new Map(), rows = new Map();
    for (const id of order) { const incoming = q.edges.filter(e => e.to === id), level = incoming.reduce((a, e) => Math.max(a, (depth.get(e.from) || 0) + 1), 0); depth.set(id, level); const row = rows.get(level) || 0; rows.set(level, row + 1); q.nodes.find(n => n.id === id).position = {x: 35 + level * 285, y: 35 + row * 210}; }
  }, 'Graph arranged by signal flow.', {audio: false});
}
function renderRack() {
  const root = $('panel'), scroll = viewScroll[view]; root.replaceChildren(); root.classList.toggle('graph-viewport', view === 'graph'); patchStart = null;
  renderPatchToolbar(); ({front: renderFront, rear: renderRear, graph: renderGraph})[view](); root.scrollTop = scroll.y; root.scrollLeft = scroll.x;
  document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  $('module-count').textContent = `${p.nodes.length} DEVICES`; $('cable-count').textContent = `${p.edges.length} CONNECTIONS`;
}
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { view = b.dataset.view; selectedCable = -1; renderRack(); });
$('panel').addEventListener('scroll', () => { viewScroll[view] = {x: $('panel').scrollLeft, y: $('panel').scrollTop}; });
window.addEventListener('resize', () => { drawCables(); });

function selectedTrack() { return p.nodes.find(n => n.id === trackId); }
function pattern() { const n = selectedTrack(); return n?.pattern || p.steps; }
function changePattern(change, message) {
  if (rejectWhilePreparing(renderEditor)) return false;
  remember(); const n = selectedTrack(), notes = clone(pattern()); change(notes);
  if (n) n.pattern = notes; else p.steps = notes;
  engine?.updateSequence(p); persist(); renderEditor(); if (message) status(message);
}
function renderTracks() {
  const select = $('track'); select.replaceChildren(option('global', 'Global notes'));
  for (const n of p.nodes) if (['synth', 'fm', 'sequencer', 'vst2', 'vst3', 'midi-output'].includes(n.type)) select.append(option(n.id, `${nodeSpec(n).name.split(' / ')[0]} · ${n.id}`));
  if (![...select.options].some(o => o.value === trackId)) trackId = select.options[1]?.value || 'global'; select.value = trackId;
}
$('track').onchange = () => { trackId = $('track').value; renderEditor(); };
function renderSteps(root) {
  const grid = el('div', undefined, 'steps-grid'), notes = pattern();
  notes.forEach((entry, index) => {
    const box = el('div', undefined, 'step'), active = entry !== null, chord = Array.isArray(entry), pitch = chord ? entry[0] : entry;
    const b = button(active ? noteName(pitch) + (chord && entry.length > 1 ? '+' : '') : '—', () => changePattern(a => { a[index] = a[index] === null ? 48 : null; }), `step-toggle${active ? ' on' : ''}${currentStep === index ? ' current' : ''}`);
    b.dataset.step = index; b.setAttribute('aria-label', `Toggle step ${index + 1}`); b.setAttribute('aria-pressed', String(active));
    const input = el('input', undefined, 'pitch-input'); input.type = 'number'; input.min = 24; input.max = 96; input.value = pitch ?? 48; input.disabled = !active; input.setAttribute('aria-label', `MIDI pitch step ${index + 1}`);
    input.onchange = () => { const value = Number(input.value); if (!Number.isInteger(value) || value < 24 || value > 96) { input.value = pitch ?? 48; return; } changePattern(a => { a[index] = Array.isArray(a[index]) ? [value, ...a[index].slice(1)] : value; }); };
    box.append(el('span', String(index + 1).padStart(2, '0'), 'step-number'), b, input); grid.append(box);
  });
  root.append(grid); const foot = el('div', undefined, 'editor-footnote'); foot.append(el('span', 'Click a pad to toggle · edit MIDI pitch below · chords in Piano roll'), el('span', '1 BAR / 16 × 1/16')); root.append(foot);
}
function renderPiano(root) {
  const roll = el('div', undefined, 'piano-roll'), notes = pattern();
  for (let pitch = 83; pitch >= 36; pitch--) {
    const black = [1, 3, 6, 8, 10].includes(pitch % 12); roll.append(el('div', noteName(pitch), 'piano-pitch'));
    for (let step = 0; step < 16; step++) {
      const pitches = notes[step] === null ? [] : Array.isArray(notes[step]) ? notes[step] : [notes[step]], active = pitches.includes(pitch);
      const cell = button('', () => changePattern(a => {
        let value = a[step] === null ? [] : Array.isArray(a[step]) ? [...a[step]] : [a[step]];
        if (value.includes(pitch)) value = value.filter(n => n !== pitch); else if (value.length < 8) value.push(pitch);
        value.sort((a, b) => a - b); a[step] = value.length ? trackId === 'global' ? value.at(-1) : value.length === 1 ? value[0] : value : null;
      }), `piano-cell${black ? ' black-row' : ''}${step % 4 === 0 ? ' beat' : ''}${active ? ' active' : ''}`);
      cell.dataset.step = step; cell.setAttribute('aria-label', `${noteName(pitch)} step ${step + 1}`); cell.setAttribute('aria-pressed', String(active)); roll.append(cell);
    }
  }
  root.append(roll); requestAnimationFrame(() => { roll.scrollTop = 240; }); root.append(el('p', trackId === 'global' ? 'Global notes are monophonic. Choose an instrument or PULSE track for eight-note chords.' : 'Click to add or remove notes. Up to eight notes per step; sixteen live voices per instrument.', 'editor-footnote'));
}
let automationTarget = 'f1|cutoff';
function renderAutomation(root) {
  const toolbar = el('div', undefined, 'automation-controls'), select = el('select'); select.setAttribute('aria-label', 'Automation target');
  for (const n of p.nodes.filter(localNode)) for (const [key, spec] of Object.entries(nodeSpec(n).params)) select.append(option(`${n.id}|${key}`, `${n.id} · ${spec.label}`));
  if (![...select.options].some(o => o.value === automationTarget)) automationTarget = select.options[0]?.value;
  select.value = automationTarget; select.onchange = () => { automationTarget = select.value; renderEditor(); };
  const [nodeId, param] = (automationTarget || '').split('|'), n = p.nodes.find(n => n.id === nodeId), def = n && nodeSpec(n).params[param];
  let lane = p.automation?.find(a => a.nodeId === nodeId && a.param === param);
  toolbar.append(select);
  toolbar.append(button(lane ? lane.enabled === false ? 'Enable lane' : 'Disable lane' : 'Add lane', () => {
    if (rejectWhilePreparing(renderEditor) || !def) return;
    remember(); p.automation ||= [];
    if (lane) lane.enabled = lane.enabled === false;
    else { p.automation.push({id: `auto_${nodeId}_${param}`, nodeId, param, enabled: true, values: new Array(16).fill(n.params[param])}); }
    engine?.updateSequence(p); persist(); renderEditor();
  }));
  if (lane) toolbar.append(button('Remove', () => { if (rejectWhilePreparing(renderEditor)) return; remember(); p.automation = p.automation.filter(a => a !== lane); engine?.updateSequence(p); persist(); renderEditor(); }));
  root.append(toolbar);
  if (!lane || !def) { root.append(el('p', 'Choose a control, add a lane, then draw its value across sixteen steps.', 'empty-editor')); return; }
  const grid = el('div', undefined, 'automation-grid');
  lane.values.forEach((value, step) => {
    const box = el('label', undefined, 'automation-step'), out = el('output', format(param, value, def)), input = el('input');
    input.type = 'range'; input.min = def.min; input.max = def.max; input.step = def.step; input.value = value; input.disabled = lane.enabled === false; input.setAttribute('aria-label', `${nodeId} ${param} automation step ${step + 1}`);
    let snapshot;
    const restore = () => { input.value = lane.values[step]; out.textContent = format(param, lane.values[step], def); };
    const begin = () => { if (rejectWhilePreparing(restore)) return false; snapshot ||= JSON.stringify(p); return true; };
    input.onpointerdown = begin; input.onkeydown = begin;
    input.oninput = () => { if (!begin()) return; lane.values[step] = Number(input.value); out.textContent = format(param, lane.values[step], def); engine?.updateSequence(p); persist(); };
    input.onchange = () => { if (snapshot && snapshot !== JSON.stringify(p)) remember(snapshot); snapshot = null; };
    box.append(out, input, el('small', String(step + 1).padStart(2, '0'))); grid.append(box);
  }); root.append(grid);
}
function renderEditor() {
  const root = $('editor'); root.replaceChildren(); ({steps: renderSteps, piano: renderPiano, automation: renderAutomation})[editor](root);
  document.querySelectorAll('[data-editor]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.editor === editor)));
}
document.querySelectorAll('[data-editor]').forEach(b => b.onclick = () => { editor = b.dataset.editor; renderEditor(); });
$('clear-pattern').onclick = () => changePattern(a => a.fill(null), 'Pattern cleared. Undo restores it.');

function instrumentId() {
  const n = selectedTrack(); if (n && ['synth', 'fm', 'vst2', 'vst3', 'midi-output'].includes(n.type)) return n.id;
  if (n?.type === 'sequencer') return p.edges.find(e => e.from === n.id && e.kind === 'midi')?.to || null;
  return p.nodes.find(n => ['synth', 'fm', 'vst2', 'vst3'].includes(n.type) && (localNode(n) || engine?.externalStatus(n.id)?.state === 'active') && n.enabled !== false)?.id || null;
}
async function press(note, key) {
  if (heldKeys.has(key)) return;
  const entry = {note, id: instrumentId(), released: false, started: false, generation: undefined}; heldKeys.set(key, entry);
  document.querySelectorAll(`[data-key-note="${note}"]`).forEach(n => n.classList.add('held'));
  const audio = await ensureAudio(false); if (audio && !entry.released) { entry.generation = audio.noteOn(note, .8, entry.id); entry.started = true; }
}
function release(key) {
  const entry = heldKeys.get(key); if (!entry) return; entry.released = true; heldKeys.delete(key);
  if (entry.started) engine?.noteOff(entry.note, entry.id, entry.generation); document.querySelectorAll(`[data-key-note="${entry.note}"]`).forEach(n => n.classList.remove('held'));
}
function renderKeyboard() {
  const root = $('keyboard'); root.replaceChildren(); $('octave-label').textContent = `C${octave}–C${octave + 2}`;
  const base = (octave + 1) * 12, whites = [];
  for (let i = 0; i <= 24; i++) if (![1, 3, 6, 8, 10].includes(i % 12)) whites.push(i);
  for (let i = 0; i <= 24; i++) {
    const note = base + i, black = [1, 3, 6, 8, 10].includes(i % 12), b = el('button', i % 12 === 0 ? noteName(note) : '', `piano-key ${black ? 'black' : 'white'}`);
    b.dataset.keyNote = note; b.setAttribute('aria-label', `Play ${noteName(note)}`);
    if (black) b.style.left = `${whites.filter(n => n < i).length / whites.length * 100}%`;
    b.onpointerdown = event => { event.preventDefault(); b.setPointerCapture(event.pointerId); press(note, `pointer${event.pointerId}`); };
    b.onpointerup = event => release(`pointer${event.pointerId}`); b.onpointercancel = b.onpointerup; b.onlostpointercapture = b.onpointerup;
    b.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); press(note, `button${note}`); } };
    b.onkeyup = () => release(`button${note}`); root.append(b);
  }
}
$('octave-down').onclick = () => { if (octave > 1) { octave--; renderKeyboard(); } };
$('octave-up').onclick = () => { if (octave < 5) { octave++; renderKeyboard(); } };
const keyboardMap = 'awsedftgyhujkolp;';
window.addEventListener('keydown', event => {
  if (event.target.closest('input,select,textarea') || $('drawer').open) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); (event.shiftKey ? $('redo') : $('undo')).click(); return; }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); $('save').click(); return; }
  if (event.key === ' ' && event.target.tagName !== 'BUTTON') { event.preventDefault(); if (!event.repeat) $('play').click(); return; }
  if (event.key === 'Escape') { patchStart = null; drawCables(); engine?.panic(); }
  if (event.key === 'Delete' && selectedCable >= 0 && view !== 'front') { event.preventDefault(); $('disconnect-cable')?.click(); }
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  const index = keyboardMap.indexOf(event.key.toLowerCase()); if (index >= 0) { event.preventDefault(); press((octave + 1) * 12 + index, event.code); }
});
window.addEventListener('keyup', event => release(event.code));
window.addEventListener('blur', () => { for (const key of [...heldKeys.keys()]) release(key); });

$('midi').onclick = async () => {
  if (!navigator.requestMIDIAccess) { status('Web MIDI is unavailable in this browser. Use the on-screen or computer keyboard.', true); return; }
  try {
    midiAccess ||= await navigator.requestMIDIAccess({sysex: false}); await ensureAudio(false);
    const attach = () => {
      for (const input of midiAccess.inputs.values()) input.onmidimessage = ({data}) => {
        const command = data[0] & 0xf0, note = data[1], velocity = data[2];
        const identity = `${input.id}|${data[0] & 0x0f}|${note}`;
        if (command === 0x90 && velocity) { const id = instrumentId(), generation = engine?.noteOn(note, velocity / 127, id); midiHeld.set(identity, {note, id, generation}); }
        else if (command === 0x80 || command === 0x90) { const entry = midiHeld.get(identity); if (entry) { if (sustain) sustainNotes.add(entry); else engine?.noteOff(entry.note, entry.id, entry.generation); midiHeld.delete(identity); } }
        else if (command === 0xb0 && note === 64) { sustain = velocity >= 64; if (!sustain) { for (const n of sustainNotes) engine?.noteOff(n.note, n.id, n.generation); sustainNotes.clear(); } }
        else if (command === 0xb0 && [120, 123].includes(note)) { engine?.panic(); midiHeld.clear(); sustainNotes.clear(); }
      }
      const inputs = [...midiAccess.inputs.values()].filter(input => input.state === 'connected');
      $('midi').replaceChildren(el('span', 'MIDI'), el('br'), el('small', `${inputs.length} input${inputs.length === 1 ? '' : 's'}`));
      status(inputs.length ? `MIDI input: ${inputs.map(input => input.name).join(', ')}. Notes play the selected instrument.` : 'MIDI permission granted. Connect a MIDI controller to play.');
    }; midiAccess.onstatechange = event => { if (event.port?.state === 'disconnected') { engine?.panic(); midiHeld.clear(); sustainNotes.clear(); sustain = false; } attach(); }; attach();
  } catch (error) { status(`MIDI input: ${error.message}`, true); }
};

function download(blob, filename) { const url = URL.createObjectURL(blob), link = el('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 3000); }
$('save').onclick = () => { download(new Blob([JSON.stringify(p, null, 2)], {type: 'application/json'}), `${(p.name || 'webrack').replace(/[^\w-]+/g, '-').toLowerCase()}.webrack.json`); status('Portable project exported.'); };
$('load').onclick = () => $('file').click();
$('file').onchange = async () => {
  try { const file = $('file').files[0]; if (!file) return; if (file.size > 1000000) throw Error('Project exceeds 1 MB limit'); await replace(importProject(await file.text()), 'Project imported with its routing and device states.'); }
  catch (error) { status(`Import rejected: ${error.message}`, true); }
  finally { $('file').value = ''; }
};
$('bounce').onclick = () => {
  if (renderWorker) return;
  const seconds = 60 / p.tempo * 16; $('bounce').disabled = true; $('bounce').textContent = 'Rendering…';
  try {
    renderWorker = new Worker(new URL('./dsp/render-worker.js', import.meta.url), {type: 'module'});
    const done = () => { renderWorker?.terminate(); renderWorker = null; $('bounce').disabled = false; $('bounce').textContent = '⇩ Render WAV'; };
    renderWorker.onmessage = ({data}) => {
      if (data.error) status(`Render failed: ${data.error}`, true);
      else { download(new Blob([data.wav], {type: 'audio/wav'}), 'webrack-four-bars.wav'); status('Four bars rendered as 48 kHz stereo WAV. Only browser-native devices are included.'); }
      done();
    }; renderWorker.onerror = event => { status(`Render failed: ${event.message}`, true); done(); };
    renderWorker.postMessage({project: clone(p), seconds}); status('Rendering four bars of browser DSP. Playback can continue.');
  } catch (error) { renderWorker = null; $('bounce').disabled = false; $('bounce').textContent = '⇩ Render WAV'; status(error.message, true); }
};
function stopRecording() { if (recorder?.state === 'recording') recorder.stop(); clearTimeout(recordingTimer); }
$('record').onclick = async () => {
  if (recorder?.state === 'recording') { stopRecording(); return; }
  if (recorder) { status('Finishing the current recording.'); return; }
  if (!globalThis.MediaRecorder) { status('This browser does not provide live recording. Render WAV remains available.', true); return; }
  const audio = await ensureAudio(false); if (!audio) return;
  try {
    const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
    const session = new MediaRecorder(audio.recordDestination.stream, mime ? {mimeType: mime} : undefined); recorder = session; const chunks = [];
    session.ondataavailable = ({data}) => { if (data.size) chunks.push(data); };
    session.onstop = () => { download(new Blob(chunks, {type: session.mimeType}), `webrack-live.${session.mimeType.includes('ogg') ? 'ogg' : 'webm'}`); $('record').classList.remove('recording'); $('record').setAttribute('aria-label', 'Record live output'); status('Live output recording saved.'); if (recorder === session) recorder = null; };
    session.onerror = () => { if (recorder === session) recorder = null; clearTimeout(recordingTimer); $('record').classList.remove('recording'); status('Live recording failed. Render WAV remains available.', true); };
    session.start(1000); $('record').classList.add('recording'); $('record').setAttribute('aria-label', 'Stop recording'); recordingTimer = setTimeout(stopRecording, 120000); status('Recording live output. Click Record again to save; maximum two minutes.');
  } catch (error) { status(`Recording failed: ${error.message}`, true); }
};

$('load-factory').onclick = () => replace(factoryProject($('factory').value), 'Factory session loaded. Previous work is available through Undo.');

function capabilities() {
  const c = detectCapabilities(); return {...c, audioContext:c.audio, webAssembly:c.wasm, sharedArrayBuffer:c.sharedMemory, webSerial:c.serial, webHID:c.hid, webMIDI:c.midi, webUSB:!!navigator.usb, mediaDevices:c.mediaCapture, liveRecording:c.audioRecording};
}
function diagnostics() {
  return {project:clone(p),view,editor,trackId,playing:!!engine?.playing,recording:recorder?.state||'inactive',
    engine:{mode:engine?.mode||'stopped',state:engine?.ctx?.state||'closed',sampleRate:engine?.ctx?.sampleRate||null,baseLatency:engine?.ctx?.baseLatency??null,outputLatency:engine?.ctx?.outputLatency??null,
      compensationSamples:engine?.stage?.latencySamples||0,stats:clone(engine?.stats||{}),externalMetrics:clone(engine?.externalMetrics||{}),
      bindings:p.nodes.filter(n=>!localNode(n)).map(n=>({id:n.id,label:executionLabel(n),binding:engine?.externalStatus(n.id)||null}))},
    capabilities:capabilities(),backends:backendSupport(),hardware:hardwareSnapshot?clone(hardwareSnapshot):null,binary:binaryPanel?.snapshot()||null};
}
Object.defineProperty(window,'__webrackDiagnostics',{value:diagnostics,writable:false});
function renderDiagnostics() {
  const root = $('diagnostics-panel'); root.replaceChildren(); const data = diagnostics();
  root.append(el('h3', 'Browser capabilities'), el('p', 'Feature detection is performed locally. Opening this panel does not request device permissions.'));
  const grid = el('div', undefined, 'diagnostic-grid'); for (const [name, supported] of Object.entries(data.capabilities)) { const row = el('div', undefined, 'diagnostic-item'); row.append(el('strong', name), el('span', supported ? 'AVAILABLE' : 'UNAVAILABLE')); grid.append(row); } root.append(grid);
  root.append(el('h3', 'Audio execution'));
  const table = el('table');
  for (const [key, value] of [['Engine', data.engine.mode], ['Context state', data.engine.state], ['Sample rate', data.engine.sampleRate ? `${data.engine.sampleRate} Hz` : 'Not started'], ['Reported base latency', data.engine.baseLatency === null ? 'Unavailable' : `${(data.engine.baseLatency * 1000).toFixed(2)} ms`], ['Reported output latency', data.engine.outputLatency === null ? 'Unavailable' : `${(data.engine.outputLatency * 1000).toFixed(2)} ms`], ['Rendered frames', data.engine.stats.frames || 0], ['Live voices', data.engine.stats.voices || 0], ['Contained non-finite values', data.engine.stats.nonFinite || 0], ['Dropped control events', data.engine.stats.eventDrops || 0]]) { const row = el('tr'); row.append(el('th', key), el('td', String(value))); table.append(row); } root.append(table);
  root.append(el('p', 'Browser-reported latency is not a physical loopback measurement. Hardware xruns and end-to-end acoustic latency are not instrumented by these counters. Offline render throughput does not establish glitch-free real-time playback.'));
  root.append(el('h3', 'Saved backend state'));
  for (const n of p.nodes) root.append(el('p', `${n.id}: ${executionLabel(n)} · ${n.backend}`));
  root.append(button('Refresh diagnostics', renderDiagnostics));
}
function renderHelp() {
  const root = $('help-panel'); root.innerHTML = '<h3>Make your first sound</h3><p>Press <strong>Play</strong> to hear the included factory session. Use the piano keys or A W S E D F T G Y H U J on your computer keyboard to play the selected instrument. The audio engine starts only after an explicit interaction.</p><h3>Shape and patch</h3><p>Drag knobs vertically, use their sliders or arrow keys, and hold Shift while dragging for fine control. Double-click a knob to restore its default. Device presets provide starting points. Power mutes a device; it does not bypass it.</p><p>In <strong>Patchbay</strong>, click an output jack and then a compatible input, or drag between them. Audio is amber, notes are violet and CV modulation is mint. The dropdowns provide the same connections with keyboard access. Click a cable, then Remove cable or Delete. Cycles require a future explicit feedback processor; internal effect feedback is already bounded.</p><p><strong>Graph</strong> shows the same project. Drag device headers to arrange it, use Zoom to explore, and Arrange to organise the signal flow. Each node exposes a selectable modulation jack for its continuous controls.</p><h3>Compose a phrase</h3><p>Choose a PULSE or instrument track. Toggle pads and change their MIDI pitch in Steps; add chords by clicking cells in Piano roll. Global notes are monophonic. Automation lanes hold sixteen step-indexed parameter values with smoothing. Modulation and note timing are driven by the audio sample clock on the worklet path.</p><h3>Keep what you make</h3><p>Edits are recovered locally in this browser. <strong>Save project</strong> exports portable JSON; Open imports it. Undo and Redo retain fifty edits in this session. Factory loading can be undone. <strong>Render WAV</strong> exports four bars of the original browser DSP, including notes, effects and automation. The red Record button records live output as WebM or Ogg, including live playing, for up to two minutes.</p><h3>Hardware and plugins</h3><p>Physical DSP controls, explicit audio returns and optional Windows instruments share this rack and its cables. Unavailable backend devices retain their state and routing with silent outputs. A simulated device is labelled explicitly. AudioWorklet needs no shared memory or cross-origin isolation for the core rack. The explicit Web Audio reference mode uses main-thread lookahead and different built-in filter and reverb algorithms.</p><h3>Evaluation notes</h3><p>Start with a low external monitor level. The software output stage is bounded but cannot determine your amplifier or headphone level. The current product is Experimental / Draft / HOLD. MIDI, USB and serial support are capability-detected; their availability depends on the browser and device.</p><p><a href="docs/user-guide.md" target="_blank" rel="noopener">User guide</a> · <a href="docs/architecture.md" target="_blank" rel="noopener">Architecture</a> · <a href="https://github.com/techrote/WebRACK" target="_blank" rel="noopener">Source repository</a></p>';
}
async function openDrawer(name) {
  for (const item of ['library', 'hardware', 'binary', 'diagnostics', 'help']) $(`${item}-panel`).hidden = item !== name;
  $('drawer-title').textContent = {library: 'THE INSTRUMENT ROOM', hardware: 'PHYSICAL DSP FABRIC', binary: 'LEGACY PLUGIN LAB', diagnostics: 'SYSTEM DIAGNOSTICS', help: 'THE WEBRACK FIELD GUIDE'}[name];
  if (!$('drawer').open) $('drawer').showModal();
  if (name === 'library') renderLibraryDrawer();
  if (name === 'hardware' && !hardware) {
    try { const {mountHardwareRackPanel} = await import('./runtime/hardware-rack-panel.js');
      hardware = mountHardwareRackPanel($('hardware-panel'), {getEngine:()=>engine,ensureAudio,getProject:()=>p,upsertDevice:upsertExternalDevice,editProject:edit,retainParameters,retainState,
        onState:snapshot=>{hardwareSnapshot=snapshot;updateButtons();},onError:message=>status(message,true)});
    } catch (error) { $('hardware-panel').replaceChildren(el('h3','Hardware adapter unavailable'),el('p',error.message)); }
  }
  if (name === 'hardware') hardware?.refresh();
  if (name === 'binary' && !binaryPanel) {
    try { const {mountPluginRackPanel} = await import('./runtime/plugin-rack-panel.js');
      binaryPanel = mountPluginRackPanel($('binary-panel'), {getEngine:()=>engine,ensureAudio,getProject:()=>p,upsertDevice:upsertExternalDevice,retainState,
        onParameterChange:(id,key,value)=>{if(rejectWhilePreparing())return false;const n=p.nodes.find(n=>n.id===id);if(!n||!Object.hasOwn(n.params,key))return false;n.params[key]=value;engine?.update(n);controlViews.get(id+'|'+key)?.();persist();return true;},
        onState:(id,state)=>{externalStates.set(id,state);updateButtons();}});
    } catch (error) { $('binary-panel').replaceChildren(el('h3','Binary experiment unavailable'),el('p',error.message)); }
  }
  if (name === 'binary') binaryPanel?.refresh();
  if (name === 'diagnostics') renderDiagnostics(); if (name === 'help') renderHelp();
}
document.querySelectorAll('[data-drawer]').forEach(b => b.onclick = () => openDrawer(b.dataset.drawer));
$('close-drawer').onclick = () => $('drawer').close();
$('drawer').addEventListener('click', event => { if (event.target === $('drawer')) { const rect = $('drawer').getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('drawer').close(); } });

const outputMonitor = new OutputMonitor($('scope'), {getAnalyser:()=>engine?.analyser,label:document.querySelector('.scope-caption span'),
  onMeter:({peak,rms,db})=>{
    $('peak-readout').textContent=Number.isFinite(db)?db.toFixed(1)+' dBFS':'−∞ dBFS';
    const meter=clamp((db+60)/60*100,0,100);$('meter-left').style.height=meter+'%';$('meter-right').style.height=meter+'%';
    if(engine?.mode==='Web Audio reference')engine.stats={...engine.stats,peak,rms};
  }});
function renderAll() {
  $('project-name').value = p.name || 'Untitled rack'; $('tempo').value = p.tempo;
  $('session-description').textContent = p.name === 'The relay room' ? 'Percussive copper, glass chords and a firmware-matched stereo echo.' : p.name === 'Glass observatory' ? 'A slow constellation of phase, glass and stereo space.' : p.name === 'Voltage garden' ? 'Resonant motion, saturated pulses and deliberate little accidents.' : 'Warm subtractive motion meets a little FM glass.';
  renderTracks(); renderRack(); renderEditor(); updateButtons();
}
renderLibrary(); renderAll(); renderKeyboard(); if (recoveryMessage) status(recoveryMessage);
window.addEventListener('beforeunload', () => { try { localStorage.setItem('webrack-project-v2', JSON.stringify(p)); } catch {} });
