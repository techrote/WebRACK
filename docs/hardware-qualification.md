# Hardware qualification and owner procedure

**Experimental / Draft / HOLD.** Physical Serial, HID, MIDI, USB audio, wireless audio, loopback latency and audible listening remain NOT-RUN. These checks execute the actual browser adapter modules against fixtures and actual browser DOMs.

## Reproduce

```sh
node --test test/hardware.test.js
node --test test/hardware-midi.test.js
node research/hardware/qualify.mjs
WR_BROWSER_BINARY=/path/to/chromium python test/hardware-browser.py
WR_BROWSER=firefox WR_BROWSER_BINARY=/path/to/firefox python test/hardware-browser.py
WR_BROWSER_BINARY=/path/to/chromium python test/hardware-rack-browser.py
WR_BROWSER_BINARY=/path/to/chromium python test/hardware-workstation-browser.py
WR_BROWSER_BINARY=/path/to/chromium python test/hardware-audio-ui-browser.py
WR_BROWSER_BINARY=/path/to/chromium python test/hardware-midi-browser.py
```

The browser check requires Playwright Python and an installed browser. It starts its own server and never opens a physical chooser. The ordinary evaluator does not require this test environment. A partial browser result exits 2, preserving its failed/blocked audio observation.

| Evidence | Result |
|---|---|
| [Unit/fault TAP](../evidence/hardware/unit-test.tap) | 45/45 pass: protocol, state, reordered acknowledgements, bounds, stalled I/O, cancellation, HID payloads, capture/send teardown and MIDI ownership |
| [Chromium 159 result](../evidence/hardware/browser-chromium-result.json) | Seven actual DOM/runtime scenarios pass, no page errors |
| [Firefox 153 result](../evidence/hardware/browser-firefox-result.json) | Six DOM scenarios pass; AudioContext resume remains suspended in this headless host, so overall PARTIAL |
| [Chromium desktop](../evidence/hardware/hardware-evaluator-chromium.png) / [640 px](../evidence/hardware/hardware-evaluator-chromium-mobile.png) | Actual screenshots, no horizontal page overflow |
| [Firefox desktop](../evidence/hardware/hardware-evaluator-firefox.png) / [640 px](../evidence/hardware/hardware-evaluator-firefox-mobile.png) | Actual screenshots including the explicit audio-start limitation |
| [Numerical receipt](../evidence/hardware/numerical-result.json) | Bounded PCM, clock observation and 3,000 in-process parameter round trips |
| [Raw timing](../evidence/hardware/timing-raw.csv) | All 30,000 post-warmup ring push/pull observations |
| [Donor intake](../evidence/hardware/donor-intake.json) | Exact source and file hashes |
| [Rack capture boundary](../evidence/hardware/rack-audio-browser-result.json) | Seven fresh actual Chromium adapter/AudioWorklet routing and shutdown checks pass |
| [Common hardware control UI](../evidence/hardware/workstation-browser-result.json) | Nine fresh simulator/front-control/persistence scenarios pass; no physical permissions |
| [Common capture/send UI](../evidence/hardware/audio-ui-browser-result.json) | Ten fresh generated-input and native-send routing scenarios pass; no OS endpoints |
| [MIDI clock/ownership units](../evidence/hardware/midi-unit-test.tap) | 21/21 pass: bounded timestamp mapping, same-port open/close ownership, cancellation, note ownership, event-only integration and passive persistence |
| [Common MIDI UI](../evidence/hardware/midi-browser-result.json) | Ten actual Chromium sequencer/live-key/Panic/reconnect/persistence scenarios pass against an explicitly injected MIDI output; no physical transmission |

Firefox's initial standalone capability report showed Serial present, HID absent, MIDI/capture present and AudioContext sink selection absent. Its control simulator, manifest controls, state download/import, unplug/reconnect and responsive layout all executed. AudioContext construction succeeded at 48 kHz but resume stayed pending even with an active silent source and explicit autoplay test preferences. That standalone receipt remains PARTIAL, and its evaluator times out clearly instead of leaving Start indefinitely pending. A later [common-rack Firefox run](../evidence/rack/firefox-live-virtual.json) passed live AudioWorklet/UI checks using a [private PulseAudio TCP loopback null sink](../evidence/rack/firefox-null-sink.json). That supplies real browser audio execution through a software endpoint, without changing the earlier standalone observation or establishing physical hardware/listening qualification.

