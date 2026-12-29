# WebRACK 001 — execution architecture

**Experimental / Draft / HOLD.** This describes implemented behavior of the cumulative workstation. Future backend names are preserved contracts, not evidence that those backends execute.

## One project, three views

Front rack, rear patchbay, spatial graph, note editors and automation all edit the same version-2 project. A device has a stable ID, backend, type, controls, typed ports, optional pattern, display state and position. External descriptors also retain parameter specifications, declared latency and opaque state. Import migrates the foundation format, validates encoded size and topology, and preserves unavailable devices without starting them.

`src/graph.js` owns catalogue definitions, validation, stable compilation and declared parallel-path latency. `src/app.js` owns the selected project and transactional edits. The previous project remains selected if preparation fails. Undo/Redo history moves only after a successful replacement. Local recovery and stopped-project imports validate physical-send ancestry before accepting a candidate.

| Selected bound | Scope |
|---|---|
| 64 devices / 256 edges | A portable project |
| 128 automation lanes | Native parameter automation |
| 16 voices per instrument | Bounded native synthesis pool |
| 8 notes per step | Instrument/sequencer chord |
| 512 native queued events | Sample-indexed live input |
| 256 external events | One worklet event batch |
| 16 live external audio inputs | Current rack adapter limit |
| 16 live external note devices | Includes event-only physical MIDI |
| 2048 frames | Maximum supported native callback buffer |
| 1,000,000 encoded UTF-8 bytes | Project import/validation limit |
| 256 KiB encoded state per device | Preserved external state ceiling |
| Four seconds of stereo delay storage | Total transport compensation budget |

These are admission limits, not supported-load performance guarantees. The native phrase is sixteen sixteenth-note steps; WAV rendering repeats four bars.

## Native audio and reference mode

The preferred path is `RackAudio → AudioWorkletNode → RackDSP`. All catalogue DSP and sequencer event timing run in the worklet. The same scalar engine renders deterministic fixtures and offline WAVs in a worker. Graph construction allocates fixed buffers and voice pools; the sample render loop does not construct voices, buffers, promises or graph objects. Meter/event messages use bounded records, with browser message serialization outside the arithmetic itself.

The engine supports polyphonic subtractive/FM voices, resonant filtering, delay, reverb, chorus, saturation, mixing, pan, modulation and the selected FX05 port. Parameters are smoothed. FX05 retains its own native smoothing, PCM16 history and fixed 48 kHz contract. Finite guards contain invalid values; the output stage removes DC near 5 Hz, ramps startup and bounds digital amplitude. This is not a calibrated external monitoring safeguard or a true-peak mastering limiter.

The explicit Web Audio reference mode uses native browser nodes and main-thread lookahead. Its filters and convolution reverb are different implementations, not numerically equivalent substitutes. FX05 is deliberately unavailable/silent there and the interface reports that fact. Reference reverb rebuilding coalesces control updates and retires old convolvers; native voice release and pooling are bounded.

The native worklet needs no SharedArrayBuffer. It remains functional on a plain local server without cross-origin isolation. Capability checks validate actual APIs and WebAssembly SIMD support without requesting device permission.

## Graph replacement and lifecycle

`RackAudio` owns the AudioContext, the selected graph, preparing/retiring graphs, record destination and separate send tap. Its mutation queue serializes attachment, detachment and replacement. Each asynchronous lifetime carries an epoch; late completion after Stop cannot revive an old graph or guest.

A candidate worklet reports readiness before selection. Declared compensation delays are warmed against the advancing audio clock while the old graph remains selected, then the output crossfades over 25 ms. Retired nodes are disconnected. A suspended clock causes a bounded preparation failure rather than an indefinite wait.

Replacement preserves portable controls/patterns/routing, but can restart oscillator phase, envelopes, echo/reverb tails and guest note activity. It is not a seamless arbitrary plugin-state migration. The UI makes transaction ownership explicit so concurrent edits do not silently disappear during staging.

External source cleanup is identity-specific. A stale callback can detach only its own source, never a later replacement with the same device ID. Source connection failures clean the entire partial graph. Timeouts bound audio startup, processor readiness, adapter callbacks, cleanup and context closure. Processor failures mute affected output and retain useful failure identity.

Old adapter ownership remains tracked while a replacement prepares. Terminal cleanup waits for bounded in-flight note/Panic work and invokes the exact old adapter's final Panic even after its map entry or engine epoch changes. Shared-owner replacement retains the transport while cancelling old notes. Live keyboard releases carry their original binding generation.

A source is reported ACTIVE only when its binding belongs to the selected graph. Allocation of a pending binding during prewarming reports INITIALIZING. Saved descriptions, simulations, failed instances and disabled devices remain distinguishable in all rack views.

## External PCM, events and compensation

An audio adapter attaches a real AudioNode from the same AudioContext to a described external device. Native graph inputs receive those actual PCM channels; missing inputs produce silence. The graph does not synthesize a replacement sound for unavailable hardware or plugins.

The worklet emits bounded, sample-indexed note batches for active external instruments. A finite event queue on the control side forwards them through generation and Panic barriers. Note-on/off pairs are admitted together. Queue overflow and late events are observable. External instruments have no implicit Global notes fallback: an incoming PULSE cable or an explicit instrument pattern is required.

