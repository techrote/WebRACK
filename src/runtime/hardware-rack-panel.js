import {mountHardwarePanel} from '../hardware/panel.js';
import {hardwareRackNode, audioInputRackNode} from './external-devices.js';
import {validateSendTap} from './send-routing.js';
import {createMidiRackDevice} from './midi-device.js';
import {cable, portSpecs} from '../graph.js';

const el = (tag, text) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return n; };

/** Discovery and audio stay independent; only explicit capture creates live PCM. */
export function mountHardwareRackPanel(host, {getEngine, ensureAudio, getProject, upsertDevice, editProject, retainParameters, retainState, onState = () => {}, onError = () => {}}) {
  host.replaceChildren(); let snapshot = null, describedId = null, pendingIdentity = null, inputId = null, midiRack = null;
  const captures = new Map(), panelHost = el('div'), routing = el('section'); routing.className = 'external-routing';
  const sendSelect = el('select'); sendSelect.setAttribute('aria-label', 'Rack send source');
  const sendLabel = el('label', 'Source for separate hardware send '); sendLabel.append(sendSelect);
  const sendButton = el('button', 'Set send source'); sendButton.type = 'button';
  const sendStatus = el('p', 'Select a source that does not receive a physical audio return. The actual send starts muted and requires an explicitly selected output endpoint.');
  routing.append(el('h3', 'RACK SEND / RETURN'), sendLabel, sendButton, sendStatus); host.append(routing, panelHost);
  const safeId = text => ('hw_' + text.replace(/[^a-zA-Z0-9_-]/g, '_')).slice(0, 64);
  const api = mountHardwarePanel(panelHost, {
    getAudioContext: () => getEngine()?.ctx,
    getAudioSend: () => getEngine()?.getSendTap(),
    onMidiState: next => midiRack?.onMidiState(next),
    onDeviceChange: next => {
      snapshot = next; onState(next);
      if (!next.manifest) return;
      const matching = getProject().nodes.find(n => n.type === 'hardware' && n.state?.manifest?.deviceId === next.manifest.deviceId);
      if (matching) {
        describedId = matching.id; retainParameters(matching.id, next.parameters || {});
        retainState(matching.id, {lastObservedStatus: next.status}); return;
      }
      if (!['simulated', 'connected-unqualified'].includes(next.status) || pendingIdentity === next.manifest.deviceId) return;
      pendingIdentity = next.manifest.deviceId;
      const base = safeId(next.manifest.deviceId); let id = base, suffix = 1; while (getProject().nodes.some(n => n.id === id)) id = base.slice(0, 59) + '_' + suffix++;
      const descriptor = hardwareRackNode(next, {id, position: {x: 60, y: 700}});
      Promise.resolve(upsertDevice(descriptor, {connect: false, sequence: false})).then(ok => {
        if (ok) describedId = id;
      }).catch(error => onError(error.message)).finally(() => { if (pendingIdentity === next.manifest.deviceId) pendingIdentity = null; });
    },
    onAudioState: data => {
      if (data.status === 'disconnected' && inputId) retainParameters(inputId, {level: 0});
      else if (Number.isFinite(data.level)) {
        if (['monitoring', 'capturing-muted'].includes(data.status) && inputId) retainParameters(inputId, {level: data.level});
        if (['sending', 'sending-muted', 'send-disconnected'].includes(data.status)) retainParameters('hardware_send', {level: data.level});
      }
      onState(snapshot);
    },
    onAudioSource: async ({source, context, settings, label, captureId}) => {
      if (!source) {
        const record = captures.get(captureId); captures.delete(captureId);
        if (record) void record.engine.detachExternal(record.id, {dispose: false, expectedNode: record.source}).catch(() => {});
        onState(snapshot); return true;
      }
      const engine = getEngine(); if (!engine?.running || engine.mode !== 'AudioWorklet' || context !== engine.ctx) throw Error('Shared hardware routing requires the active AudioWorklet engine');
      const saved = getProject().nodes.find(n => n.backend === 'usb-audio' && n.type === 'audio-input');
      let id = saved?.id || 'audio_return', i = 1; while (!saved && getProject().nodes.some(n => n.id === id)) id = 'audio_return_' + i++;
      inputId = id;
      const record = {id, source, engine}; captures.set(captureId, record);
      const node = audioInputRackNode({id, name: label || 'Selected audio return', position: saved?.position || {x: 80, y: 800}});
      node.state = {...saved?.state, requiresPermission: true, actualSampleRate: settings?.sampleRate ?? null, actualChannels: settings?.channelCount ?? null, latencyQualified: false};
      try {
        if (!await upsertDevice(node, {connect: true, sequence: false})) throw Error('Rack rejected the audio return');
        if (captures.get(captureId) !== record || getEngine() !== engine) throw Error('Audio return was cancelled');
        await engine.attachExternal(id, source, {latencySamples: 0,
          onParameter: values => { if (Number.isFinite(values.level)) api.audio.monitorLevel(values.level); },
          dispose: () => { if (api.audio.captureRecord?.id === captureId) api.audio.disconnect(); }
        });
        if (captures.get(captureId) !== record || getEngine() !== engine) throw Error('Audio return was cancelled');
        onState(snapshot); return true;
      } catch (error) {
        try { await engine.detachExternal(id, {dispose: false, expectedNode: source}); } catch {}
        if (captures.get(captureId) === record) captures.delete(captureId); throw error;
      }
    }
  });
  midiRack = createMidiRackDevice({getMidi: () => api.midi, getEngine, getProject, ensureAudio, upsertDevice,
    onState: () => onState(snapshot), onError});
  function refresh() {
    const previous = sendSelect.value; sendSelect.replaceChildren();
    for (const n of getProject().nodes) {
      if (!portSpecs(n, 'outputs').some(p => p.kind === 'audio')) continue;
      try { validateSendTap(getProject(), n.id); } catch { continue; }
      const option = el('option', `${n.id} · ${n.name || n.type}`); option.value = n.id; sendSelect.append(option);
    }
    if ([...sendSelect.options].some(n => n.value === previous)) sendSelect.value = previous;
    else if ([...sendSelect.options].some(n => n.value === 'mix')) sendSelect.value = 'mix';
    sendButton.disabled = !sendSelect.options.length;
  }
  sendButton.onclick = async () => {
    try {
      const engine = getEngine(), id = sendSelect.value; if (!engine?.running || engine.mode !== 'AudioWorklet') throw Error('Start AudioWorklet audio before choosing a send');
      validateSendTap(getProject(), id);
      const ok = await editProject(project => {
        let node = project.nodes.find(n => n.id === 'hardware_send');
        if (!node) { node = {id: 'hardware_send', type: 'audio-send', backend: 'usb-audio', name: 'Physical effect send', description: 'Separate output endpoint · explicit permission · starts muted', color: '#b99a70', enabled: true, collapsed: false, position: {x: 800, y: 750}, params: {level: 0}, parameterSpecs: {level: {label: 'Send level', min: 0, max: .5, step: .01, initial: 0}}, ports: {inputs: [{id: 'in', kind: 'audio', channels: 2, maxConnections: 1}], outputs: []}, state: {requiresPermission: true, latencyQualified: false}}; project.nodes.push(node); }
        project.edges = project.edges.filter(e => !(e.to === node.id && e.kind === 'audio')); project.edges.push(cable(id, node.id));
      }, 'Separate hardware send source updated.');
      if (!ok) return; if (getEngine() !== engine) throw Error('Rack stopped while preparing send');
      await engine.setSendTap(id); sendStatus.textContent = `${id} feeds the visible hardware_send cable. Select an output endpoint below, connect the send, then raise its level deliberately.`; onState(snapshot);
    } catch (error) { sendStatus.textContent = error.message; onError(error.message); }
  };
  async function setParameters(node, keys = Object.keys(node.params)) {
    if (node.type === 'audio-input' && keys.includes('level')) { api.audio.monitorLevel(node.params.level); return; }
    if (node.type === 'audio-send' && keys.includes('level')) { api.audio.sendLevel(node.params.level); return; }
    if (node.type !== 'hardware' || node.state?.manifest?.deviceId !== api.controller.manifest?.deviceId || !['simulated', 'connected-unqualified'].includes(api.controller.status)) return;
    for (const key of keys) if (api.controller.snapshot().parameters[key] !== node.params[key]) await api.controller.setParameter(key, node.params[key]);
  }
  function stateFor(node) {
    const midiState = midiRack.snapshot();
    if (node.type === 'midi-output' && midiState.deviceId === node.id && midiState.state === 'failed') return 'FAILED MIDI · NOTES STOPPED';
    if (node.type === 'hardware' && node.state?.manifest?.deviceId === snapshot?.manifest?.deviceId) {
      if (snapshot.status === 'simulated') return 'SIMULATED CONTROL · NO PCM';
      if (snapshot.status === 'connected-unqualified') return 'PHYSICAL CONTROL · AUDIO SEPARATE';
      if (snapshot.status === 'failed') return 'FAILED · CONTROL DISCONNECTED';
    }
    if (node.type === 'audio-send' && api.audio.sendGain) return 'ACTIVE SEND · LATENCY UNMEASURED';
    return null;
  }
  refresh();
  return {...api, midiRack, refresh, setParameters, stateFor, snapshot: () => snapshot, destroy: async () => { await midiRack.destroy(); await api.destroy(); captures.clear(); host.replaceChildren(); }};
}