The Chromium run exposed an imported-state display bug: a focused slider could retain an old value after the device acknowledged imported state. The corrected panel forces an authoritative refresh on import and refreshes on blur; the same round-trip test then passed. Parent review identified stale HID chooser/open activation and capture surviving rack shutdown. Targeted tests now prove late selection cannot open a cancelled connection, late open is closed, stopped contexts release capture, and removing a send disconnects only its owned branch.

Additional lifecycle checks close a cancelled native Serial open before stream locks are acquired, close a cancelled MIDI output open, preserve HID devices already owned by another connection and refuse controls after compatible status becomes stale. The numerical receipt retains the exact source hashes of the preceding `ae3dac5` checkpoint; these later lifecycle changes are covered by the updated unit/fault receipt.

Five focused asynchronous-routing scenarios verify that graph acceptance is awaited, a rejected route never opens the standalone path, explicit refusal creates only a muted fallback, late acceptance cannot release a newer capture, and context shutdown releases tracks while graph cleanup is still pending.

An adversarial control fixture delayed an older JSON acknowledgement while a newer write completed. The original client then displayed 2000 Hz although the simulator held the newer 3000 Hz value. Per-parameter mutation revisions now prevent that stale acknowledgement from rolling back local readback. Two regression checks cover parameter writes and overlapping whole-state writes in both orders; they use the actual control client and deterministic transport. This correction does not change the donor HID protocol or imply physical serial qualification.

### Cumulative rack boundary evaluators

The three additional browser scripts require the cumulative application. Set `WR_RACK_ROOT=/path/to/cumulative/WebRACK` when running them from a specialist worktree. Each starts a local server, records the exact application commit and relevant file hashes, and fails if those source files change during its run. Receipts are written beside the specialist evidence. A receipt with a failed or incomplete status is not a qualification pass.

`hardware-rack-browser.py` generates a 440 Hz browser stream and substitutes only the capture source. It exercises the actual `BrowserAudioDevices` adapter, awaited `RackAudio.attachExternal`, native filter, AudioWorklet and master at 48 kHz. It checks muted start, nonzero connected PCM, silence after cable removal, restored PCM after repatching, and complete owned-track/context cleanup on Stop. This proves a software routing boundary. It neither measures physical latency nor claims audible listening. Its receipt is `evidence/hardware/rack-audio-browser-result.json`.

`hardware-workstation-browser.py` uses the explicit control simulator in the common rack. Nine scenarios cover manifest-driven node creation, drawer/front-control acknowledgement, keyboard and pointer editing, telemetry readback during an active drag, project export/import, simulated unplug and recovery after reload. Physical permission calls are intercepted and forbidden; audio is never started. Its receipt is `evidence/hardware/workstation-browser-result.json`.

`hardware-audio-ui-browser.py` opens a generated capture fixture through the actual hardware drawer in a master-only project. It checks the labelled, muted return node and cable; front-rack gain acknowledgement; generated PCM reaching the master; cable removal causing silence; and Stop releasing tracks. A factory rack then supplies the actual native send tap. An added zero-gain observation branch checks that the tap follows visible cable rewiring, becomes silent after cable deletion, and refuses a physical return-to-send loop. No OS playback endpoint is opened. These ten scenarios qualify UI-to-engine ownership and routing, not a physical effect insert. Its receipt is `evidence/hardware/audio-ui-browser-result.json`.

All three cumulative scripts were rerun after recovery and passed against source whose hashes remained unchanged throughout each execution. The earlier capture-boundary and control-UI receipts identify the integration commit and its then-uncommitted implementation changes by exact file SHA-256, rather than attributing those edits to the earlier commit. The capture/send UI was then rerun on clean integration commit `c3d96f0a5c9284309d17ec8db35d2e99bd3fa5cd`, including the owner-facing actual-settings diagnostic and its cleared state after Stop. Its generated stream reported stereo 48 kHz; absent speech-processing flags were correctly displayed as **not reported**. The capture/send UI harness initially asserted cable visibility before the asynchronous SVG draw; awaiting the actual cable element fixed that harness race without weakening its routing assertion. The FX-05 native and direct Chromium AudioWorklet comparison have separate fresh receipts and documented scope in [hardware-fx05.md](hardware-fx05.md).

## Measurement scope

48 kHz stereo PCM16 carries 192,000 payload bytes/second one way or 384,000 duplex, before framing/bus overhead. These are calculations, not native CDC throughput. UART baud settings do not establish native USB CDC bandwidth.

