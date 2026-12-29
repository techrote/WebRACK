# WebRACK 001 — qualification index

**Experimental / Draft / HOLD.** Software checks do not establish physical listening, USB execution, end-to-end latency or unrestricted VST compatibility.

## Evidence authorities

The mission began from WR-FOUNDATION-000 commit `d3904dce41152ddc93e2dd6e9e06562b8a12657d`, tree `8423bc60e27aa8ca77cc794d85cc11bc9a344031`. The cumulative source is in [draft PR #5](https://github.com/techrote/WebRACK/pull/5). Browser receipts identify the evaluated source commit and file hashes. When an experiment included then-uncommitted changes, those hashes identify its actual source; the older commit alone is not sufficient.

An execution-environment restart interrupted the mission. The public checkpoint survived; later source was recovered from exact recorded edits and rerun. Fresh receipts carry recovery metadata where applicable. Lost raw measurements were not recreated from recollection. Earlier failures and superseded evidence remain labelled.

## Working product

| Capability | Retained authority | Scope |
|---|---|---|
| Native rack, editable cables and spatial graph | [Chromium musical UI](../evidence/rack/chromium-recovered.json) | 27 checks passed in Chromium 159.0.8154.59, including actual live AudioWorklet output |
| Firefox native DSP and editing | [Firefox offline/UI](../evidence/rack/firefox-recovered.json) | 22 checks passed in Firefox 153.0; actual offline worklet matched scalar output exactly |
| Firefox live musical workflow | [Live UI receipt](../evidence/rack/firefox-live-virtual.json), [sink lifecycle](../evidence/rack/firefox-null-sink.json) | 27 checks passed on a private virtual 48 kHz sink, including actual worklet, recording and Stop/restart |
| Polyphonic sequencing and automation | [Numerical tests](../test/numerical.test.js), musical UI receipts | Sample-indexed events, fixed voice pool, per-track chords and native parameter automation |
| Recording and export | Chromium musical UI receipt | Actual live recording and stereo 48 kHz WAV download; WAV export includes native DSP only |
| Persistence and unavailable devices | Musical UI receipts, [graph tests](../test/graph.test.js) | Import/export, recovery, invalid-import retention, opaque state and Undo/Redo |
| Common Windows instrument path | [Main-rack VST3 receipt](../evidence/external-rack/external-rack-report.json) | Nine actual guest/PCM/routing/state/cleanup checks; no native synth substituted |
| Physical capture boundary | [Capture receipt](../evidence/hardware/rack-audio-browser-result.json) | Generated browser stream through the actual capture adapter, common worklet, filter and master |
| Physical control UI | [Control receipt](../evidence/hardware/workstation-browser-result.json) | Nine simulator/control/persistence cases; no physical permission calls |
| Send/return ownership | [Audio UI receipt](../evidence/hardware/audio-ui-browser-result.json) | Ten generated-stream/native-tap cases; no physical playback endpoint |
| Physical MIDI scheduling | [Transport/helper tests](../test/hardware-midi.test.js), [owner cleanup tests](../test/event-terminal-cleanup.test.js) | Explicit selection, clock mapping, bounded queues and exact-owner cancellation using labelled fixtures |
| Common physical-MIDI workflow | [Actual browser receipt](../evidence/hardware/midi-browser-result.json) | Ten shared-rack scenarios using real AudioWorklet timing and an explicitly injected MIDI output; zero PCM inputs and no physical-device claim |
| Firmware-matched RELAY / FX05 | [Native comparison](../evidence/hardware/fx05-native-comparison.json), [browser comparison](../evidence/hardware/fx05-browser-result.json) | Twelve native cases: 6,413,824 stereo frames / 12,827,648 PCM samples with zero PCM16 differences; direct Chromium worklet checks |
| Windows core launcher | [CI workflow](../.github/workflows/ci.yml) | PowerShell 5.1 loopback serving, isolation, module MIME, HEAD and path guards |
| Mobile layout | [390×844 receipt](../evidence/rack/mobile-ui.json) | Device addition and no horizontal document overflow; not complete touch-device qualification |

These results belong to their recorded snapshots. The evaluator identifies its selected source and includes tests for assessing later changes.

The historical selected local [Node integration receipt](../evidence/rack/unit-integration.json) records **174/174 passing tests** on its documented earlier checkpoint. Current corrective-branch tests are added after that receipt and must be read from the latest Linux/Windows CI jobs; historical results do not qualify a new commit.

## Native numerical coverage

The scalar engine and actual AudioWorklet share the same DSP. Fixtures cover silence, impulses, sine/sweep response, delay timing/feedback, filter stability, reverb decay, saturation symmetry, mixer pan, finite-value containment, polyphony, event ordering, queue pressure, automation, state restoration and WAV encoding. Factory rendering is invariant to 128-, 256- and 512-frame partitioning. This does not imply every browser offers all three live callback sizes.

Native output has DC removal, a startup ramp and a digital amplitude bound. These are processing features, not guarantees of external monitoring level. No acoustic or subjective listening acceptance was performed. The explicit Web Audio reference engine has different filter/reverb algorithms; FX05 remains visibly silent there.

## Windows binary milestones

| Experiment | Actual result | Limitation |
|---|---|---|
| Existing 32-bit PoCSynth VST2/VST3 | Instantiation, processor/controller discovery, notes, parameters, PCM and state exercised | Fixed redistributable fixture allowlist |
| 32-bit source comparison | Maximum sample error 5.960464477539063e-8; declared tolerance 1e-6 | Source-equivalent fixture, not commercial compatibility survey |
| 32-bit inversion effect | Silence, impulse, sine and sweep matched mathematical inversion exactly | VST2 parameters are block-start quantized |
| Main-rack VST3 | Common sequencing/effects, cables, gain changes, Panic, state, Stop and reload passed | Default extra buffering: 5,056 frames / 105.33 ms at 48 kHz before device/OS/acoustic latency |
| Dexed 0.9.3, B256/L4096 | Retained 60-second run: zero underruns/drops/non-finite output | Separate state-edit run: one 256-frame underrun; no indefinite glitch-free claim |
| Firefox 32-bit VST3 | Correct offline execution and a separate 60-second live run in Firefox 153.0; 2,880,000 frames with zero reported underruns/drops/non-finite samples | Private software sink; no physical output or low-latency claim |
| Browser-hosted x64 Linux | Real QEMU/Wasm Linux boot and x86-64 console | Linux boot alone is not Windows plugin execution |
| Windows x64 kernel32 smoke | PE32+ console program returned expected marker and status 42 inside Wine/QEMU | Reduced Wine bootstrap, not complete desktop |
| Windows x64 VST3 | Factory/component/processor/controller instantiated; B128/B256/B512 at 48 kHz matched all 192,000 floats per case exactly | Newly built pinned test-plugin source; no sustained x64 real-time bridge or arbitrary released-plugin claim |

The first x64 aggregate host-process window was 4.896 seconds for six seconds of audio, approximately 1.2255× offline throughput. Subsequent comparable observations reached 6.514 seconds (0.921×); the successful audio-export run was 6.448 seconds (0.931×). This window includes startup, reference reads and comparison; guest processor counters and later diagnostic PCM transfer are separate. The first full boot/check/render campaign took 42.129 seconds. Wasm linear memory was 2,411,724,800 bytes (2300 MiB), not measured resident-set peak. This variability and cost keep the path experimental.

The [actual returned x64 audio](../research/binary/evidence/qemu-vst64-pcm/x64-render.wav) was verified independently in Python and the browser against the reference PCM SHA-256. Its acknowledged diagnostic transfer took 48.378 seconds for two seconds of audio; this is a slow evidence-export path, not a real-time transport. The [complete receipt](../research/binary/evidence/qemu-vst64-pcm/qemu-vst64-offline.json) retains the numerical, image-identity, transport and decoding results separately.

[Binary research](binary-research.md) contains identities, ABI details, timings, hashes, licences, commands and failures. The [x64 raw receipt](../research/binary/evidence/qemu-vst64/qemu-vst64-offline.json) is the authority for that milestone.

The [Firefox live guest record](../evidence/rack/firefox-vst32-live/README.md) also confirms exact explicit controller restoration after capturing the fixture's 16-byte empty-state header, then real context closure and guest removal on Stop. Cold boot was 85.27 seconds and loading 5.09 seconds on the shared executor; Stop took approximately 126 ms. These timings are not owner-hardware measurements.

The initial Windows optional-runtime job completed genuine five-second VST3 playback and observable Stop, then stalled during helper finalization. Its [browser receipt and job provenance](../evidence/windows-optional/initial-run/ci-origin.json) remain distinct from overall distribution admission. The revised helper captures child output to files, bounds its lifetime and records phases. A complete gate must finish cleanup; a printed PASS alone cannot establish that.

## Timing and performance

At 48 kHz, 128 frames last approximately 2.667 ms, 256 frames 5.333 ms and 512 frames 10.667 ms. These are processing intervals, not round-trip latency. The native benchmark records raw service distributions, initialization, CPU time, memory delta and finite-output counters. Offline deadline exceedances are separate from live underruns. Shared-cloud measurements do not predict the owner's CPU, driver or interface.

The Windows worklet never waits synchronously for emulator completion. Bounded shared-memory queues zero missing output and count underruns. Lower-buffer runs and state changes did underrun; the research record retains them. Render-ahead trades latency for scheduling headroom without guaranteeing uninterrupted output.

Physical MIDI maps audio frames to the performance clock using an actual output-timestamp pair when available, with an explicitly labelled current-time estimate before a valid anchor exists. Late sends and queue bounds are observable. Driver/wire/device latency and separate USB audio return latency remain unmeasured. PCM buffers and clock observers have fixtures; active multi-device resampling, native CDC throughput and direct browser UDP audio are not qualified.

## Adversarial corrections

Meaningful defects found and corrected include partial external connections surviving failed staging; ACTIVE labels before selection; delayed control acknowledgements overwriting newer values; VST3 release tails continuing after Panic; concurrent edits disappearing during preparation; missing terminal MIDI Panic; old graph note-offs reaching a replacement owner; Stop losing the previous adapter during replacement; and old held-key releases addressing a newer device with the same ID.

Staging now owns complete partial graphs, runtime state follows selection, control updates carry revisions, guest Panic closes a host output gate, conflicting edits are rejected visibly, and adapter callbacks have epoch/source/owner fences. Pending adapter ownership remains tracked through replacement. Six focused terminal-cleanup cases exercise those note-lifecycle corrections.

Test-driver setup errors remain labelled as harness failures, including initial localStorage reload ordering and a malformed JavaScript predicate. They are not counted as product defects.

## Reproduce checks

Normal playback needs only a browser and the local launcher. Engineering checks use Node 24 and, for browser scripts, Python Playwright 1.62.0 with the relevant browser installed.

```sh
node --test
node tools/check.mjs
python test/test_process_runner.py
python tools/qualify-musical-ui.py --browser chromium --output evidence/local-chromium.json
python tools/qualify-musical-ui.py --browser firefox --offline-only --output evidence/local-firefox.json
node tools/benchmark-dsp.mjs --seconds 15 --out evidence/native-service.json
node tools/render-factories.mjs dist/factory-audio
```

Backend guides contain specific commands. The optional Windows gate uses the shipped PowerShell server/installer. Packaging requires a clean committed tree, excludes optional binaries and records every file's SHA-256.

## Remaining acceptance

Physical USB execution, loopback latency, actual monitoring, independent-device drift, wireless audio and owner listening are **NOT-RUN**. A virtual sink or generated stream does not change that status.

The next useful physical evaluation is one identified Copperline MIDI/UAC synth and one FX05 UAC/HID effect. Record exact firmware/package identities, actual formats and latency; exercise unplug, cancellation, Stop and reconnect while preserving the native rack. The [hardware guide](hardware.md) supplies concrete steps. Longer owner sessions, representative plugins, musical listening and measured responsiveness remain necessary for production acceptance.


## Corrective programme qualification matrix

These are implemented gates, not an assertion that the latest run passed. Consult the latest PR head and associated Actions conclusion before admitting the candidate.

| Gate | Implementation and regression | Acceptance |
|---|---|---|
| Windows optional VST32 and loopback server | [Windows workflow](../.github/workflows/windows-optional-runtime.yml), `tools/verify-loopback.py` and `tools/serve.ps1` | Installer hashes, HTTP isolation/MIME/receipt, actual plugin playback, Stop and owned process cleanup must all complete; earlier fixed run 52364087209 passed |
| Capture route fail-closed | `src/hardware/audio-devices.js`; `test/hardware.test.js` | A rejected rack route never opens direct monitoring; late capture streams stop and obsolete captures detach |
| Bounded browser device operations | Same files | Permission, graph route, sink selection and send playback fail within declared deadlines; Stop fences late output changes |
| Bounded serial control | `src/hardware/serial.js`, `test/hardware.test.js` | Open/write/close starvation cannot block app indefinitely; late host open never acquires stream locks |
| MIDI ownership and deadlines | `src/hardware/midi.js`, `test/hardware-midi.test.js` | Repeated pitches, interposed live notes, Panic, queued host note-offs, permission/open/close timeouts and explicit reconnect |
| Graph lifecycle | `src/audio.js`, `test/audio-lifecycle.test.js` | One hundred revisions leave no selected stale graph or residual owned work after Stop |
| Extended browser endurance | [600-second Chromium workflow](../.github/workflows/extended-qualification.yml), `tools/qualify-browser.py` | Real AudioWorklet frames progress in 15-second samples, no nonfinite samples or reported event drops |
| Portable distribution | `tools/package.py`, `tools/verify-evaluator.py`, [core workflow](../.github/workflows/ci.yml) | Both ZIPs have exact SHA256 receipts, full member coverage, source commit/tree identity, no symlink or optional emulator files, byte-identical independent rebuild |
| Physical acceptance | [Owner procedure](hardware.md) | NOT-RUN until identified hardware, listening, recording and measured physical latency are supplied |

A passing hosted worklet counters check does not measure audio device xruns, end-to-end loopback latency or acoustic quality. The current 32-bit Windows guest is also not a substitute for an x64 real-time PCM bridge. The overall project remains Experimental / Draft / HOLD and no mainline merge is authorized by software CI alone.
