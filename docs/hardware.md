# Physical DSP fabric — working evaluator 001

**Experimental / Draft / HOLD.** WebRACK now has working browser adapters, a deterministic control simulator and an audio-routing evaluator. No board was opened, flashed, reset or physically qualified during this mission.

## Available paths

| Path | Implemented behaviour | Evidence boundary |
|---|---|---|
| Control simulator | Version negotiation, manifest controls, parameter acknowledgement, state download/import, telemetry and unplug/reconnect | In-process simulation; produces no PCM |
| USBaudio FX-05…FX-10 | WebHID selection; product/descriptor/live-report checks; actual preset/bypass feature reports; live counters | Protocol fixtures pass; physical board unqualified |
| WiDAC Source / Sink | WebHID selection and actual version-2 status decoding | Read-only telemetry; inspected firmware ignores control writes |
| USBaudio synth MIDI profiles | Selected MIDI output, channel-1 notes and preset messages | MIDI labels cannot authenticate firmware; physical notes untested |
| USB Audio input | OS/browser capture; requested stereo 48 kHz with speech processing disabled; actual settings; muted initial monitor | Physical format, sound and latency remain owner checks |
| Separate effect send | Rack tap → muted gain → MediaStreamDestination → selected audio sink; separate return into rack | Requires a workstation-provided tap and browser sink support; physical latency unmeasured |
| Whole-rack output | Authorised AudioContext sink selection when supported | Suitable for WiDAC/output endpoints; not an isolated effect insert |
| New serial protocol | Explicit selection and version negotiation for WebRACK control v1 firmware | No inspected donor implements this new protocol |

The [standalone evaluator](../examples/hardware-evaluator.html) uses the same modules as the workstation. Launch the local server, then open that path through localhost; `file:` does not establish the required browser environment.

## Try the simulator

Choose **Control simulator**, then **Connect simulator**. Change Tone and Level, read telemetry, save device state, change a value and reload that state. **Simulate unplug** disables device controls while the native workstation remains usable. Disconnect and reconnect explicitly. The amber **SIMULATED** badge is persistent.

The simulated audio port is a capability description for persistence and graph development. The fixture does not impersonate the embedded DSP or create a live audio stream. Native rack instruments are independently playable.

## First physical targets

Use **FX-05 Stereo Feedback Delay** for effect control and **SYN-01A Copperline** with the optional standard-MIDI profile for note control plus UAC capture. All six effects implement the same small preset/bypass/status interface. Fine C DSP parameter APIs do not imply corresponding USB knobs. Exact sources and licensing are in [hardware-intake.md](hardware-intake.md).

Select a board with an already identified and authorised image. WebRACK does not install firmware. Choose its matching profile before opening the device chooser. The HID adapter checks VID/PID, product name, vendor collection, report lengths and a live status frame before controls become active. These establish protocol compatibility, not cryptographic firmware identity. WebHID does not expose the donor's USB serial descriptor to this adapter; record the board's physical identity separately.

For a synth, open **USBaudio synthesizer / standard MIDI**, allow MIDI, select its exact output and send the short C3 test note. Separately select its UAC recording endpoint and open the audio input. Capture starts muted. Confirm the actual sample rate, channels and speech-processing settings before raising Monitor. Selecting MIDI does not select the audio endpoint automatically.

For WiDAC, select **WiDAC Source / Sink** to observe packet, underflow, ring and correction counters. Sound uses its existing OS UAC endpoints. The browser does not open raw UDP sockets, change Wi-Fi or claim physical wireless continuity.

## Send and return routing

An effect insert needs a send and a separate return. Routing the entire rack output to an effect and returning that capture into the same output can create feedback. Use a dedicated send tap that excludes the return. Both gains start at zero. The graph owner must retain this routing explicitly.

The browser/OS owns UAC buffering and resampling. WebRACK's tested PCM ring and clock observer are standalone foundations, not an active replacement for OS clock management. Automatic multi-device synchronisation, measured round-trip latency and sample-accurate hardware automation remain unqualified.

## Browser behaviour and recovery

Feature detection controls optional APIs. The native rack remains usable when Serial, HID, MIDI or output routing is absent. The owner's Firefox setup can use the core workstation and whichever audio/MIDI functions its live capability report exposes; Chromium is the first physical-control evaluation target. Localhost supplies the secure context for the local evaluator.

Capture, MIDI, HID and Serial permissions are separate. Saved projects do not reopen ports or replay hardware commands. Cancelled HID selection/open is generation-fenced, so a late chooser result cannot activate a stale connection. Closing or suspending the rack AudioContext releases capture tracks and separate sends. No optional device can make the AudioWorklet wait for I/O.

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