An event-only adapter attaches an opaque owner and note/Panic handlers without an AudioNode or PCM input. Its descriptor has a MIDI notes input and no audio output. The worklet compiles it into the event-routing set separately from PCM inputs. Physical MIDI preserves routing, pattern and advisory identity, but a page load cannot automatically select its port. Timing uses an actual AudioContext output-timestamp pair, with a labelled current-time fallback and bounded future queue. A physical return remains a separate device with unmeasured latency.

The Windows adapter converts native event frames into requested audible AudioContext times, including render-ahead and a 20 ms control allowance. Native routes that meet a more delayed branch are delayed by the graph compiler. The renderer uses preallocated delay lines; musical echo time is not treated as transport latency.

Compensation uses **declared** latency. An unmeasured physical route is not measured at zero latency merely because the current software binding adds no known extra delay. Browser capture, output, OS resampling, device clocks and acoustic latency remain separate authorities. Automatic physical loopback measurement and adaptive multi-device resampling are not implemented.

## Windows guest execution

The selected playable backend is a same-origin, explicitly started, pinned Boxedwine/WebAssembly runtime with Wine and a VST host. The browser never delegates plugin execution to a native companion. A verified installer fetches the upstream runtime separately; no commercial plugin binary is bundled.

The main instrument bay permits only PoCSynth VST3, PoCSynth VST2 and Dexed 0.9.3 from that release. Its parameter panel comes from the actual processor description. State capture stores bounded opaque bytes plus explicit normalized parameter values. The tested PoCSynth VST3 has empty opaque component/controller payload, so explicit parameter restoration is essential; a successful byte transfer alone is insufficient evidence.

Guest DSP runs in emulator threads. The WebRACK worklet copies bounded PCM into shared rings, publishes work requests and reads completed responses. It never synchronously waits for the guest. Missing output is zeroed and counted. A stalled guest cannot overwrite an unbounded backlog. Generation changes and processor faults stop the stream.

The main rack defaults to 4096 render-ahead frames and B256 guest blocks at 48 kHz, plus 960 control-allowance frames. Guest block size, browser callback size and end-to-end latency are different quantities. Parameter restoration batches at most 32 parameters per guest block and waits for acknowledgement. This avoids overflowing the finite event ABI for Dexed's 155 controls.

Panic cancels queued guest notes and closes an instrument output gate until the next scheduled note. This is necessary because a plugin can interpret all-notes-off as a release envelope rather than immediate silence. Existing downstream native effect tails can still decay. Stop discards the guest, disconnects capture/send resources and closes the context. Reload preserves the description but starts none of these resources.

This runtime is not a security boundary for arbitrary untrusted uploads; the executable evaluator uses a fixed, inspected fixture allowlist. Native editor hosting, arbitrary plugin installation and general x64 compatibility remain separate research. See the [binary research record](binary-research.md) for full-system QEMU, Wine and x64 milestones, including unsuccessful experiments.

## Physical control and audio

Control and PCM have separate ownership:

| Route | Implemented contract |
|---|---|
| Custom Web Serial | Explicit matching-firmware confirmation, versioned handshake, manifest, bounded JSON RPC, state and telemetry |
| USBaudio FX HID | Known VID/PID/product/report identity, actual status decoding and bounded preset/bypass commands |
| WiDAC HID | Selected firmware's read-only status; unsupported write control is not invented |
| Standard MIDI output | Explicit permission/selection, shared PULSE/keyboard/note-editor binding, clock mapping and owned-note cleanup |
| Browser-managed audio input | Explicit getUserMedia selection, zero initial gain, actual track settings, shared-rack return |
| Separate hardware send | Explicit output endpoint, independent gain starting at zero, source selected by the visible graph cable |
| Control simulator | Deterministic discovery/commands/state/unplug, explicitly no physical PCM |

A separate send excludes any upstream physical return. Rewiring or deleting its visible cable changes the actual tapped signal. It never silently keeps the old tap after cable removal. The default return connects to the master, outside the send path. Capture acceptance can be asynchronous; until the rack accepts ownership, it stays muted and disconnected from a direct monitor fallback.

The custom serial client bounds frame length, queued requests and acknowledgement lifetime. Per-parameter mutation revisions prevent a delayed old reply from overwriting newer acknowledged state. This assumes supported firmware applies mutations in receive order. It is not evidence that the inspected donors implement the proposed protocol.

The bounded PCM ring and drift estimator are independently tested utilities. They are not a live serial PCM transport or active clock-reconciliation service. Native UDP WiDAC packets cannot simply be sent by a standard browser page. No firmware reset, automatic flashing or blind serial probing is performed.

## Persistence, evidence and dependency boundaries

Unknown/unavailable backend descriptions retain their parameters, routing and state. Explicit fallback changes identity visibly. WAM, WebCLAP, a native companion, network DSP and an integrated x64 plugin runtime remain planned/research capabilities unless their own evidence states otherwise.

The [qualification index](qualification.md) separates scalar numerical comparisons, actual browser rendering, sustained guest playback, OS-hosted CI and physical listening. Source hashes accompany local browser receipts when integration changes were still uncommitted. Recovered work was requalified after the temporary execution volume was lost; records that did not survive were not recreated as measurements.

The standalone evaluator is built from a clean committed tree, excludes optional runtime binaries and contains a per-file hash manifest. The scoped FX05 MIT notice remains in its source. Emulator, host, plugin and firmware licensing authorities are recorded separately from the currently unselected project-wide WebRACK licence.
