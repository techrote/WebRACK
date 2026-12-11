# WR-FOUNDATION-000 — shared architecture

## Product
A tactile original rack front panel, rear patchbay and arbitrary node-graph view over the same serialised project. Browser-only operation is a first-class product, not a remote-control fallback. Conventional sequencer, automation, mixer, CV, MIDI and hardware are intended capabilities. Start with a responsive reliable browser workstation; research other execution tiers independently.

## Execution tiers
| Backend | Status | Boundary |
|---|---|---|
| web-audio | Reference implemented | Web Audio graph, main-thread lookahead events |
| wasm-worklet | Planned | AudioWorklet + WASM SIMD DSP |
| wam / wclap | Planned research | Ported browser plugins |
| qemu-wine | Research | Unmodified x86/x64 Windows plugin, isolated worker/guest |
| boxedwine / direct translator | Research | Userspace emulation; compare against full guest |
| native-bridge | Optional research | Local engine, graph ownership and IPC |
| esp32s3 | Research | Control via serial; separately qualified audio transport |
| network-dsp | Research | WiDAC / other remote endpoints |

## Shared graph contract
Versioned stable project IDs, typed named input/output ports, parameter IDs and ranges, backend capability descriptors, plugin state blobs, topology and explicit latency. The v1 executable subset is audio-only with one master and acyclic external routing; internal delay feedback is bounded. Future audio/CV/MIDI/event edges must negotiate rate, channel layout and type; feedback requires declared delay and validated scheduling. Never silently reinterpret an edge. Preserve unknown backend state losslessly in a future migration schema; v1 intentionally rejects unsupported backends rather than simulating them.
 
Graph compilation must be deterministic. Validate on control thread, atomically install at a safe block boundary in future real-time engine, keep ownership unambiguous. UI never blocks a real-time callback. All asynchronous backends use bounded queues, timestamped events, explicit underrun/fault states and declared latency. Automatic latency compensation must cover parallel routes; clock reconciliation must measure independent hardware clocks. No implied synchronisation based solely on nominal sample rate.

## Audio engineering
Target 48 kHz first, 128/256/512-sample comparisons. Measure p50/p95/p99/max block service, missed deadlines, xrun count, end-to-end loopback latency, sustained throughput, UI responsiveness, memory and clock drift. Include cold and steady state. Report full configuration and raw evidence. Use muted or conservative gain defaults, bounded feedback, finite-value guards and explicit start/stop. Reference fixtures include impulses, sines, deterministic note/control sequences, silence and discontinuity tests. Compressor in baseline is not a true-peak limiter; no guarantee against clipping or hearing damage.

Browser main-thread timers are not sample-accurate transport authority; move scheduling and DSP into a worklet and use sample-indexed events. Browser shared memory requires secure context and cross-origin isolation (COOP/COEP); static hosting that lacks these headers must remain functional in non-SAB reference mode. Test Firefox and Chromium by feature detection, not UA assumptions. Build an isolated local HTTPS/localhost evaluator when required.

## Integration
Keep backend-specific dependencies behind adapter interfaces. Separate audio data path from control and editor path. Keep third-party code and assets provenance/terms explicit. Avoid redistributing proprietary plugin binaries, bypassing licensing or automatically executing untrusted binaries. Explicit permissions for serial/network and file loading; disconnect and mute on faults. Physical firmware changes require separately authorised repos and hardware testing.

## Admission
Main foundation is experimental. Future branches use draft PRs with exact source/tree, reproducible commands, machine-readable evidence, compatibility/known failures, deliverable and independent review. No unqualified claims of real VST execution, real hardware audio or professional latency. Physical owner acceptance remains separate. Workstreams may share contract changes through explicit review, not merge unqualified siblings.
