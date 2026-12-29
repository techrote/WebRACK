# WebRACK

**An experimental browser workstation for virtual instruments, Windows plugin research and programmable audio hardware.**

WebRACK presents one musical project as a tactile front rack, an editable rear patchbay and a spatial graph. Its instruments, sequencing, effects, recording and project files work locally in the browser. Optional Windows instruments and explicitly opened physical audio returns enter the same rack.

**WR-HETEROGENEOUS-AUDIO-RENAISSANCE-001 · Experimental / Draft / HOLD.** Owner listening and physical-device acceptance remain separate from the retained software evidence. The cumulative pull request is [#5](https://github.com/techrote/WebRACK/pull/5); it has not been merged.

## Launch on Windows

Extract the complete evaluator ZIP into an ordinary folder, then double-click **`000PLAY.bat`**. Keep its console window open and press **PLAY** in the browser. The built-in Windows PowerShell server uses the loopback address, selects an available port starting at 8086 and opens the default browser. The core rack needs no Node installation, Python installation, npm dependency installation, native audio host or emulator.

Use a low initial external monitoring level, then adjust it deliberately. The app cannot determine the physical level of your amplifier or headphones.

For another operating system, or an alternative local server:

```sh
python tools/serve.py --open
# Or:
node tools/serve.mjs --open
```

The Python server requires Python 3.10+. The development checks use Node 24. Opening `index.html` directly as a file is not supported. These servers supply the headers needed by optional shared-memory experiments. Add `--plain` to the Python/Node server, or `-Plain` to `tools/serve.ps1`, to exercise the native rack without cross-origin isolation.

## Make a first session

1. Press **PLAY** for Copper at midnight, then try **Glass observatory**, **Voltage garden** or **The relay room** in Factory sessions.
2. Drag a knob vertically, use its slider or arrow keys, or choose a device preset. Shift-drag gives finer control.
3. Select a track and play the on-screen keyboard or `A W S E D F T G Y H U J`. Edit individual steps or use Piano roll to write chords.
4. Flip to **Patchbay**, select a cable and remove or reroute it. **Graph** edits the same connections and saved device positions.
5. Add a native parameter automation lane, switch the output display between waveform and spectrum, then **Save project**.
6. **Render WAV** creates four bars of native DSP. The red Record button captures live master output, including active external devices, as a browser-supported WebM/Ogg recording.

Pause stops sequencing while retaining live playing. Stop shuts down the audio context and releases its guest/capture/send resources. Reopening a saved project never automatically starts an emulator or chooses physical hardware.

## Included devices and factory racks

| Device | Implemented sound or function |
|---|---|
| VOLT | Polyphonic subtractive voice, four waveforms, envelope and detune |
| PHASE | Polyphonic FM/phase-modulation voice |
| SPECTRA | Resonant low-pass filter |
| ECHO | Stereo feedback delay |
| RELAY / FX05 | Firmware-matched stereo delay with cross-feedback, damping and PCM16 history |
| HALL | Stereo feedback-network reverberation |
| TIDAL | Modulated stereo chorus |
| EMBER | Saturation with dry/wet control |
| BUS / OUTPUT | Mixing, pan and master output |
| ORBIT / PULSE | Modulation and sample-clock sequencing |

The local engine uses original JavaScript DSP inside an AudioWorklet, with fixed voice/event storage. It does not claim a WebAssembly implementation of the native catalogue. RELAY is an explicitly licensed port of one selected embedded DSP source. A separate Web Audio reference path remains available; its filter/reverb differ and FX05 remains visibly silent there.

| Factory | Musical starting point |
|---|---|
| Copper at midnight | Filtered subtractive motion and an independent FM chord part |
| Glass observatory | Slower glass chords, chorus and a larger stereo space |
| Voltage garden | Resonant pulses, saturation and cutoff automation |
| The relay room | Percussive voices, glass harmony and the firmware-matched stereo echo |

The [field guide](docs/user-guide.md) explains controls, presets, recording, recovery and evaluation. Factory descriptions can also be regenerated with `node tools/render-factories.mjs`; that developer utility writes actual WAV audio and portable project JSON.

## Optional Windows instruments

The selected experiment executes existing **32-bit Windows VST2/VST3 binaries through Wine and Boxedwine compiled to WebAssembly**, entirely within the browser. It has produced real plugin PCM, accepted notes and parameter changes, and restored state. It is not general modern VST compatibility.

Run `research/binary/000INSTALL-VST-RUNTIME.bat` once, then reopen **Plugin lab** in the main rack and choose **Start Windows instrument**. The optional installer retrieves a pinned 157,490,610-byte upstream archive and checks its identity. It does not execute a Windows DLL on the host. The main rack accepts the pinned PoCSynth VST3, PoCSynth VST2 and Dexed 0.9.3 instruments; the independent [Binary Lab](research/binary/index.html) also evaluates PoCInvert.

The main rack uses a 4096-frame default render-ahead plus a 20 ms event allowance: **5056 frames / 105.33 ms at 48 kHz**, before browser, driver and acoustic latency. Parallel local audio paths receive declared-latency compensation. Lower latency is an experiment, not a qualified default.

Actual common-rack tests verify sequencing, native effect routing, cable removal/reconnection, parameter effects, Panic, state export, shutdown and recovery. Other measured configurations have underruns, especially during state changes. Arbitrary proprietary plugins, native plugin editors and mature low-latency operation remain outside the delivered compatibility claim.

The separate **x64 QEMU/WebAssembly + Wine experiment** also instantiated an actual Windows VST3 processor/controller and matched the native reference at 128-, 256- and 512-frame block sizes. It uses a newly compiled, pinned open-source fixture. Observed aggregate offline throughput ranges from about **0.92× to 1.23×**; the successful audio-export run was 0.93×. Wasm linear memory was 2300 MiB, not a measured resident-memory peak. Actual returned PCM and a playable WAV are retained. There is no qualified x64 real-time streaming bridge.

See [binary research and exact identities](docs/binary-research.md), [Windows runtime qualification](docs/windows-optional-runtime.md), and the [common-rack execution receipt](evidence/external-rack/external-rack-report.json).

## Physical DSP

**Physical DSP** offers explicit device selection, a control simulator, matching USBaudio/WiDAC HID profiles, a versioned custom-firmware Web Serial client, standard MIDI output and browser-managed USB audio capture/output routing.

Control and sound are separate connections. **Use MIDI output** adds an event-only device to the common rack, connects its notes to PULSE when available, and makes it selectable for the keyboard and note editor. It has no audio output port. Audio capture is selected separately and starts muted. An inspected firmware control protocol does not create a PCM stream.

Audio returns follow visible cables. A separately selected send has its own source cable and endpoint; routing a physical return back into that send is rejected. Stop releases owned streams and attempts owned Note Off messages while MIDI remains connected. Unplug clears host bindings and queues; an externally powered instrument cannot receive a release through a disconnected port. Actual input settings and MIDI clock/queue diagnostics can be inspected without another permission request. See the [MIDI timing and ownership guide](docs/hardware-midi.md).

No inspected donor currently implements the proposed WebRACK JSON serial protocol. Do not select that adapter for an arbitrary board. WiDAC's inspected HID path is telemetry-only; its audio uses the operating system's endpoints. No direct browser UDP audio, serial PCM or automatic independent-device clock reconciliation is claimed.

Start with the [physical connection guide](docs/hardware.md), [pinned donor intake](docs/hardware-intake.md), [owner capture-only project](examples/hardware-owner-capture.webrack.json) or [isolated send/return project](examples/hardware-owner-insert.webrack.json). Generated browser streams and deterministic fixtures qualify the software route; **physical USB execution and listening are NOT-RUN** in this cloud mission.

## Evidence and development

- [Architecture and execution boundaries](docs/architecture.md)
- [Qualification index and retained limitations](docs/qualification.md)
- [Chromium live UI](evidence/rack/chromium-recovered.json), [Firefox live UI on a virtual sink](evidence/rack/firefox-live-virtual.json), and [Firefox offline comparison](evidence/rack/firefox-recovered.json)
- [Hardware qualification](docs/hardware-qualification.md)
- [FX05 native equivalence and scoped licence](docs/hardware-fx05.md)
- [Mission/workstream charters](docs/missions.md)

```sh
npm test
npm run check
python tools/package.py
```

Tests use the built-in Node test runner. Browser qualification utilities additionally need Playwright; those dependencies are for engineering checks, not normal playback. The evaluator packager requires a clean committed source tree and records exact commit/tree identities plus every included file's SHA-256. Optional emulator binaries are excluded.

CI produces both a complete evaluator and a smaller **portable** package, and verifies their per-member hashes, source/receipt identity, ZIP entry safety and independent byte-identical rebuild before upload. The portable package keeps all application code, tests, documentation and raw text measurements, while linking large evidence screenshots to the exact source commit. These images are not needed for playback. Its manifest identifies the linked images and any adjusted documentation links. Reproduce it with `python tools/package.py --compact-evidence --output dist/WebRACK-001-portable.zip`.

The corrective candidate also has a separate [ten-minute Chromium AudioWorklet endurance workflow](.github/workflows/extended-qualification.yml) which samples frame progress and numeric/event-drop counters. It is software-only: hosted browsers do not instrument physical audio xruns, USB round trips or listening.

For development and artifact admission:

```sh
python tools/package.py
python tools/verify-evaluator.py dist/WebRACK-001-evaluator.zip --rebuild
python tools/package.py --compact-evidence --output dist/WebRACK-001-portable.zip
python tools/verify-evaluator.py dist/WebRACK-001-portable.zip --rebuild
```

Rack audio capture now **fails closed** when the common rack rejects a routing callback; it does not quietly connect an audio input to the default output behind the rack. A user-initiated standalone input without a rack callback remains a separately controlled, initially muted monitor. Browser permission prompts and asynchronous devices have bounded application waits; stopping cannot revoke OS permission but does invalidate stale completions.

The project has an original interface; Reason is interaction inspiration, without affiliation or copied assets. The overall WebRACK licence has not been selected. The FX05 source retains its scoped MIT grant. Optional emulator/plugin components have their own GPL/LGPL and other obligations; see the explicit [binary licensing record](docs/binary-research.md#licensing-and-redistribution-record) and hardware provenance before redistributing a combined bundle.
