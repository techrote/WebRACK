# WebRACK parallel development charters

Shared foundation: WR-FOUNDATION-000. Start from its exact published commit and tree. Each mission is suitable for an approximately five-hour Astra Pro parent + exactly three actual specialists where available; report actual execution, no fictional agents or elapsed work. These are charters, not dispatched tasks. Use separate branches, draft PRs, no merge pending owner review. Each mission remains independently productive.

## WR-MODULAR-RACK-RENAISSANCE-001
Branch: renaissance/modular-rack-001
- Parent integrates original front/rear/graph workstation. Specialists: UI/art and interaction; DSP/worklet graph; sequencing, project state and independent QA.
- Deliver polished tactile rack panels, visual rear patch cables, editable spatial node graph, add/remove/reorder, keyboard and accessibility, responsive desktop, meters, sequencer/piano roll and mixer. Develop original art, no copied commercial UI.
- Replace timer-only scheduling with sample-indexed worklet events; evaluate WASM SIMD DSP, typed MIDI/CV/audio ports, explicit feedback and latency, automation, recording/export and project migration. Retain stable playable reference.
- Tests: project round-trip, topology and timing, numerical audio fixtures, browser automation, real-time metrics, screenshots, runnable static evaluator. No UI-only fake audio.

## WR-BINARY-DSP-TRANSLATION-001
Branch: research/binary-dsp-translation-001
- Specialists: emulator/guest bring-up; DSP/plugin ABI and numerical fixtures; performance/compatibility/independent verification.
- Follow [VST research](vst-research.md). Recover concrete QEMU/Wine and userspace baselines, inspect FEX/Box64/Proton translation approaches, pin source hashes and produce actual redistributable fixture. Native vs guest parity, then streamed audio, profiler-guided optimisation and isolation.
- Deliver runnable offline and, if qualified, interactive browser VST evaluator, exact binaries/licences, test matrix and raw timing. No claim based on loading metadata or offline RTF alone. If blocked, preserve actual reproducible failure and useful independent results. Keep emulator optional.

## WR-PHYSICAL-DSP-FABRIC-001
Branch: research/physical-dsp-fabric-001
- Specialists: Web Serial/device protocol; audio transport/clock/embedded adapters; integration, fixtures and independent QA.
- Inspect exact existing ESP32-S3, WiDAC and SDR donor firmware. Map actual transports and manifests, create safe browser adapters and mock devices. Evaluate composite USB Audio + CDC, bulk PCM, per-device timing, ASRC and disconnect recovery. Prefer one actual synthesizer and effect; simulated path explicitly labelled.
- Deliver hardware discovery, original device panels, control and audio routing where physically qualified, a mock test suite and physical evaluator with reproducible board/firmware instructions. No cloud simulation described as physical validation. No firmware flashing or donor mutation without permission.

## Cumulative checkpoint
After independent evidence, integrate selected donors without losing the browser-only path. Target a playable project with a browser instrument, selected verified emulated instrument, physical instrument/effect and optional WiDAC endpoint. Partial success is useful; retain Draft/HOLD until physical evaluation. Do not let blocked experimental backends stall core rack evolution.
