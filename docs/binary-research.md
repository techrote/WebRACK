# WebRACK legacy binary execution — selected experimental candidate

**Disposition: Experimental / Draft / HOLD.** Real Windows VST binaries now execute inside the browser through two experimentally qualified paths: a playable **32-bit Wine/Boxedwine** evaluator and a separate **x64 Wine/QEMU** offline processor with exact numerical comparison. The x64 proof uses a rebuilt, pinned open-source fixture and an original narrow host. Neither path establishes arbitrary plugin compatibility or reliable low-latency monitoring.

## Reproduce the playable experiment

1. Start the ordinary WebRACK evaluator using `000PLAY.bat` (or the documented local server). The native rack works without anything in this document.
2. Once, run `research/binary/000INSTALL-VST-RUNTIME.bat` on Windows, or `python research/binary/fetch_runtime.py`. The Windows launcher uses built-in PowerShell 5.1 and Windows `tar.exe`, with a process-local execution-policy override; it does not change the machine policy. The alternative Python installer needs Python 3.10+. This retrieves a **157,490,610-byte** upstream release, checks its SHA-256, rejects unsafe archive members and retains the upstream source/license notices. No Windows DLL executes during installation.
3. Open `/research/binary/index.html` on the local server. COOP/COEP isolation and a secure context are required for this optional shared-memory backend. Its capability panel explains missing requirements.
4. Leave **PoC Synth VST3**, 256 guest frames and 2048 render-ahead frames selected initially. Press **Start emulator**. Chromium cold boots in the retained runs took about 19–30 seconds on the measured cloud executor; slower systems may take longer.
5. Play the note buttons, edit the three actual plugin parameters, or toggle the factory sequence. All displayed sound is obtained from the Windows plugin processor in Wine/Boxedwine. Monitor output starts at 8% digital gain.
6. Watch the actual underrun count. Use 4096 render-ahead frames if the machine cannot sustain 2048, and retain that changed latency in any report. This is a manual experiment, not a claim that additional buffering guarantees glitch-free output.
7. **Capture state**, change a control, and **Restore state**. WebRACK stores the opaque plugin state **and explicit controller parameter values**. The PoC VST3 fixture's opaque state is empty; the separate parameter restoration is deliberately visible. Export writes the snapshot as JSON.
8. **Stop** closes the AudioContext and discards the emulator. Returning to the main workstation does not start or require any emulator.

The PE header inspector reads local file headers only. It does not upload or execute files. The executable evaluator accepts only four pinned redistributable fixtures. Arbitrary uploaded plugins, native editor embedding and file/package installation inside Wine remain outside this candidate.

### Play through the shared rack

After installing the optional runtime, the main rack's **Plugin lab → Start Windows instrument** path attaches real PoCSynth VST3, PoCSynth VST2 or Dexed instrument output to the ordinary project graph. Its controls come from the instantiated plugin descriptor. The common sequencer drives its note input; ordinary rear audio cables route the resulting PCM through native mixer/effect/master devices. The independent Binary Lab remains useful for measuring the backend in isolation and for the PoCInvert effect fixture.

The supervising parent's [actual common-rack record](../evidence/external-rack/external-rack-report.json) passed nine causal checks: real fixture attachment, sequencer-to-guest-to-native audio, cable removal and reconnection, audible-data response to the Gain parameter, Panic gating, portable state retention, Stop cleanup and reload without automatic guest startup. Those checks establish an integrated experimental instrument. They do not establish physical listening, arbitrary effect hosting or long-duration reliability.

The main rack declares 4096 render-ahead frames plus a 960-frame control allowance at 48 kHz. The resulting 5056 frames are a known software buffering/coordination allowance, not measured end-to-end output latency. Panic also closes a host instrument gate until the next scheduled note because plugin note-off can legitimately leave a release envelope. Downstream native effect tails may continue decaying.

## Source and executable identity

