# Hardware donor intake and provenance

Inspected on 11 December 2026. Donor repositories were read-only. [donor-intake.json](../evidence/hardware/donor-intake.json) records commits, trees, file sizes, Git blobs and SHA-256 hashes for actual control/descriptor sources. No physical port was accessed.

## Exact selected sources

| Repository / branch | Commit | Tree |
|---|---|---|
| USBaudio-ESP32S3 main | `3f659e7c30aada1b6a6c9ab0991878cbc7248a7d` | `8a36906a093a805bfc54a9d01f593761b8ef9fa4` |
| WiDAC delivery/adaptive-wireless-audio-002 | `6a33e9d1ed9342c785764fa3cd832cce841260c9` | `ec40a5152fa48eb4580ebe0a8f0e2108afd8ef7f` |
| SDR8266 renaissance/s3-resident-signal-processing-002 | `062123a97105ba2ab1595f95bd68c6a6e115a0b9` | `3ef5ab0e647795ab92b6659d0c4d61e219a48ff7` |

WiDAC main remained the older `ca9117a2c390cd3c324e123afe58582ee448c2fb` research record. Inspecting main alone would miss the working audio implementation. The delivery source separately pins compiled firmware commit `436e605ad0d107809cf047ad8a152b01bd86069f`, compiled tree `c8934f326279789f8d9eb829ad5cd0e5b53d8e08` and later packaging. The documentation commit is not relabelled as a rebuilt image.

## USBaudio population

The pinned [synth collection](https://github.com/techrote/USBaudio-ESP32S3/blob/3f659e7c30aada1b6a6c9ab0991878cbc7248a7d/docs/synth/README.md) contains six actual independent engines and ESP32-S3 projects: Copperline subtractive, Prismatic wavetable, Phase Garden PM, Modal Glass resonators, String Field physical strings and Seed Choir generative synthesis. The transport declares capture-only UAC2, stereo PCM16/48 kHz and optional standard USB MIDI. There is no proposed WebRACK JSON control protocol.

The six effects are Stereo Feedback Delay, Orbit Modulation, ADAA Saturator, Resonant Filter, FDN Reverb and Granular Cloud. Their HID interfaces expose three presets, bypass and counters. Fine C DSP parameters are not live USB controls at this revision. The browser presents only implemented controls.

The [pinned README](https://github.com/techrote/USBaudio-ESP32S3/blob/3f659e7c30aada1b6a6c9ab0991878cbc7248a7d/README.md) retains native/offline and target-build evidence while classifying physical USB qualification of the synth/effect population as NOT-RUN. Historical transport-only trials on separate branches do not admit each instrument/effect image. FX-05 and Copperline are useful first physical targets, not already qualified WebRACK hardware.

## WiDAC

The [engineering report](https://github.com/techrote/WiDAC-ESP32S3-SDR/blob/6a33e9d1ed9342c785764fa3cd832cce841260c9/ENGINEERING-REPORT.md) describes UAC, stereo PCM16/48 kHz UDP, bounded packet stores, selectable ASRC/clock policies and telemetry. Its 39 target configurations and 44 hosted jobs are inherited evidence, not rerun here. The same record preserves historical startup, lifecycle and underflow failures and leaves the selected new receiver's physical acceptance open.

The actual HID command callback is empty. WebRACK implements read-only status and uses OS UAC endpoints for sound. Direct browser UDP, Wi-Fi reconfiguration, low-latency network-graph execution and qualified full duplex are not asserted.

## SDR and optional programmes

The [resident SDR instrument](https://github.com/techrote/SDR8266/blob/062123a97105ba2ab1595f95bd68c6a6e115a0b9/specimens/s3-resident-instrument/README.md) has actual DSP graphs, finite workload instrumentation, framed USB export and a native-host workbench. Its `app_main.c` generates finite workloads and emits records/telemetry; it is not a UAC instrument or negotiated serial-control server. No misleading audio module was added. Its bounded ownership/provenance techniques informed fixtures without code import.

Additional read-only discovery checked live main refs and recent implementation PRs:

| Candidate | Observed identity / evidence | Integration decision |
|---|---|---|
| CYD SYNTH VIBEWARE | main `bf08fb5a38a7fa692026af3bfb08943fb72506ef`; [#62](https://github.com/techrote/cyd-SYNTH-VIBEWARE/pull/62) `2caf7e1db461759be9ed99d0a8ef76f1ec23f184`; [#76](https://github.com/techrote/cyd-SYNTH-VIBEWARE/pull/76) `43059e0693909de99a4a6b1188d812ea72af47bb` | Actual portable/desktop work exists beyond bootstrap main. PR evidence does not establish a drop-in USB control/audio protocol. |
| FM-1 VIBEWARE | main `5a44f5acb5e03730023e5c35a061e754efc79c77`; [#191](https://github.com/techrote/FM-1-VIBEWARE/pull/191) `78608a124641ac7af6a3165a3fc61f7e060a6f20`; [#192](https://github.com/techrote/FM-1-VIBEWARE/pull/192) `a69624b518a8f84f3f2fd2cf789c005b855d2594` | Useful instrument/native-adapter work, different target and unresolved transport/rights gates. No compatible physical protocol assumed. |
| ESPluster | main `c4ffbe84244d3787b6529f89552de3c972cd8ba2` | Inspected README is a design baseline and board-family programme; no admitted browser DSP fabric inferred. |

This bounded relevance check is not an exhaustive review of those programmes or their schedules.

## Licensing decision

WebRACK's browser adapters are original JavaScript based on protocol facts. One explicitly scoped exception is the [FX-05 browser DSP port](hardware-fx05.md), derived from the MIT-covered `dsp.hpp` and retaining its copyright, permission notice and disclaimer. No complete firmware images, donor audio samples or artwork are redistributed. USBaudio FX specimen MIT files cover DSP, tests and study sources; they do not automatically license the entire firmware or repository. Synth documentation explicitly declines to assert a repository-wide licence. WiDAC, SDR and the optional programmes likewise provide no blanket grant for a combined distribution.

Additional browser FX ports must independently select MIT-covered files and retain their notices. A synth or complete firmware port needs an established grant and dependency inventory. Owner repository access is not treated as a general redistribution licence.
