# Physical DSP fabric — working evaluator 001

**Experimental / Draft / HOLD.** WebRACK now has working browser adapters, a deterministic control simulator and an audio-routing evaluator. No board was opened, flashed, reset or physically qualified during this mission.

## Available paths

| Path | Implemented behaviour | Evidence boundary |
|---|---|---|
| Control simulator | Version negotiation, manifest controls, parameter acknowledgement, state download/import, telemetry and unplug/reconnect | In-process simulation; produces no PCM |
| USBaudio FX-05…FX-10 | WebHID selection; product/descriptor/live-report checks; actual preset/bypass feature reports; live counters | Protocol fixtures pass; physical board unqualified |
| WiDAC Source / Sink | WebHID selection and actual version-2 status decoding | Read-only telemetry; inspected firmware ignores control writes |
| USBaudio synth MIDI profiles | Explicitly selected channel-1 output; common-rack PULSE, live keys, note cables, Panic and persistence | Actual browser integration uses a labelled fixture; physical transmission and sound untested |
| USB Audio input | OS/browser capture; requested stereo 48 kHz with speech processing disabled; actual settings; muted initial monitor | Physical format, sound and latency remain owner checks |
| Separate effect send | Rack tap → muted gain → MediaStreamDestination → selected audio sink; separate return into rack | Requires a workstation-provided tap and browser sink support; physical latency unmeasured |
| Whole-rack output | Authorised AudioContext sink selection when supported | Suitable for WiDAC/output endpoints; not an isolated effect insert |
| New serial protocol | Explicit selection and version negotiation for WebRACK control v1 firmware | No inspected donor implements this new protocol |

The [standalone evaluator](../examples/hardware-evaluator.html) uses the same modules as the workstation. Launch the local server, then open that path through localhost; `file:` does not establish the required browser environment.

## Launch on Windows and choose a browser

Extract the complete evaluator, double-click **000PLAY.bat**, and leave its server window open. Open the loopback URL printed there in Chromium for the first physical-control pass. It normally uses `http://127.0.0.1:8086/`; the Windows launcher selects a later free port if necessary. Copy that same printed URL into Firefox for a separate browser check. Browser permission grants are independent between browsers.

The main workstation's **Physical DSP** button opens the integrated panel. For a separate control/capture check, append `examples/hardware-evaluator.html` to the printed base URL. The standalone page offers **Start silent audio context** and a direct, initially muted monitor; it has no rack send tap. Use the main workstation for an effect insert.

