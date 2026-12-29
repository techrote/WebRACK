# WebRACK 001 — the field guide

**Experimental / Draft / HOLD.** WebRACK is a playable browser instrument: assemble original devices in a rack, patch their signals, write a phrase and record it. The core workstation runs locally in the browser. Its optional legacy-plugin and physical-device paths have separate qualification limits.

## Contents

- [Start the workstation](#start-the-workstation) — launch the portable evaluator and make the first sound.
- [Find your way around](#find-your-way-around) — understand the transport, instrument room, rack and composer.
- [Play and shape an instrument](#play-and-shape-an-instrument) — use the keys, knobs, device presets and MIDI input.
- [Patch the same rack three ways](#patch-the-same-rack-three-ways) — edit audio, notes and modulation without separate project states.
- [Write notes and chords](#write-notes-and-chords) — compose independent instrument patterns and polyphonic phrases.
- [Draw automation](#draw-automation) — vary a parameter over the sixteen-step phrase.
- [Explore the devices](#explore-the-devices) — understand the original instruments and effects plus the selected embedded delay port.
- [Keep and record a session](#keep-and-record-a-session) — recover edits, exchange projects, render WAV and capture live output.
- [Try physical DSP](#try-physical-dsp) — select the correct control adapter and a separate audio transport.
- [Try the legacy-plugin lab](#try-the-legacy-plugin-lab) — launch the genuine, narrowly qualified Windows-binary experiment.
- [Evaluate on Windows](#evaluate-on-windows) — run an owner-side listening and interaction pass.
- [Troubleshooting and limits](#troubleshooting-and-limits) — distinguish permissions, missing dependencies and actual qualification gaps.

## Start the workstation

On Windows, extract the complete evaluator ZIP into an ordinary folder and double-click **`000PLAY.bat`**. Keep its console window open while you use WebRACK. The launcher uses Windows PowerShell to serve the folder on the loopback address and opens your default browser at **http://127.0.0.1:8086/**. It does not install a native DAW, Wine, a plugin host or firmware. The native rack has no npm dependencies to reconstruct.

If your policy or system configuration prevents the PowerShell launcher, either of these alternatives starts the same application:

```sh
python tools/serve.py --open
```

```sh
node tools/serve.mjs --open
```

The Python alternative needs Python 3.10 or newer; the Node alternative needs a current supported Node installation. Run the command from the extracted project folder. Closing the server window stops local serving. Opening `index.html` directly as a file is not the supported launch path: browser module and AudioWorklet loading need the local server.

The first session is **Copper at midnight**. Turn your external monitor or headphone level down, then press **PLAY**. You should hear a warm sequenced voice, filtered and echoed, with an independent FM chord part. The moving pad highlight follows the audio sequencer. The output scope and meters display actual browser output.

Click **PAUSE** to stop the sequencer while leaving live playing available. The square **Stop** button shuts down the AudioContext. A browser can require another explicit click before it allows sound after navigation, suspension or a restart.

## Find your way around

| Area | What it controls |
|---|---|
| Session header | Project name, Undo, Redo, Open and Save project |
| Transport | Play/pause, complete audio Stop, live Record, tempo and WAV rendering |
| Instrument room | Add original instruments, effects and utilities; search their names or descriptions |
| Factory sessions | Load a complete demonstration project; Undo recovers the previous session |
| Rack / Patchbay / Graph tabs | Three views of one set of devices and connections |
| Pulse sequencer | Choose a track, edit steps or chords, and draw parameter automation |
| Keyboard | Play the selected instrument using pointer input or computer keys |
| Output monitor | Switch between the actual output waveform and logarithmic frequency spectrum |
| Bottom bar | Current action status, Physical DSP, Plugin lab, Diagnostics and Help |

Click **WAVEFORM / SPECTRUM** beside the output display to change its view. The spectrum groups FFT bins on a logarithmic frequency axis; its frequency labels help you inspect harmonic content. Meters show digital peak level, not physical loudness at your speakers. Display updates run independently of audio processing.

The rack scrolls independently of the composer, keeping the musical phrase accessible while you adjust devices. Each rack view remembers its own scroll position during the session. On narrow screens, **+ Device** opens the searchable instrument room as a drawer, retaining access to every device while preserving space for the rack and keyboard.

## Play and shape an instrument

The on-screen keyboard starts the audio engine when needed. You can play notes while the sequencer is paused. Select an instrument in the composer track menu to choose the live target. Selecting a PULSE sequencer routes live keys to its first connected instrument. The **Global notes** selection targets the first enabled local instrument or active Windows instrument in rack order.

The computer-key row is:

| Keys | Function |
|---|---|
| `A W S E D F T G Y H U J K O L P ;` | Chromatic notes from the selected keyboard octave |
| Keyboard `−` / `+` buttons | Move the on-screen and computer keyboard down or up an octave |
| Space | Play/pause when a text field, selector or dialog does not own the key |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo outside text-entry controls |
| `Ctrl+S` | Export the project outside text-entry controls |
| Escape | Cancel a pending patch and release voices |
| Delete | Remove the selected cable in Patchbay or Graph |

Drag a rotary control vertically to change it. Hold **Shift when beginning the drag** for fine adjustment. Double-click the knob to restore its catalogue default. The small slider beneath each knob provides an alternative for pointer and keyboard control; arrow keys work when the slider has focus. Its label and value are exposed to assistive technology.

The **DEVICE PRESET** selector changes the real DSP parameters of that device. Presets include warm saw and triangle sounds for VOLT, glass and metallic settings for PHASE, resonant filter settings, delay trails and several spatial effects. Changes remain in the saved project; selecting another preset does not modify an external plugin or connected firmware.

The per-device **POWER** button mutes the device. It does **not** bypass an effect or automatically reconnect its neighbours. A muted processor therefore has a silent output, which is useful when evaluating routing deliberately.

The small device actions collapse, move, duplicate or remove a device. A duplicate has independent parameters and no copied external cables: open Patchbay to wire it. Removing a device removes its cables and automation lanes; Undo restores the complete edit. The master output cannot be duplicated or removed through these controls.

### MIDI input

Click **MIDI / Connect input** to request browser MIDI access. WebRACK does not request SysEx access. Available input ports send notes to the selected instrument; note-off ownership is retained if you change the track while holding a note. Sustain-pedal messages are supported. Device disconnection releases voices so a lost input does not leave an indefinite note.

The button reports the number of connected inputs. Browser support and permission policies vary; **Diagnostics** reports the detected API instead of inferring support from a browser name. The ordinary computer and on-screen keyboards remain available when MIDI is unavailable.

## Patch the same rack three ways

### Front rack

The front exposes device controls and meters. It is also where you add, duplicate, reorder, collapse and mute devices. Reordering changes the visual rack order; the cables still define signal flow.

### Rear patchbay

Each jack has a signal type and a direction:

| Colour | Signal | Typical use |
|---|---|---|
| Amber | Stereo audio | VOLT → SPECTRA → ECHO → BUS → OUTPUT |
| Violet | Notes | PULSE `notes` → VOLT `notes` |
| Mint | CV modulation | ORBIT `out` → SPECTRA `cutoff CV` |

Click an output jack, then a compatible input jack. You can also drag between the two jacks. To use menus, leave **Select cable** at **New cable**, select the source and destination, and click **Connect**. The target menu only offers ports of the source signal type.

Click an existing cable or choose it in **Select cable**. The endpoint menus now display that cable. Change an endpoint and click **Reroute**, or click **Remove cable**. Cable paths are keyboard-focusable; Enter selects a focused cable.

The current local graph supports stereo audio, note events and continuous-control modulation. BUS and OUTPUT accept several audio sources; ordinary effect inputs accept one source. The validator rejects incompatible types, duplicate cables, excess fan-in, missing endpoints and external cycles. Delay and reverb contain their own bounded feedback internally. A visible port declaration does not establish that an unavailable external backend can execute it.

Connecting and disconnecting graph devices can run while transport plays. A newly prepared graph replaces the old graph with a short crossfade. Existing oscillator, delay and reverb runtime histories can restart during that replacement; the saved musical pattern and parameter state remain intact.

### Spatial graph

Graph contains the same devices and cables as the rack. Drag a device header to move it, or focus its header and use the arrow keys; Shift increases the keyboard movement distance. Use the Zoom slider to inspect a larger arrangement and **Arrange** to lay devices out by signal flow. Positions are saved with the project.

Each connected CV input is shown separately. A selector exposes additional unconnected modulation inputs on the same node, so a cable drawn to cutoff is not silently represented as a cable to resonance or another control.

## Write notes and chords

The track selector contains **Global notes**, PULSE devices, local instruments and the available Windows VST instrument descriptions. A PULSE device owns its sixteen-step pattern and sends it through its violet note cables. A local instrument with a saved independent pattern can play a separate phrase when it has no incoming note cable; other unpatched local instruments use Global notes. External instruments do not inherit Global notes. They sequence from a connected PULSE device or an explicitly edited independent pattern; without either, they receive no sequenced notes. Choose the external instrument as the live keyboard target to play it directly. Removing its note cable exposes its independent pattern if one was saved, otherwise it stops sequenced events while retaining the device and audio routing.

In **Steps**, click a pad to turn a note on or off. Edit the MIDI number underneath to change its pitch. C4 is MIDI 60. A `+` beside the note name indicates a chord; use Piano roll to inspect or change its individual notes. The phrase is sixteen sixteenth-notes, one bar in 4/4, and repeats with the transport.

In **Piano roll**, click a cell to add or remove a pitch. Instrument and PULSE patterns accept up to eight notes per step. Each local instrument has a bounded sixteen-voice pool, including live notes and releases. Global notes remain monophonic for compatibility with the foundation format.

**Clear** clears the selected pattern. It does not remove the instrument, cables or effects. Undo restores the phrase. Piano-roll edits and step edits are alternate editors for exactly the same pattern.

## Draw automation

Choose **Automation**, select a device parameter and click **Add lane**. The sixteen vertical sliders set its value at each sequencer step. The labels use the parameter's actual units and range. Only one lane may target a particular device parameter at a time.

**Disable lane** retains its values while stopping its application. **Remove** deletes that lane. Automation and CV are different sources: automation changes the base parameter value over the phrase; CV applies modulation around that value. Worklet parameter changes are smoothed to reduce abrupt transitions, so a step value is not claimed to be an instantaneous discontinuity in every DSP coefficient.

Automation is indexed by the local audio sample clock on the AudioWorklet path. Its graphical display is a lower-rate observation of that transport. The optional Web Audio reference path uses main-thread lookahead and has different timing limits.

## Explore the devices

| Device | Implemented role | Useful starting point |
|---|---|---|
| **VOLT** | Polyphonic oscillator voice with sine, triangle, saw and pulse, attack/decay/release and detuned stereo components | Warm current or Soft triangle |
| **PHASE** | Two-operator FM voice with ratio, modulation index and decay | Glass bell; pair with HALL |
| **SPECTRA** | Resonant low-pass filter | Patch ORBIT into cutoff for moving timbre |
| **ECHO** | Stereo delay with bounded feedback and dry/wet control | Eighth note at the factory tempo; the time control is in seconds, not automatic tempo sync |
| **HALL** | Four-line diffuse stereo reverberation in the original worklet | Observatory for short space; Long hall for sustained tails |
| **TIDAL** | Modulated stereo delay / chorus | Slow tide on PHASE or a triangle voice |
| **EMBER** | Soft saturation with drive and wet mix | Warm tape after a resonant filter |
| **RELAY / FX05** | Browser port of the selected ESP32-S3 stereo delay, retaining PCM16 history, independent times, cross feedback and damping | Stereo echo, Slapback or Evolving cross echo; AudioWorklet at 48 kHz |
| **BUS** | Stereo summing, level and pan | Combine two instrument/effect chains |
| **ORBIT** | Bipolar LFO with rate and depth | Small depth into filter cutoff before stronger modulation |
| **PULSE** | Sixteen-step note/chord source, gate, velocity and transpose | Connect its violet notes output to an instrument |
| **OUTPUT** | Master level, finite-value containment and bounded local output | Keep conservative while establishing your external listening level |

The four included complete sessions provide contrasting examples:

- **Copper at midnight** combines a subtractive sequence, slow filter modulation, delay and a separate FM chord phrase.
- **Glass observatory** slows the phrase, broadens the FM harmony and adds chorus after a longer reverb.
- **Voltage garden** uses a tighter pulse voice, resonant filter, saturation and a programmed cutoff lane.
- **The relay room** combines the embedded delay algorithm with a changing subtractive phrase, FM chords and low/high percussive voices. It is entirely browser DSP and does not require a physical board.

The original browser devices and the explicitly attributed RELAY port share one graph. RELAY derives from the selected MIT-covered FX-05 DSP source; exact donor identity, native PCM comparisons and licence scope are documented in [the FX-05 qualification](hardware-fx05.md). Software execution of that algorithm does not establish physical firmware or USB transport qualification.

The explicit **Web Audio reference** engine uses browser-provided oscillators, filters and a convolver. Its sound is not asserted to be numerically identical to the AudioWorklet engine. HALL size and damping changes rebuild its reference impulse response on the control thread, coalescing rapid motion and crossfading responses. RELAY requires the AudioWorklet path: in reference mode its faceplate reports that requirement and its output stays silent, while unrelated branches keep playing. The current catalogue is a focused subset, without sample import or granular playback.

## Keep and record a session

Edits are recovered in browser local storage. The header indicates whether that save succeeded. Browser storage can be cleared or unavailable, so use **Save project** for a portable copy. The export includes the versioned graph, parameters, independent patterns, automation, positions and preserved external state. **Open** validates an imported JSON project before applying it; the file limit is 1 MB. Valid foundation v1 projects migrate to the current model.

Undo and Redo retain up to fifty edits in the current page session. They are not a persistent version-history service. Loading a factory session is undoable.

### Four-bar WAV

**Render WAV** renders four repetitions of the sixteen-step phrase using the original browser DSP and exports a 48 kHz stereo PCM WAV. Rendering occurs in a separate Worker so the UI and live playback can continue. The export contains saved notes, automation and browser effects. It excludes live keyboard improvisation and optional physical or emulated devices; those devices are not silently replaced with a software instrument.

### Live output recording

The red **Record** button records the browser's live output using MediaRecorder. It can capture improvisation and parameter changes that occur during playback. Click it again to save; recording also stops when you stop the audio engine, and has a two-minute bound. The browser selects a supported WebM/Opus or Ogg/Opus format. This capture is not a measurement of the physical sound leaving your audio interface or speakers.

## Try physical DSP

Open **Physical DSP** in the bottom bar. Its initial **Control simulator — no hardware** profile exercises discovery, state transfer, controls, telemetry and unplug recovery. A simulated manifest's audio port is descriptive; the simulator is not a physical DSP output.

Choose a profile that matches the firmware actually installed on your board. The inspected USBaudio effects profiles use WebHID control and ordinary USB Audio Class endpoints; optional synthesizer firmware uses standard MIDI. WiDAC's selected HID profile exposes read-only telemetry. The **WebRACK control v1** serial adapter is for custom firmware implementing that explicit protocol. It is not presented as the protocol already implemented by those donor images.

Hardware control and sound routing are separate steps. Select the appropriate operating-system audio input for capture, and choose the output where supported. Input monitoring begins at zero gain. Verify the endpoint and raise Monitor deliberately. Browser and OS mixing, device latency, clock drift and real duplex behavior still require physical testing.

No connection action automatically resets or flashes hardware. Connecting a specific existing device is different from selecting a firmware image to flash. Detailed donor identities, supported commands and owner test procedures are in the [hardware intake](hardware-intake.md), [protocol](hardware-protocol.md) and [physical qualification](hardware-qualification.md) documents.

## Try the legacy-plugin lab

Open **Plugin lab** in the bottom bar. The instrument bay loads an optional Windows instrument into the same rack, with normal faceplate controls, violet note cables and audio cables. The qualified execution path is specifically **32-bit Windows VST2/VST3 fixtures inside Wine/Boxedwine in the browser**. It does not establish modern 64-bit VST3 coverage or arbitrary commercial-plugin compatibility.

Run **`research/binary/000INSTALL-VST-RUNTIME.bat`** once to download the pinned, hash-checked upstream runtime, then reopen the instrument bay. The ordinary workstation works without this download. Choose PoCSynth VST3, PoCSynth VST2 or Dexed VST2, select render-ahead and click **Start Windows instrument**. Cold startup takes time; the bay remains **INITIALIZING** while the guest boots, the graph prepares and saved controls are restored. An **ACTIVE** device is connected to the current rack. Failed and stopped devices keep their saved identity and cables with explicit labels.

Starting the instrument adds a note cable from the first PULSE sequencer and an audio cable to the mixer. Edit these cables in Patchbay or Graph. To play it live, choose its track and use the keyboard. An external instrument without a note cable receives no implicit Global notes; its own explicitly edited pattern can still sequence it. The generated parameter controls are also available in the bay; parameter changes update the saved project and the running guest. **Capture plugin state** saves the processor's opaque state alongside those parameter values. Save project to export the result. Importing or recovering that file retains the device, mute state and routing, and requires an explicit Start before guest execution resumes.

**Stop Windows instrument** releases the guest and its connection while preserving its rack description. The main **Stop** button also shuts down running audio and the guest. The bay exposes observed underrun and dropped-event counters. Its **Open independent binary experiment** link opens the separate lab, which also supports the effect fixture. See [binary-research.md](binary-research.md) for exact identities, state behavior and retained measurements.

Cold startup is substantial and render-ahead adds latency. The declared graph compensation includes render-ahead and a 20 ms control allowance; it is not measured speaker latency. The retained campaign includes underruns as well as successful offline rendering, and an offline throughput result is not a low-latency guarantee. No proprietary plugin binaries are included, and the evaluator does not execute an arbitrary uploaded DLL.

## Evaluate on Windows

Use the actual machine and listening setup you intend to make music with. A useful first evaluation is:

1. Extract the package, run `000PLAY.bat`, and note the browser version in Diagnostics. Start with the native factory rack and no optional runtime or USB device.
2. Play Copper at midnight for a few minutes. Listen for sustained crackling, repeated gaps, stuck notes and sudden discontinuities. Change VOLT's wave, SPECTRA's cutoff and ECHO's feedback. Confirm each has an audible effect.
3. Pause the sequence and play the on-screen/computer keyboard. Check repeated notes, chords, release, octave changes and Panic. Re-enable the sequence and play over it.
4. In Patchbay, add a direct VOLT → OUTPUT route at low master level, then select and remove it. The saved graph and sound should change together. Try an incompatible CV-to-audio connection; it should be rejected without damaging the project.
5. In Graph, move nodes and reroute a cable. Return to Rack and verify that the same project is still present. Edit a PHASE chord in Piano roll and add a SPECTRA cutoff automation lane.
6. Export a project, load another factory session, then import your saved file. Confirm notes, controls, automation, positions and routing return. Render WAV and check that it contains the expected four-bar phrase.
7. Make a short live recording while playing notes. Stop and reopen it in an ordinary audio player. Stop WebRACK audio, then restart it several times.
8. Test the optional plugin and physical panels separately, recording their exact device/runtime identities. For real hardware, use the dedicated physical test procedure and record audible behavior, loopback latency, controls during streaming and unplug recovery.

Save the project that reproduced a failure and include the Diagnostics values, browser/version, audio device, reproduction steps and whether the failure occurred in the original AudioWorklet, reference engine, binary lab or hardware path. A project plus a precise sequence of actions is more useful than a generic claim that playback was slow.

## Troubleshooting and limits

| Symptom | What to check |
|---|---|
| No sound after Play | AudioContext state, OS output selection and volume, master gain, device power, note pattern and a complete audio route to OUTPUT |
| Sound stops when an effect is muted | Power mutes the effect output; bypass routing is a separate patch |
| A local instrument still sequences after removing its note cable | It has returned to its own pattern or Global notes; clear that pattern or pause transport for live-only playing. External instruments have no global-note fallback. |
| A device was added but is silent | New devices are unpatched; connect their audio output, and check their note source |
| A patch is rejected | Inspect signal type, direction, input connection limit and cycles; the previous project remains selected |
| A control returns to its previous value while a rack change is preparing | The edit was rejected while routing changed. Retry after the change finishes; the live keyboard, Panic and Stop remain available. |
| Imported external device is silent | Its state is retained, but its backend is unavailable or inactive; no implicit software fallback is claimed |
| Native rack works but plugin lab does not | The optional runtime, cross-origin isolation and its own startup requirements are separate |
| USB device controls work but no audio arrives | Control transport is not the audio transport; choose and verify the USB audio endpoint |
| Exported WAV omits live playing or an external plugin | Offline rendering covers the saved local browser graph; use live recording for the current output |
| Browser storage is unavailable | Export the project to keep changes; the header reports local-save failure |

Chrome 159 on the cloud Linux executor passed the full musical UI campaign, including actual live AudioWorklet frames, patching during playback, WAV export and live recording. Firefox 153 passed the same project-editing functions and actual **OfflineAudioContext + AudioWorklet** rendering, with exact agreement against the scalar browser DSP for the retained one-second factory fixture. These are software execution results, not physical listening tests. The fresh cumulative replay passed 27 Chromium cases and 22 Firefox offline/UI cases; see [Chromium evidence](../evidence/rack/chromium-recovered.json) and [Firefox offline evidence](../evidence/rack/firefox-recovered.json).

The initial live Firefox attempt could not resume its AudioContext because this executor has no physical audio device, and its policy blocks the private UNIX socket used by a normal PulseAudio session. That [initial failure](../evidence/rack/firefox-live-startup-blocked.json) is retained. A later private PulseAudio **TCP loopback null sink** supplied an actual software audio backend: Firefox 153 then passed all 27 live musical UI cases, including AudioWorklet rendering, reference playback, recording and Stop/restart. See the [live Firefox receipt](../evidence/rack/firefox-live-virtual.json) and [software sink receipt](../evidence/rack/firefox-null-sink.json). This is live browser software qualification with a virtual output, not physical listening or a hardware latency measurement. Repeat listening and device tests on the owner's Windows audio setup.

For a reproducible Linux software-only run, install the optional test dependencies (Python Playwright, Firefox and PulseAudio), then run:

```sh
python tools/with-null-audio.py --report evidence/rack/null-audio.json -- python tools/qualify-musical-ui.py --browser firefox --executable /path/to/firefox --output evidence/rack/firefox-live.json
```

The helper creates a private 48 kHz null sink, selects it only for the child evaluator and terminates it after the test. It does not change the system audio configuration.

The normal render callback length must not be confused with total latency. A 128-frame quantum at 48 kHz spans about 2.67 ms, while browser buffering, device buffers, optional render-ahead, operating-system routing and physical conversion add other delays. The displayed base/output latency values are browser reports; a real loopback test is needed for end-to-end latency. No software gain or limiter can guarantee the listening level of an external amplifier.

The default core does not require SharedArrayBuffer or cross-origin isolation. The provided local servers enable isolation for optional experiments; `--plain` on the Python or Node server can qualify the non-isolated native path explicitly. The architecture, known backend limits and cumulative admission status are maintained in [architecture.md](architecture.md) and [qualification.md](qualification.md).
