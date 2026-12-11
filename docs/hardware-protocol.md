# Hardware control contracts

## Distinct actual interfaces

USBaudio effects use vendor HID; synths use optional standard MIDI; WiDAC provides HID telemetry. The JSON protocol below is a working browser/client contract and deterministic fixture for future compatible firmware. It is not attributed to existing donors.

## WebRACK control v1

Frames are UTF-8 JSON plus LF; CRLF is accepted. The maximum is 16,384 bytes before LF. Overlong frames are discarded through the delimiter, invalid UTF-8/JSON is rejected, and no remote code or markup executes. The client permits sixteen pending requests. A two-second timeout closes the session and rejects outstanding work, preventing a stalled writer from accumulating an unbounded promise chain. Parsing and promises remain outside the audio callback.

Requests contain `version:1`, a positive increasing `id`, `type` and `payload`. Replies contain matching version/id, `ok:true` with payload or `ok:false` with a bounded error string. Duplicate, stale and unknown reply IDs are counted and ignored. Unsolicited telemetry uses id zero and type `telemetry`.

Compatible firmware applies control mutations in receive order. Replies may arrive out of order: the client records the latest acknowledged mutation revision separately for each parameter, so an older `parameter/set` or overlapping `state/set` reply cannot roll back a newer acknowledged value. This bounded bookkeeping describes client readback; it cannot correct firmware that executes mutations in a different order. HID status remains a separate live-report contract.

```json
{"version":1,"id":1,"type":"hello","payload":{"protocol":"webrack-control","versions":[1]}}
{"version":1,"id":1,"ok":true,"payload":{"protocol":"webrack-control","version":1}}
```

| Request | Contract |
|---|---|
| `hello` | Negotiate protocol and version before any parameter writes |
| `manifest/get` | Canonical v1 identity, ports, parameters and capabilities |
| `parameter/set` | `{id,value}`; reply acknowledges that exact pair |
| `state/get` | Complete map of stable parameter IDs to current values |
| `state/set` | Complete validated parameter map; missing/extra/invalid values refused |
| `note` | Note/velocity 0–127 and boolean `on`; no timestamp-accuracy claim |
| `telemetry/get` | Bounded telemetry; simulator identifies its source explicitly |

The [v1 schema](../schemas/device-manifest-v1.schema.json) specifies canonical output. Runtime validation additionally enforces UTF-8 size, unique IDs, numeric relationships and choice/default consistency. Unknown extra fields are discarded. The original v0 schema remains historical and is not silently negotiated as v1. An [example manifest](../examples/hardware-simulator.json) is included.

State files carry device/protocol identity and are checked before writes. Neither project loading nor reconnection automatically restores physical settings. Browser permission handles are not portable project state.

Serial is opened at 115200 with a 32768-byte buffer and no flow control. The baud setting does not establish native USB CDC throughput. The adapter never calls `setSignals`, scans/open ports automatically or flashes a board. Only the explicit compatible-firmware checkbox permits the chooser and handshake.

## USBaudio effect HID

Source: [USBaudio-ESP32S3 `3f659e7c…`](https://github.com/techrote/USBaudio-ESP32S3/tree/3f659e7c30aada1b6a6c9ab0991878cbc7248a7d). VID `0x303A`; FX-05…FX-10 PIDs `0x80F5`…`0x80FA`; vendor usage page `0xFF00`. Product name, input length and feature length must match. Controls remain disabled until a version-1 report identifies the selected specimen.

Feature report ID 1 has **eight payload bytes**, with report ID passed separately to `sendFeatureReport`. `[1,preset,0,0,0,0,0,0]` selects preset 0–2. `[2,bypass,0,0,0,0,0,0]` sets bypass 0/1. Reset is not exposed. Write completion confirms transmission only; a later input report confirms applied state.

Input report ID 2 has **forty payload bytes**: version, specimen, preset and flags, followed by eight little-endian uint32 values at byte 4: playback frames, capture frames, underflow, drops, invalid bytes, resets, maximum callback microseconds and deadline misses. uint16 occupancy/high-water sit at bytes 36/38. Incompatible length/version/specimen/preset/flags are rejected.

These factual contracts were inspected in `tools/fx_population/control.py` and firmware sources. The HID adapter is original JavaScript; no donor control or firmware implementation is redistributed. The separately licensed [FX-05 DSP port](hardware-fx05.md) has its own scoped MIT provenance.

## WiDAC HID

Source: [delivery `6a33e9d1…`](https://github.com/techrote/WiDAC-ESP32S3-SDR/tree/6a33e9d1ed9342c785764fa3cd832cce841260c9), whose delivery record separately pins compiled source `436e605ad0d107809cf047ad8a152b01bd86069f`.

VID/PID `303A:82D0`; product `WiDAC UDP Source` or `WiDAC UDP Sink`. Input report ID 2 has 56 bytes: version 2, role 1/2, uint16 sequence, twelve uint32 counters, uint16 ring occupancy and signed int16 correction ppm. Role must agree with product. Firmware identity remains unverified. There are no browser HID writes because the inspected command callback is a no-op.

Feature reports 3–8 contain richer diagnostics but are not decoded here. Their browser reads can include an OS report-ID prefix; input-event payloads use a separate report-ID property. An extension must preserve that distinction.

## MIDI and audio

The synth donor accepts channel-1 notes, program changes and selected CCs. WebRACK requests MIDI without SysEx and writes only to the explicitly selected output. Its common-rack `web-midi` binding has one notes input and no audio ports. Sample-frame note events are translated through the running AudioContext's output-clock pair to Web MIDI performance timestamps, with an explicitly reported current-time fallback when that pair is unavailable. At most 256 future events and a 1000 ms scheduling horizon are accepted. Panic clears pending sends and releases only owned pitches; Stop closes the port. Reconnection requires another explicit selection. See [hardware-midi.md](hardware-midi.md) for ownership, diagnostics and fixtures. Labels do not authenticate USB identity, and browser scheduling does not establish physical delivery latency.

UAC PCM travels through `getUserMedia`, Web Audio and selected media sinks. Serial/HID carry no PCM here. Echo cancellation, noise suppression and automatic gain control are requested off; `getSettings()` reports the actual result. Device clocks, browser resampling and OS buffering remain separate from control negotiation.

## Primary browser sources

- [WHATWG Web Serial](https://serial.spec.whatwg.org/): chooser, secure contexts, stream locks and closure.
- [WHATWG WebHID](https://hid.spec.whatwg.org/) and [Chromium HID guide](https://developer.chrome.com/docs/capabilities/hid): reports and permissions.
- [W3C Media Capture](https://www.w3.org/TR/mediacapture-streams/): constraints/settings.
- [W3C Audio Output Devices](https://www.w3.org/TR/audio-output/) and [Chromium AudioContext sinks](https://developer.chrome.com/blog/audiocontext-setsinkid): endpoint routing.
- [W3C Web MIDI](https://www.w3.org/TR/webmidi/): explicit access and output semantics.