The Node host benchmark measures 10,000 ring push/pull pairs after 500 warmups at each of 128, 256 and 512 stereo frames. Output is exactly the fixture input. It records p50/p95/p99/max, machine identity, source SHA-256 values and the nominal block budget; no observed pair exceeded that budget. This is host JavaScript microbenchmark evidence, not an AudioWorklet deadline or physical USB observation.

Six ten-minute clock fixtures combine −200/0/+200 ppm with exact timestamps or deterministic ±2 ms timestamp jitter. Final estimation error stays below 0.152 ppm. Counter wrap is handled; counter reset needs an explicit new epoch. Residual jitter is recorded. This is an observer fixture, not active resampling or physical clock qualification.

The deterministic transport completes 1,000 acknowledged parameter writes at each of 1-, 17- and 4096-byte chunks. The timings qualify in-process ownership/framing only; they are not serial bandwidth or embedded response latency.

## Owner sequence

1. Launch WebRACK and verify the native factory rack first. Run simulator state save/load and unplug/reconnect without any physical device.
2. Record board model/label, installed image commit and application SHA-256 from its existing receipt, browser/OS versions, endpoint names and audio formats. WebRACK does not flash or back up images.
3. With an identified existing FX-05 image, choose the exact profile and USB device. Controls must wait for a valid live status frame. Change preset/bypass and confirm subsequent reported state. Retain counters and any timeout/mismatch.
4. Separately test an installed Copperline MIDI profile. Open the included [capture-only owner project](../examples/hardware-owner-capture.webrack.json), start the engine and select its UAC capture endpoint. Monitor begins at zero. Read **Actual input settings**; retain sample rate/channels and speech-processing flags, treating absent fields as unreported. Raise the monitor deliberately, then select its MIDI output and send C3 while capture is already active. A UAC-only image has a demo but no MIDI destination; Copperline's selected MIDI profile uses PID `80B1`, whereas UAC-only uses `80A1`.
5. For an effect insert, use the [isolated-send owner project](../examples/hardware-owner-insert.webrack.json) and the exact [FX-05 walkthrough](hardware.md#evaluate-one-fx-05-insert). Choose `s1` as the tap, select the effect playback endpoint for **Connect selected send tap**, and keep the whole-rack output on the ordinary listening endpoint. Open the effect capture separately. Start gains at zero and test bypass first. Retain impulse, mono and stereo references. Measure p50/p99 round-trip latency from actual loopback; record resampling/OS-route settings and justified comparison tolerances.
6. For WiDAC, use existing authorised images/endpoints. Observe HID counters without changing radio settings. Keep the donor's startup/lifecycle gates unchanged and compare with its existing evaluator.
7. Run the useful finalist for 30 minutes with moderate control activity. Retain raw audio where practical, counters, browser errors, settings and a listening timeline. Exercise Stop, context suspension, USB unplug, reconnect and chooser cancellation. The native rack must survive optional-device failure.
8. Release inputs, sends, MIDI and controls. Confirm browser permission indicators and owned tracks end. Preserve the exact WebRACK source/package identity with all evidence.

The first physical pass should qualify one useful effect and one synth. Multi-device clock reconciliation, CDC PCM, vendor bulk, full-duplex WiDAC and timestamped hardware automation require separate experiments. A successful control session cannot establish them.

For the common MIDI performance path, use [hardware-owner-midi.webrack.json](../examples/hardware-owner-midi.webrack.json) after the short capture-only check. It contains PULSE plus master and cannot produce native synth audio. Select the identified MIDI output explicitly, verify the new note cable, then record PULSE playback, live keys, Panic, mute, note-cable removal, Stop, unplug and explicit reopen. Save the timing diagnostic before and after a sustained pass. A zero late-event counter describes host clock mapping only; measure physical response and separately captured audio with loopback. Verify that loading the saved project leaves the port disconnected until selected again.

## Continuation assessment

The actual HID and MIDI/UAC adapters are ready for a small physical experiment on identified images. A new serial firmware contract is optional and should not block it. The cumulative graph can preserve physical return/send and manifest-driven control nodes; the browser evaluators above check those software boundaries. The next useful experiment is one FX-05 effect insert and one Copperline MIDI/UAC synth on known images, with real loopback latency, disconnect behavior and listening observations. The [FX-05 native-conformant browser reference](hardware-fx05.md) supplies a concrete numerical comparison target. Multi-device drift correction and a distributed-DSP mission are premature until a useful single-device route is demonstrated physically.
