# Firefox live Windows32 VST3 qualification

On 11 December 2026, Firefox 153 completed 60 seconds of actual `PoCSynth.vst3`
execution through the pinned Boxedwine/Wine runtime. This is the 32-bit Windows
fixture from donor commit `e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82`, with runtime
archive SHA-256 `f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4`.
The probe records WebRACK source commit
`149a4e27a8775d5821fef2df8d170ce3e965d158`.

| Observation | Result |
| --- | --- |
| AudioContext | Running, 48 kHz |
| Guest processing block / render-ahead | 256 / 4096 frames |
| Playback | 2,880,000 frames / 60 seconds |
| Reported underrun frames / blocks | 0 / 0 |
| Reported dropped events / non-finite samples / late events | 0 / 0 / 0 |
| Observed peak | 0.3400802016 |
| Guest boot / plugin load | 85.265 / 5.092 seconds |
| Service-time p50 / p99 / maximum | 2.200 / 6.325 / 45.219 ms |
| Plugin state | 16 bytes; all three parameter values restored exactly |
| Stop | 126 ms; original AudioContext closed; node and iframe released |
| Browser errors | None observed |

The raw JSON and running/stopped screenshots are in this directory. The paired
`../firefox-vst32-null-sink.json` records the private PulseAudio software sink,
its loopback TCP transport, and termination after the probe. The run changed no
global audio configuration. High-priority scheduling was unavailable on this
executor and that observation is retained.

This qualifies buffered browser execution and state/Stop behavior on the tested
software sink. It does not establish physical listening, physical audio output,
end-to-end latency, arbitrary plugin compatibility or low-latency reliability.
The reported service-time tail is materially longer than a 256-frame period;
the selected render-ahead buffer matters to this result.

## Reproduce

After installing the optional runtime and a compatible Firefox/Playwright,
run from the repository root on a Linux host with PulseAudio installed:

```sh
python tools/with-null-audio.py --timeout 420 \
  --report evidence/firefox-vst32-null-sink.json -- \
  python research/binary/probe_lab.py --runtime optional/vstloader \
  --engine firefox --browser /path/to/firefox \
  --plugin PoCSynth.vst3 --block 256 --latency 4096 \
  --seconds 60 --startup-timeout 240 --state-edit \
  --out evidence/firefox-vst32-live
```

Use an ordinary configured audio output instead of the wrapper for owner-side
listening. The wrapper exists specifically to make software-sink qualification
explicit and reproducible on a headless Linux executor.