The launcher enables cross-origin isolation for optional experiments. Core audio and the hardware adapters do not need shared memory. To check the non-isolated path, close the first server, open a terminal in the extracted folder, and run:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File .\tools\serve.ps1 -Plain -OpenBrowser
```

A missing optional API is shown as unavailable. Do not infer support from the browser name alone. In this mission's Linux executor, Chromium completed the generated-audio routing tests. The initial standalone Firefox run completed control and DOM tests while its live context remained suspended; a later common-rack Firefox run completed live audio/UI checks through a private software null sink. Both observations and their scope are retained in the [qualification record](hardware-qualification.md). Actual Windows playback and hardware admission remain owner tests.

## Try the simulator

Choose **Control simulator**, then **Connect simulator**. Change Tone and Level, read telemetry, save device state, change a value and reload that state. **Simulate unplug** disables device controls while the native workstation remains usable. Disconnect and reconnect explicitly. The amber **SIMULATED** badge is persistent.

The simulated audio port is a capability description for persistence and graph development. The fixture does not impersonate the embedded DSP or create a live audio stream. Native rack instruments are independently playable.

## First physical targets

Use **FX-05 Stereo Feedback Delay** for effect control and **SYN-01A Copperline** with the optional standard-MIDI profile for note control plus UAC capture. All six effects implement the same small preset/bypass/status interface. Fine C DSP parameter APIs do not imply corresponding USB knobs. Exact sources and licensing are in [hardware-intake.md](hardware-intake.md).

Select a board with an already identified and authorised image. WebRACK does not install firmware. Choose its matching profile before opening the device chooser. The HID adapter checks VID/PID, product name, vendor collection, report lengths and a live status frame before controls become active. These establish protocol compatibility, not cryptographic firmware identity. WebHID does not expose the donor's USB serial descriptor to this adapter; record the board's physical identity separately.

For a synth, open and verify its UAC recording stream before sending a short MIDI note. Capture starts muted; the detailed sequence below separates endpoint selection, actual settings, monitor gain and live note input. Selecting MIDI does not select the audio endpoint automatically.

| First target | Expected USB identity at the selected donor | Control and audio distinction |
|---|---|---|
| FX-05 Stereo Feedback Delay | VID/PID `303A:80F5`; product `FX-05 Stereo Feedback Delay` | HID presets/bypass and separate UAC playback/capture |
| SYN-01A Copperline, UAC-only image | VID/PID `303A:80A1`; product `SYN-01A Copperline` | Capture-only UAC; opening capture starts its own demo, with no MIDI control interface |
| SYN-01A Copperline, optional MIDI image | VID/PID `303A:80B1`; same product | Capture-only UAC plus standard MIDI output destination on the host; MIDI channel 1 |
| WiDAC Source / Sink | VID/PID `303A:82D0`; product `WiDAC UDP Source` or `WiDAC UDP Sink` | HID status only; use the OS audio endpoints of the identified role |

The Copperline identities follow its [pinned specimen configuration](https://github.com/techrote/USBaudio-ESP32S3/blob/3f659e7c30aada1b6a6c9ab0991878cbc7248a7d/specimens/synth/SYN-01A-subtractive/firmware/main/CMakeLists.txt) and [shared descriptor](https://github.com/techrote/USBaudio-ESP32S3/blob/3f659e7c30aada1b6a6c9ab0991878cbc7248a7d/support/synth-uac2/usb_descriptors.c): the independently compiled MIDI profile adds `0x10` to the product ID. Browser MIDI and audio labels do not prove those IDs or the installed image hash. Record the actual board and firmware receipt separately.

### Capture a physical synth

1. In the main workstation, **Open** the included [hardware-owner-capture.webrack.json](../examples/hardware-owner-capture.webrack.json). It contains only a master output, so no native instrument can be mistaken for the physical synth. Press **Play** to start the otherwise silent engine.
2. Open **Physical DSP**, click **List authorised audio**, and choose the identified synth under **Input endpoint**. If browser permission hides its label, keep monitoring at zero, grant capture explicitly, release that input, refresh the list and select the intended endpoint before reopening it. A browser-selected/default input can otherwise be the computer's microphone.
3. Click **Open input**. In the main rack this creates an `audio_return` node and a cable to the master. Expand **Actual input settings** and click **Read input settings**. Retain the label, reported sample rate and channel count, and whether echo cancellation, noise suppression and automatic gain control are false. An absent field is **not reported**, not evidence that processing is off.
4. Keep the listening output on the intended speakers/interface. Raise **Input monitor gain** or the return node's **Input level** deliberately from zero. The existing synth firmware starts a deterministic demo when its capture stream opens. Closing/reopening capture can restart that demo and its preset cycling; this is donor behavior, not a WebRACK sequencer command.
5. For the separately compiled MIDI profile, expand **USBaudio synthesizer / standard MIDI**, click **Allow MIDI outputs**, select the identified destination, click **Use MIDI output**, and only then press **Play test C3**. The stream must already be open to hear this 250 ms note. The first live Note On switches the donor from its demo to live playing. A UAC-only image will have no corresponding MIDI destination.
6. Remove and restore the visible return cable, then **Release input** or press the workstation's **Stop**. Sound must follow the route and owned capture tracks must end. Use **Release MIDI** when finished. These are observations to record on the owner's actual system, not physical results already obtained here.

**Use MIDI output** now also creates or reconnects a notes-only rack device. Select that device in the track chooser to play the on-screen or computer keyboard. If the project contains a PULSE sequencer, the integration adds its note cable when needed; edit that PULSE track to change the phrase. A saved MIDI device's own pattern can play when it has no incoming note cable. No audio port is fabricated: the separate `audio_return` and its visible cable still determine what reaches the speakers.

For a small sequenced owner test, open [hardware-owner-midi.webrack.json](../examples/hardware-owner-midi.webrack.json). It contains PULSE and master only, with no browser instrument, captured input or selected MIDI identity. Start the engine with **Play**, then press it again to pause the sequence while leaving the audio clock running. Follow the capture and MIDI selection steps above. Verify the short test note and live keys, then press **Play** to run the included phrase. Remove the PULSE note cable to stop subsequent sequencer notes; use **Panic** to clear already scheduled releases and owned held notes. Keep the UAC return cable connected for the audio test.

**Stop** closes the selected MIDI output and owned capture; **Release MIDI** releases only MIDI. Physical unplug removes the live MIDI binding, while replug, saved-project loading and page reload do not reopen it. Choose **Use MIDI output** again to reconnect explicitly. The retained name/port ID is advisory metadata, not firmware authentication. **MIDI timing & ownership → Read MIDI timing** reports the clock mapping mode, late events, pending queue and driver failures. Physical response latency remains unknown. See [the scheduling contract and actual-browser evidence](hardware-midi.md). Program changes are available in the adapter API; arbitrary synth CC controls are not implemented in the rack.

For WiDAC, select **WiDAC Source / Sink** to observe packet, underflow, ring and correction counters. Sound uses its existing OS UAC endpoints. The browser does not open raw UDP sockets, change Wi-Fi or claim physical wireless continuity.

## Send and return routing

An effect insert needs a send and a separate return. Routing the entire rack output to an effect and returning that capture into the same output can create feedback. Use a dedicated send tap that excludes the return. Both gains start at zero. The main rack retains the selected tap as a `hardware_send` node and visible audio cable. Rerouting that cable changes the tap; removing it mutes the send. A physical return or a path receiving that return is rejected as a send source.

### Evaluate one FX-05 insert

1. **Open** [hardware-owner-insert.webrack.json](../examples/hardware-owner-insert.webrack.json) and press **Play**. It has a quiet, pulsed sine instrument `s1`, a PULSE sequencer and a master, with no dry audio cable to the master. The initial listening output is silent. This fixture establishes a clear send/return path; it does not connect a device automatically.
2. Choose **FX-05 Stereo Feedback Delay**, click **Choose USB device**, and select the identified board. Wait for the compatible live status frame. Record preset, bypass, duplex-ready flags and counters. Choose bypass for the initial transport check; its control write is confirmed only when a subsequent report shows the new state.
3. Under **Rack send source**, choose `s1` and click **Set send source**. The visible `s1 → hardware_send` cable is the dedicated send. Under **Rack output endpoint**, select the identified FX-05 playback endpoint **without clicking Use listed output**. That button would move the entire rack output. Instead expand **Separate effect send / return** and click **Connect selected send tap**. The send begins at zero gain.
4. Select the FX-05 capture endpoint under **Input endpoint** and click **Open input**. Read its actual settings. The return begins at zero and routes to the master; the master remains on the ordinary listening output.
5. Raise the send and return gains slowly, confirm bypass continuity, then compare the three implemented effect presets. UI labels **Preset 1–3** correspond to donor preset indices **0–2**. No fine DSP parameter, reset, flashing or unsupported command is sent by the HID panel.
6. Remove the send cable while keeping the return active: after the device's finite effect tail, its driven signal should disappear. Repatch and confirm recovery. Test **Release hardware send**, **Release input**, **Stop**, physical USB unplug and explicit reconnect. Stop releases owned audio and MIDI; control disconnection is a separate **Disconnect** action. Reopening capture/send starts their gains at zero.

The selected donor is commit `3f659e7c30aada1b6a6c9ab0991878cbc7248a7d`, tree `8a36906a093a805bfc54a9d01f593761b8ef9fa4`. Use the exact installed-image receipt as well: matching USB descriptors do not authenticate firmware bytes. The browser [RELAY / FX-05 reference](hardware-fx05.md) can supply numerical test input/output comparisons, but OS gain, resampling and transport clocks must be measured before expecting physical captures to match its native PCM hashes.

The browser/OS owns UAC buffering and resampling. WebRACK's tested PCM ring and clock observer are standalone foundations, not an active replacement for OS clock management. Automatic multi-device synchronisation, measured round-trip latency and sample-accurate hardware automation remain unqualified.

## Browser behaviour and recovery

Feature detection controls optional APIs. The native rack remains usable when Serial, HID, MIDI or output routing is absent. The owner's Firefox setup can use the core workstation and whichever audio/MIDI functions its live capability report exposes; Chromium is the first physical-control evaluation target. Localhost supplies the secure context for the local evaluator.

Capture, MIDI, HID and Serial permissions are separate. Saved projects do not reopen ports or replay hardware commands. Cancelled HID selection/open is generation-fenced, so a late chooser result cannot activate a stale connection. Closing or suspending the rack AudioContext releases capture tracks and separate sends. No optional device can make the AudioWorklet wait for I/O.

**Disconnect** in the control column closes only that HID/Serial/control session. **Release input**, **Release hardware send** and **Release MIDI** release their respective resources. The main **Stop** closes audio and releases capture/send/MIDI, while leaving an independently connected control panel available. Reconnect explicitly after unplug; retained project nodes are descriptions until a new live binding is accepted.

If the HID profile reports **No compatible status report**, leave its controls disabled and check the exact installed image, product and selected profile. **No recent compatible device status** means that live status has become stale; record the telemetry age and reconnect rather than retrying arbitrary commands. For capture problems, retain **Actual input settings**, the main **Diagnostics** values, the project JSON, exact actions and any console error. A nonzero oscilloscope alone does not establish that the chosen physical device produced the sound.

The Serial profile is only for firmware explicitly implementing `webrack-control` v1. Selecting it is not enough: the **My selected firmware implements WebRACK control v1** checkbox must be checked before the chooser is invoked. An incompatible hello or a two-second request timeout closes the session. The adapter uses bounded 16 KiB frames and at most sixteen pending requests, never probes already-authorised ports, never toggles reset/boot signals and never uploads firmware. No inspected USBaudio, WiDAC or SDR image implements that JSON contract.

## Panel integration

```js
import {mountHardwarePanel} from "./hardware/index.js";
const panel = mountHardwarePanel(container, {
  getAudioContext: () => engine?.ctx,
  onDeviceChange: snapshot => retainExternalDescription(snapshot),
  onAudioSource: async ({source, context, settings, label, captureId}) => {
    if (source === null) { await releaseRackReturn(captureId); return true; }
    await attachRackReturn(source, {context, settings, label, captureId});
    return true; // only after successful routing
  },
  getAudioSend: () => selectedSendTap
});
```

`source` is the zero-start monitor GainNode. The hook may return `true` or `Promise<true>` after successful routing; capture awaits it before exposing the monitor and suppresses the standalone destination connection. An explicit false result permits a muted standalone fallback. A thrown/rejected error releases capture without connecting that fallback. Capture generation, context identity and running state are rechecked after asynchronous graph preparation.

A null source signals teardown with the same `captureId`. Cleanup is idempotent and must remove only that capture's route. A cancelled connection that later reports successful routing receives another teardown notification; ignore a stale ID when a newer capture owns the current route. Teardown return values are ignored and promise rejections caught, so engine shutdown cannot await its own graph disposer. Physical track/source release happens immediately even if graph cleanup remains asynchronous.

`panel.audio.attachSend(node,{deviceId})` requires an authorised explicit playback endpoint and a node in the current context. `sendLevel()`/`monitorLevel()` accept 0–0.5; `latencyFrames` remains null until measured. `panel.destroy()` releases owned control, capture, send and MIDI resources.

See [protocol contracts](hardware-protocol.md) and [qualification/owner procedure](hardware-qualification.md).