| Item | Exact identity / authority |
|---|---|
| PrometheOS host/runtime source | [`e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82`](https://github.com/dahlgrenmartin/prometheos-webclap-vstloader/tree/e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82) |
| Source tree | `9ffe2b2a9b826449d8c44a13d78839815bfd72f4` |
| Upstream release | [`v.0.1.0`](https://github.com/dahlgrenmartin/prometheos-webclap-vstloader/releases/tag/v.0.1.0) |
| Runtime archive SHA-256 | `f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4` |
| Boxedwine inside selected release | `509f6a7545e0827a27ed1b4ebab66ac1da4b1ea7`, with the pinned host repository's four patches; Emscripten 6.0.11 |
| Wine filesystem | TinyCore15 / Wine 11.0; SHA-256 `e38234f93e85b1714c54f87ec3246a8275683b091219a8a4651ea7e3acd16b79` |
| Actual Windows VST3 fixture | `PoCSynth.vst3`, 381,413 bytes, PE machine `0x14c` (x86-32), SHA-256 `c30ff16bb7354a38e896a78012bb902a4fc7372e4252253b4230fc6df70aec46` |
| Windows VST2 synth | `PoCSynth.dll`, SHA-256 `5ab68b5964484a77c9a97303df908d692f42f699d75d40fad9dc4ae2b6e7061a` |
| Windows VST2 inversion effect | `PoCInvert.dll`, SHA-256 `fcf9d3f588e5b124f756f9c0412654ac9f9e3f09b671b4fb96b8715a42d66a28` |
| Windows host | `vsthost.exe`, SHA-256 `500e3dca2eb14f3b5907effdfd0a078e73b59d2379b98aa1492702da97edb001` |

The archive was retrieved from the upstream release and independently hashed. These prebuilt emulator/Windows binaries were **not rebuilt from source during this mission**. Selected host and fixture source was inspected. The native comparison compiles the same inspected C test-plugin source locally; it does not run the Windows DLL natively.

Machine-readable file and fixture hashes are in [`fixture-identities.json`](../research/binary/evidence/fixture-identities.json). Exact upstream experiment-page content hashes are in [`upstream-pages.json`](../research/binary/upstream-pages.json). A newer Boxedwine repository head was observed at `067162a7582b4ceddbf4795463b4d0dcfb250598`; it was not substituted into the qualified release.

## What actually passed

The original upstream offline UI instantiated **PoCSynth VST3** through `GetPluginFactory`, `IComponent`, `IAudioProcessor` and `IEditController`, configured stereo float32 processing, accepted note events and returned an audio WAV. The retained first render was 88,200 frames at 44.1 kHz, peak 0.418536, RMS 0.118343 and zero non-finite values. The guest reported 118 ms of processing for two seconds of audio. Browser boot took 21.53 seconds. These are separate measurements: 16.949× offline throughput does not establish interactive reliability. See [`offline-256.json`](../research/binary/evidence/offline-256.json).

The independent WebRACK host then exercised 48 kHz / 128, 256 and 512 guest-frame configurations using the shared-memory protocol:

- Six two-second polyphonic note renders, both VST2 and VST3 at all three sizes, produced identical PCM hashes: `25f06e97c46670e925adf263bda01a3bd89abfb984d2fdcc2dba26eb26fc2569`. Notes and releases occur at offsets deliberately outside block boundaries.
- Against the inspected synth C source compiled with GCC for native Linux, the maximum absolute sample difference was **5.960464477539063e-8**, RMS difference **4.62247176260481e-9**. The declared acceptance tolerance is 1e-6 absolute for this bounded float32 fixture; actual errors are reported rather than hidden behind the tolerance. This comparison covers the same DSP source at different compilation/execution targets, not arbitrary commercial plugins.
- Twelve stereo effect cases—silence, impulse, sine and sweep at each block size—matched the independent `output = -input` mathematical oracle exactly.
- Three effect-automation cases matched the actual **block-start-quantized** parameter semantics exactly. The comparison to hypothetical sample-offset parameter changes deliberately fails: maximum error 0.1874979213, with 242 or 498 affected interleaved samples. The upstream VST2 host applies parameters at block start while retaining MIDI offsets. The original failure is kept in [`adapter-initial-discovery.json`](../research/binary/evidence/adapter-initial-discovery.json).
- VST2 opaque state was 32 bytes and restored Gain from 0.25 to 0.8. VST3 opaque state was a 16-byte header containing no component/controller payload; applying it left Gain at 0.25. Explicit parameter snapshot restoration then returned Gain to 0.8. A successful state API call alone is not counted as semantic restoration.
- The original WebRACK AudioWorklet, Binary Lab controls, generated parameter panel, state snapshot UI and Stop behavior ran in Chromium with no page exceptions. The state UI restored all three parameters with zero reported error.

The authoritative machine-readable record is [`adapter-qualification.json`](../research/binary/evidence/adapter-qualification.json), with the [actual Binary Lab screenshot](../research/binary/evidence/WebRACK-Binary-Lab.png). It retains exact throughput, PCM hashes, comparisons and state observations per case.

## Browser portability and retained x64 preflight milestones

Firefox **153.0** also instantiated the actual 32-bit Windows VST3 fixture through the same pinned runtime. Its initial offline render returned the same reported peak/RMS and zero non-finite samples at 44.1 kHz. Cold boot took **52.887 seconds**, and processing two seconds of audio took **795 ms** (2.516× offline). See the [initial Firefox raw record](../research/binary/evidence/firefox/offline-256.json).

Specialist A subsequently qualified **60 seconds / 2,880,000 frames** of real Firefox 153 VST3 streaming at 48 kHz, B256 and 4096 render-ahead frames, through an explicitly configured private PulseAudio software sink. The [live record](../evidence/rack/firefox-vst32-live/lab-firefox-PoCSynth-vst3-B256-L4096-state.json) reports zero underruns, non-finite values, dropped or late events, exact restoration of all three controller values, and Stop closing the actual AudioContext and releasing the node/iframe in **126 ms**. Boot/load took **85.265 / 5.092 seconds**. Service time was **2.200 / 6.325 / 45.219 ms** at p50/p99/maximum, so the finite render-ahead was material to this pass. The [sink receipt and reproduction notes](../evidence/rack/firefox-vst32-live/README.md) make the authority explicit: buffered live software-sink execution, not physical listening or measured end-to-end latency.

A separate real **QEMU/WebAssembly x86-64 Linux guest** booted in Chromium and executed `uname -m`, returning `x86_64`. Login and console commands completed in **44.182 seconds**. The retained transcript explicitly reports **WR_NO_WINE**: this image contains no Wine, so it is not an x64 Windows plugin result. It uses pinned [demo source](https://github.com/ktock/qemu-wasm-demo/tree/0208c86ea45253c26c0ea6907f6db2dec89eb7b2) and [prebuilt images](https://github.com/ktock/qemu-wasm-demo-images/tree/b7c549b5e6f4c376f76483a03e983214421434ad). The image manifest records exact Git blob identities, and the observed result adds SHA-256 hashes. The relationship of these prebuilt binaries to the separately inspected 3dl-dev source revision was not independently rebuilt or established.

The initial guest boot panicked at IO-APIC timer initialization; adding the Linux `noapic` parameter removed that panic. A subsequent console stall required the upstream-style nonblocking TTY poll adapter. Both failures are preserved in [APIC failure](../research/binary/evidence/qemu-apic-failure.json) and [console stall](../research/binary/evidence/qemu-noapic-stall.json); the [successful preflight](../research/binary/evidence/qemu/qemu-preflight.json) and [actual screenshot](../research/binary/evidence/qemu/QEMU-x64-preflight.png) distinguish the final observation. The guest had no network adapter and the browser driver blocked all nonlocal requests.

The reconstructed minimal Wine image progressed further: the actual x86-64 Wine loader printed `wine-9.17` and exited successfully, then loaded x64 PE system components while attempting `cmd /c ver`. The console command **did not complete**. Its 90-second guest deadline terminated with status 143 after **124.785 seconds of browser wall time**, with repeated null-call faults returning through `win32u!NtUserInitializeClientPfnArrays`, desktop initialization errors and repeated Explorer starts. The reduced image includes API-set metadata, the X11 PE driver and FreeType dependencies, but remains incomplete; the exact cause is unresolved and cannot yet be assigned to Wine, omitted dependencies or QEMU translation. The [fresh failure transcript](../research/binary/evidence/qemu-recovery/qemu-wine-console.json) embeds all package and image identities. Loader execution and PE module loading are useful milestones; neither qualifies a Windows console, x64 VST instantiation, audio processing or playback.

A subsequent, explicitly reduced startup experiment disabled `wineboot.exe` and enabled builtin lookup through `WINEBOOTSTRAPMODE`. Wine 9.17's primary [`ntdll/unix/env.c`](https://github.com/wine-mirror/wine/blob/wine-9.17/dlls/ntdll/unix/env.c) confirms that the initial process normally waits for Wine prefix bootstrap. With that step disabled, an original **6025-byte Windows PE32+ x86-64 console program executed** inside the browser guest. It loaded KERNEL32/KERNELBASE, called `GetStdHandle`, `WriteFile` and `ExitProcess`, printed the expected message and returned the deliberately selected status **42**. The [actual smoke record](../research/binary/evidence/qemu-smoke/qemu-wine-console.json) retains the complete transcript, build receipt, image hash and package identities; browser wall time was **30.154 seconds** with zero JavaScript exceptions.

This is genuine Windows x64 executable/API execution, separate from the earlier Linux shell and Wine-version milestones. It does **not** yet instantiate a VST. The reduced image still reports a handled conhost initialization error, and relative `cmd` lookup fails because a complete Windows prefix has not been populated. The original smoke source and builder are retained; GCC's Microsoft x64 calling convention and GNU ld's PE output create only this narrow freestanding executable. No generated PE is executed on the native Linux host, and this experimental toolchain is not presented as a general Windows SDK replacement.

## Actual x64 VST3 offline execution and numerical qualification

The next experiment **loaded and executed an actual Windows x64 VST3 DLL** inside QEMU/WebAssembly and Wine 9.17. The unchanged pinned upstream PoCSynth VST3 C++ source was compiled into PE32+ using GCC's Microsoft x64 calling convention and GNU ld, with an original small allocation shim. An independently written Windows PE host used `LoadLibraryA` and `GetPluginFactory`, created `IComponent`, queried `IAudioProcessor` and the fixture's combined `IEditController`, negotiated stereo float32 processing at 48 kHz, submitted polyphonic note events and retrieved the processed buffers.

The [qualified raw record](../research/binary/evidence/qemu-vst64/qemu-vst64-offline.json) contains the entire guest transcript, package/source identities, image hash, compiler flags, binary PE headers, native reference identities and numerical outcomes. The [actual x64 evaluator screenshot](../research/binary/evidence/qemu-vst64/qemu-vst64-offline.png) shows the execution page. No plugin or emulator binary was run natively on the Linux build host: the native reference compiles only the already inspected, hash-pinned C DSP source with the original comparison driver.

| Artifact | Exact identity |
|---|---|
| Plugin source | PrometheOS `e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82`, `plugins/vst3/poc_synth_vst3.cpp`, SHA-256 `1772fc113c2c903617a93d495ce1faf7d04deefcf0f597d1cb67cad0124bd5ab` |
| VST3 interfaces | [Steinberg `4f547e8e102b47de4a8b8aaf343c73b700786372`](https://github.com/steinbergmedia/vst3_pluginterfaces/tree/4f547e8e102b47de4a8b8aaf343c73b700786372), MIT |
| Actual x64 plugin | `PoCSynth64.vst3`, 21,999 bytes, SHA-256 `f3d9b35d2bb9401c1e92334e85a7b7ca4860037e97e4e03aaeeac89e3a77a7ee` |
| Original Windows host | `webrack-host64.exe`, 16,702 bytes, SHA-256 `6b180b2e99c0b96da423a08bcd33250eecebeab728b816b180bdd72632029f92` |
| Selected Wine ramdisk | SHA-256 `70b3921749247a6b511aad0e497cfd72255044d723c35f2051ca1d6c75d7e1d4` |
| Native reference PCM | Each block configuration: SHA-256 `5100d01889659633462f026eac697ac8cf9e34ec98f4245d73d348458418d6a9`, 768,000 bytes, 96,000 stereo frames |

Each configuration rendered two seconds of polyphonic material with note offsets outside block boundaries. Every returned float sample was compared within the guest Windows host against the corresponding native reference, and its independently computed FNV-1a PCM fingerprint also matched the Python reference fingerprint.

| Guest block | Compared float samples | Maximum absolute error | Non-finite samples | Guest processor-call time | Guest render + reference I/O time |
|---|---:|---:|---:|---:|---:|
| 128 | 192,000 | **0** | 0 | 255.464 ms | 563.480 ms |
| 256 | 192,000 | **0** | 0 | 223.735 ms | 373.830 ms |
| 512 | 192,000 | **0** | 0 | 152.066 ms | 290.720 ms |

The declared tolerance was 1e-6 absolute; the observed errors were exactly zero. All three outputs had peak 0.377908438 and FNV-1a fingerprint 3323131869. The direct component state API wrote zero opaque bytes, as expected for this fixture. Setting Gain to 0.25 and applying that empty state left Gain at 0.25; explicitly restoring the original controller parameter returned it to 0.8. The host discovered all three parameters. These results do not claim that this fixture has meaningful opaque-state persistence.

Guest performance-counter measurements above are distinct from browser wall time. An outer guest-shell marker bracketed the complete Windows host process, including startup, all three two-second renders, reference-file reads and comparisons: **4895.965 ms of observed browser wall time for six seconds of aggregate audio**, or **1.2255× offline throughput** in this run. Full page launch, guest boot, console/smoke checks and rendering took **42.129 seconds**. The linear Wasm memory measured **2,411,724,800 bytes (2300 MiB)**, separate from 256 MiB of configured guest RAM and other browser allocations. There were zero JavaScript page errors.

The first actual render had completed all three cases and returned host status zero, but Wine's console host inserted ANSI cursor redraws and wrapped the JSON. The parser therefore correctly left that record unqualified. Its [unaltered first transcript](../research/binary/evidence/qemu-vst64-first/qemu-vst64-offline.json) remains available. Redirecting Windows stdout to a guest file and emitting that file afterward produced clean, independently parsed records; browser wall markers enclose execution before the file is printed.

This proves **x64 VST3 instantiation, correct offline rendering and faster-than-real-time aggregate offline execution for the selected small fixture**. It does not establish sustained x64 real-time playback, an AudioWorklet streaming bridge, arbitrary plugin support, native editors or low-latency interaction. The reduced Wine environment deliberately omits ordinary desktop bootstrap; complete Wine compatibility remains unqualified. The browser-native workstation and the independently playable 32-bit backend do not depend on this research image.

A subsequent attempt to retrieve the B256 two-second PCM file retained correct results at all three block sizes, with **5.196 seconds** of browser wall time for six seconds of aggregate audio. Its diagnostic console transfer stalled after **208,622 payload characters** and hit the **242.125-second** overall observation bound. The [unaltered failure record](../research/binary/evidence/qemu-vst64-pcm-stall/qemu-vst64-offline.json) reports the offline-processing pass and returned-PCM failure separately. Successful guest processing does not establish a working audio transfer. The revised experiment adds bounded 8 KB console chunks and explicit acknowledgements; its implementation alone is not qualification evidence.

The focused [x64 owner evaluator guide](binary-x64-evaluator.md) supplies source-build, isolated browser launch, PCM retrieval and deliberately perturbed reference commands. Follow its result fields when evaluating a new build; do not infer a pass from the presence of a player control.

The [first acknowledged-transfer record](../research/binary/evidence/qemu-vst64-pcm-framing/qemu-vst64-offline.json) completed all 60 chunks in **49.145 seconds**, but both decoders rejected the stream: the guest kernel inserted a late entropy-initialization message into its console payload. That unaltered record remains a returned-PCM failure. The following revision suppresses noncritical kernel console logging before the diagnostic transfer. DSP comparisons still passed, but the full host process took **6.514 seconds** for six seconds of aggregate audio in this run (**0.921×**), showing that the earlier 1.225× result is not a stable throughput guarantee.

### Retrieved x64 audio

The subsequent [qualified PCM record](../research/binary/evidence/qemu-vst64-pcm/qemu-vst64-offline.json) completed the bounded transfer, and the browser and independent Python decoder both obtained the exact **768,000 bytes / 96,000 stereo frames** produced by the Windows x64 processor. Its SHA-256 was **`5100d01889659633462f026eac697ac8cf9e34ec98f4245d73d348458418d6a9`**, identical to the native reference. Peak was **0.3779084384**, RMS **0.0877158091**, and non-finite count **zero**. All three processing block sizes still compared every sample with zero maximum error.

The actual [two-second float32 WAV](../research/binary/evidence/qemu-vst64-pcm/x64-render.wav) is retained, along with the [actual browser player screenshot](../research/binary/evidence/qemu-vst64-pcm/qemu-vst64-offline.png). Chromium decoded it to a two-second media resource with readyState 4, no media error, playback paused and player volume 0.2. This establishes returned audio bytes and browser file decoding; no physical listening is claimed.

The diagnostic transfer acknowledged **60 chunks in 48.378 seconds**. The complete campaign took **98.978 seconds**, while the separately timed host process took **6.448 seconds** to generate and compare six seconds of aggregate audio (**0.931×**, slower than real time). The transfer is a file-export mechanism, not a viable live PCM bridge. The selected plugin DLL remains `f3d9b35d2bb9401c1e92334e85a7b7ca4860037e97e4e03aaeeac89e3a77a7ee`; the revised exporting host is `fdd295c293d46d65c3a1607c3d92bf9c9321302578712e5b2d878f80b1649d03`, and its qualified Wine image is `db78889a4fb622a5e5b4fffbdfe723409d346533612f7abf140801ba2c422ae1`. The complete source/build/package receipt remains embedded in the raw record.

## 32-bit sustained streaming evidence and retained failures

Host: cloud Linux executor, Google Chrome for Testing **159.0.8154.59**, headless. This is software execution evidence with no listening session, physical audio output timing or hardware loopback. Other mission work could contend for executor resources. Processing distributions must not be projected onto the owner's Windows machine.

All rows use 48 kHz and **2048 render-ahead frames = 42.667 ms**, plus any device/browser latency. The browser's usual 128-frame callback deadline is 2.667 ms; it is not the end-to-end latency. Service time below includes the guest bridge round trip, and its upper tail may exceed a nominal block budget while still arriving before the render-ahead deadline.

| Path / fixture | Guest frames | Duration | Underrun blocks | p50 / p99 service | Maximum service |
|---|---:|---:|---:|---:|---:|
| Upstream bridge / PoC Synth VST2 | 128 | 60.16 s | **13** | 150 / 675 µs | 27,250 µs |
| Upstream bridge / PoC Synth VST2 | 256 | 60.16 s | **0** | 250 / 875 µs | 24,850 µs |
| Upstream bridge / PoC Synth VST2 | 512 | 60.16 s | **1** | 475 / 1,450 µs | 14,000 µs |
| WebRACK worklet / PoC Synth VST3, including state UI operations | 256 | 60.00 s | **32** | 275 / 1,325 µs | 56,239 µs |

All observed rows had zero dropped note events; the WebRACK run had zero non-finite outputs. The one zero-underrun run is useful evidence, but does not qualify glitch-free operation across configurations. This candidate is therefore suitable for experimental play and further measurement, **not a mature low-latency VST host**. Increasing render-ahead trades responsiveness for scheduling margin; measure the resulting behavior rather than asserting a cure.

Raw upstream records: [`realtime-128.json`](../research/binary/evidence/realtime-128.json), [`realtime-256.json`](../research/binary/evidence/realtime-256.json), [`realtime-512.json`](../research/binary/evidence/realtime-512.json). The independent worklet's final stats are inside `adapter-qualification.json`.

### A more substantial plugin: Dexed 0.9.3

Fresh post-recovery measurements also ran the pinned, existing **32-bit Windows Dexed 0.9.3 DLL**, an FM synthesizer with 155 exposed parameters, through the WebRACK worklet. These tests use a larger **4096-frame render-ahead = 85.333 ms at 48 kHz**, B256 guest processing and the same Chromium 159.0.8154.59 executor. Their numerical comparison authority is finite-output and control/state behavior; no equivalent native Dexed audio render was performed.

| Experiment | Stream duration | Underrun blocks / frames | p50 / p99 service | Maximum service | State observation |
|---|---:|---:|---:|---:|---|
| Steady playback | 60 s | **0 / 0** | 650 / 3550 µs | 33,550 µs | No state editing |
| Capture, edit and restore during playback | 31 s | **1 / 256** | 650 / 4100 µs | 58,310 µs | 5986 opaque bytes captured; all 155 explicit parameters restored with zero error |

Both runs produced peak 0.1258465946, zero non-finite samples and zero dropped events. Cold boot/load took 28.322/10.193 seconds in the steady run and 29.077/9.989 seconds in the state run. Stop released the node and iframe and closed the AudioContext in 62 ms and 100 ms respectively. The state test passed its declared restoration and cleanup criteria while retaining the single underrun as a reliability limitation. Successful opaque byte transfer does not establish restoration of every hidden internal state field.

The complete [steady record](../research/binary/evidence/recovery/lab-chromium-Dexed-dll-B256-L4096-steady.json), [state record](../research/binary/evidence/recovery/lab-chromium-Dexed-dll-B256-L4096-state.json) and [actual Dexed parameter panel](../research/binary/evidence/recovery/lab-chromium-Dexed-dll-B256-L4096-state.png) retain measurements and Stop receipts. This broadens evidence beyond a minimal test synth, without establishing compatibility with other versions or x64 builds of Dexed.

## Adapter contract and containment

`src/backends/binary.js` exports `EmulatedVST`, `binaryCapabilities`, `inspectWindowsBinary` and the selected `BINARY_CANDIDATE` identity. The optional runtime is same-origin and never starts until explicitly requested.

```js
const backend = new EmulatedVST({ onStatus: console.log });
await backend.boot();
const descriptor = await backend.load({ plugin: 'PoCSynth.vst3', sampleRate: 48000, blockFrames: 256 });
const node = await backend.createAudioNode(context, { latencyFrames: 2048, sequence: true });
node.connect(yourGainOrMixer);
backend.note(60, true, 90);
backend.note(60, false, 0, {when: context.currentTime + 0.5}); // absolute audible AudioContext time
backend.parameter(0, 0.5);
const opaque = await backend.getState();
await backend.setState(opaque); // semantic correctness is plugin-specific
await backend.restoreParameters(savedNormalizedValues); // bounded, acknowledged batches
backend.allNotesOff(); // cancels queued controls and silences buffered output
await backend.unload();
backend.dispose();
```

Status callbacks have `{state, stage, backend, reason, metrics, architecture}`. The original compact discovery panel, `mountBinaryPanel(container)` in `src/backends/binary-panel.js`, remains a link/status helper. The cumulative workstation uses the supervising parent's `mountPluginRackPanel` in `src/runtime/plugin-rack-panel.js` to connect an explicitly started instance to the shared AudioContext, typed project ports, parameter state and fault handling.

The AudioWorklet does not execute emulator/guest code. It copies bounded PCM, writes fixed-size request slots, publishes with Atomics and reads completed output. It never synchronously waits. The live event queue holds at most 256 messages, the per-block ABI holds at most 120 events, and queue overflow is counted. Guest lag cannot overwrite unconsumed ring capacity: exceeding the bounded backlog faults and mutes the stream. Generation changes and stopped channels fault the worklet. Control operations have bounded queues and deadlines; a timed-out control command discards the runtime. Disposing removes its iframe and closes the worklet port. Offline qualification may wait only inside its dedicated Worker, with a three-second per-block deadline.

The trusted upstream runtime can share the app origin and memory; this is an opt-in trusted-runtime boundary. WASM and the guest filesystem isolate the inspected Windows fixtures from native host execution. This evaluator does not claim that a browser is a universal sandbox for every malicious emulator or plugin.

Timestamped notes use absolute AudioContext seconds in the optional fourth argument. The worklet submits them to the guest `latencyFrames` before their intended audible position. Applications must allow this render-ahead plus control-message margin; late arrivals are applied immediately and exposed as `lateEventCount` and `maxLateFrames`. The bounded queue sorts timestamped events so that a future note-off submitted first cannot block an earlier note-on. `cancelEvents()` clears queued controls; `allNotesOff()` additionally sends all-sound-off and all-notes-off on all sixteen MIDI channels and temporarily mutes buffered audio. These guarantees concern the browser's render timeline, not physical output latency or arbitrary nonzero plugin latency.

An independent capture AudioWorklet freshly measured actual PoCSynth VST3 output at 48 kHz and guest blocks 128, 256 and 512. Each requested onset deliberately fell outside a guest block boundary; the later note-off was submitted before the earlier note-on. All three first nonzero samples landed at **exactly the requested AudioContext frame**, with zero early samples, late events, dropped events, non-finite values or underruns during the short one-second captures. The [raw timing record](../research/binary/evidence/timing.json) includes the target and observed frames and complete service metrics. This qualifies the tested internal timestamp mapping, not physical audio latency or sustained glitch-free behavior.

Parameter snapshots contain at most 256 normalized values. Restoration sends at most 32 parameters per guest block and resolves only after the guest reports completion of the final block. This prevents a 155-parameter Dexed snapshot from overflowing the 120-event request ABI. Processor failure disconnects and closes its stream, rejects pending restoration, and ignores late messages after disposal. Binary Lab bounds AudioContext resume at eight seconds and close at two seconds, preserving a usable Stop/retry path when an audio device cannot start.

### Recovery and evidence integrity

The execution host reset during this mission and discarded temporary files and unpublished local checkpoints. The already published records listed above survived. The timestamped-event, batched-state and lifecycle source changes were reconstructed after the reset; seventeen focused unit tests pass, including sorted future events, late counters, all-channel panic, 155-parameter completion, cancellation during worklet creation and disposal races. New browser records are collected by fresh reruns. Lost raw timing or Dexed measurements are not recreated from recollection or presented as preserved evidence.

## Other investigated paths

| Candidate | Authenticated revision | Finding / selected action |
|---|---|---|
| [WASIVST](https://github.com/AnEntrypoint/wasivst/tree/ab7ef5caf631586cec68d03f8a113d0d2c534f71) | `ab7ef5caf631586cec68d03f8a113d0d2c534f71` | README claims QEMU/x64, but current worklet glue starts V86 on the main thread and forwards audio through serial/messages; referenced build guide and runtime artifacts are missing in the checkout. Not adopted or claimed operational. |
| [3dl-dev/qemu-wasm](https://github.com/3dl-dev/qemu-wasm/tree/18c11efa7a410b5f054f0a09e95ec5782d75011f) | `18c11efa7a410b5f054f0a09e95ec5782d75011f` | Real x64 full-system route with a Wasm TCG backend and multithreading. A separately pinned prebuilt demo plus signed Wine components qualified the selected x64 VST3 offline fixture. That prebuilt image was not independently rebuilt from this source revision. The measured Wasm memory is 2300 MiB; x64 streaming remains unqualified. |
| [FEX](https://github.com/FEX-Emu/FEX/tree/b328dc17c592e05fd0ffee95babecd2e001943e4) | `b328dc17c592e05fd0ffee95babecd2e001943e4` | Native ARM64 Linux userspace translation with library forwarding and code caching. Relevant design research, not an existing browser backend. |
| [Box64](https://github.com/ptitSeb/box64/tree/b8e162ba638a5ba80ef162e5b030cc04f87a3e18) | `b8e162ba638a5ba80ef162e5b030cc04f87a3e18` | Native Linux userspace bridge using host libraries and architecture-specific recompilers. Its native dynarec is not Wasm code generation. |
| [Proton](https://github.com/ValveSoftware/Proton/tree/e78e12322b45bb31e95420a98d41e9aa13c2c07f) | `e78e12322b45bb31e95420a98d41e9aa13c2c07f` | Wine and related Linux compatibility components. It supplies Windows API work, not a CPU emulator or direct browser execution layer. |
| [yabridge](https://github.com/robbert-vdh/yabridge/tree/7529c2d67330f7507649e903ce90782b58153a95) | `7529c2d67330f7507649e903ce90782b58153a95` | Native Linux/Wine plugin lifecycle and process separation are useful precedents. Requires native Linux/Wine and is not browser-only. |

The useful transferable techniques are persistent guest processes, translated-code reuse, parameter/controller separation from editors, bounded audio transport, explicit latency and carefully chosen native-library substitution. SSE/AVX lowering and x86 memory/exception semantics require instruction-level correctness work; replacing them with approximate native calls cannot be assumed transparent. Full-system QEMU also carries guest OS and virtual-device scheduling cost; the measured userspace path avoids that layer but currently supports only 32-bit x86.

## Licensing and redistribution record

WebRACK's new adapter/protocol client, page and test driver are original code. No emulator, Wine distribution, commercial plugin binary or copied donor implementation is committed. Numeric protocol layouts are independently encoded against the named ABI source.

The optional downloaded runtime and host are GPL-3.0 according to the upstream repository; Boxedwine is GPL-2.0-or-later, Wine LGPL-2.1-or-later, and the guest includes separately licensed Tiny Core Linux components. PoC fixtures are from the GPL-3.0 host repository; Dexed 0.9.3 is GPL-3.0. VST3 interfaces are referenced from Steinberg's MIT-licensed pluginterfaces repository. The runtime's `SOURCES.md` and `LICENSE` remain installed. The fetch script downloads from the original release rather than redistributing these binaries with WebRACK.

The pinned [QEMU license](https://github.com/3dl-dev/qemu-wasm/blob/18c11efa7a410b5f054f0a09e95ec5782d75011f/LICENSE) distinguishes GPL emulator code, TCG files and separately licensed firmware. FEX and Box64 top-level sources use MIT licenses. Proton has a BSD-style top-level license and component-specific licenses; yabridge and WASIVST use GPL-3.0. These are recorded dependencies, not a blanket relicensing of the WebRACK project. Before distributing a combined emulator bundle, preserve all corresponding source, notices and component obligations; a source URL alone must not be assumed to satisfy every binary redistribution obligation.

The new x64 host, build scripts and allocation shim are original WebRACK code. The rebuilt PoCSynth plugin remains derived from the GPL-3.0 upstream source; the build output includes its license and the MIT VST3 interface license. Generated PE files, Wine filesystems and QEMU runtime assets are not committed. Alpine package receipts retain each component's declared license and source commit. Building and evaluating these files locally does not itself publish a combined binary distribution.

## Reproduce engineering evidence

Unit contracts require only Node:

```sh
node --test test/binary*.test.js
```

Browser qualification requires Python Playwright and an installed Chromium-family or Firefox executable. It starts its HTTP server in the same process, which also works in executor environments that isolate loopback between shell calls:

```sh
python research/binary/probe_browser.py --serve optional/vstloader --mode offline --plugins PoCSynth.vst3 --browser /path/to/chromium
python research/binary/probe_browser.py --serve optional/vstloader --mode realtime --plugins PoCSynth.dll --block 256 --latency 2048 --seconds 60 --browser /path/to/chromium
```

For the independent adapter/numerical campaign, recover the exact small host source checkout and use its inspected C fixture as the native comparison. The script verifies source content hashes before compilation:

```sh
git clone https://github.com/dahlgrenmartin/prometheos-webclap-vstloader.git /path/to/prometheos
git -C /path/to/prometheos checkout e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82
python research/binary/qualify_adapter.py --runtime optional/vstloader --native-source /path/to/prometheos --browser /path/to/chromium --stream-seconds 60
```

Firefox offline reproduction uses the same driver with `--engine firefox --browser /path/to/firefox`. For a focused run of the WebRACK worklet without state editing during playback, use:

```sh
python research/binary/probe_lab.py --runtime optional/vstloader --browser /path/to/chromium --plugin PoCSynth.vst3 --block 256 --latency 4096 --seconds 120
python research/binary/probe_lab.py --runtime optional/vstloader --browser /path/to/chromium --plugin Dexed.dll --block 256 --latency 4096 --seconds 31 --state-edit
python research/binary/probe_timing.py --runtime optional/vstloader --browser /path/to/chromium
```

The separate x64 Linux preflight downloads approximately 140 MB of pinned image assets, verifies their identities, boots without a network adapter and records the console. It executes no Windows plugin:

```sh
python research/binary/probe_qemu.py --download --browser /path/to/chromium
```

The separate minimal Wine ramdisk builder uses the pinned QEMU initramfs, checks exact package hashes, verifies Alpine RSA signatures against the keys in that image, and verifies signed payload hashes. It only extracts files; it never executes Windows or Wine binaries natively. Python's `cryptography` package is required for signature verification. A built image's receipt records the exact selected modules, source commits and component licenses. This reduced image is an investigation aid, not a complete Wine installation:

```sh
python research/binary/build_qemu_wine_probe.py --assets optional/qemu-alpine --download
python research/binary/probe_qemu.py --assets optional/qemu-alpine --wine --browser /path/to/chromium
```

For the qualified x64 VST3 experiment, use the already pinned PrometheOS source checkout described above, and obtain the exact interface headers. These are research build commands for a Linux environment with GCC/G++, GNU ld, Python Playwright and `cryptography`; they are separate from the ordinary Windows launcher and the Windows-compatible 32-bit installer:

```sh
git clone https://github.com/steinbergmedia/vst3_pluginterfaces.git /path/to/pluginterfaces
git -C /path/to/pluginterfaces checkout 4f547e8e102b47de4a8b8aaf343c73b700786372
python research/binary/build_x64_smoke.py --output optional/x64-vst/smoke.exe
python research/binary/build_x64_vst.py --plugin-source /path/to/prometheos --interfaces /path/to/pluginterfaces --out optional/x64-vst
python research/binary/build_qemu_wine_probe.py --assets optional/qemu-alpine --download --skip-wineboot --pe-smoke optional/x64-vst/smoke.exe --vst-build optional/x64-vst
python research/binary/probe_qemu.py --assets optional/qemu-alpine --vst --browser /path/to/chromium
```

The browser guest has no network adapter and the driver blocks nonlocal requests. The compiled QEMU Wasm import fixes its memory minimum and maximum at 36,800 pages (2300 MiB); choosing a smaller guest RAM size does not remove that reservation. Chromium's `--disable-dev-shm-usage` default is removed in the research driver as an allocation-policy setting. Actual Wasm heap backing and the cause of earlier renderer failures were not established, so successful reruns do not prove a `/dev/shm` memory-placement explanation.

A GCC compiler is needed for the native-source comparison and for rebuilding the x64 PE fixture and host. The browser evaluator, once its selected assets exist, needs neither a compiler nor Wine installed on the user's operating system. Measurements are experimental and should be repeated on the owner's hardware with actual listening and latency loopback before admission.

## Evidence-based continuation

The 32-bit path warrants targeted product engineering: improve startup/cancellation feedback, qualify a small legally redistributable plugin set, measure state changes during playback and exercise sustained playback on owner hardware. Its real output, timestamp mapping, common-rack routing and state lifecycle are already demonstrated. The observed short stalls and occasional underruns mean that ordinary interactive monitoring is still an experimental promise rather than a completed reliability result. Increasing buffering trades responsiveness for tolerance; it does not replace measurement.

The x64 result now warrants a **bounded dedicated research pass**, because actual Windows VST3 instantiation and numerical processing have been demonstrated. The next gate should be a persistent host with a finite, timestamped PCM/event transport, explicit underrun behavior and sustained playback at representative block sizes. Startup and the 2300 MiB Wasm memory reservation must be measured alongside processor time. The diagnostic file-transfer experiment is not that transport. Two or three additional redistributable x64 processors with different state and SIMD demands would then test whether the selected fixture generalizes.

This does not justify three additional large parallel missions or a new general-purpose emulator. One focused binary-runtime specialist with integration review is a reasonable next allocation. If a persistent x64 path cannot sustain the selected real-time load within a useful memory and latency budget, preserve offline rendering as a distinct capability and prioritize the already playable native and 32-bit paths. A native companion could be an explicit optional backend, but it would not satisfy the browser-only goal of this research.

The common graph contract already supports explicit backend identity, stable parameters, typed ports, declared latency, missing dependencies and externally supplied PCM. Continue adding qualified backends at that boundary rather than moving guest scheduling into the real-time worklet or introducing a distributed scheduler ahead of evidence. Native-rack improvements and physical-device qualification can continue independently of binary translation.
