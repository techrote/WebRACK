# Binary DSP translation programme

**Historical WR-FOUNDATION-000 research charter.** Current implementation, measured milestones, failures and exact reproduction commands are in [binary-research.md](binary-research.md). This original programme is retained for provenance and does not supersede the measured record.

Objective: browser-local execution of existing Windows VST instruments/effects without a mandatory companion. No universal compatibility or performance claim.

## Candidate paths
- Full-system reference: [wasivst](https://github.com/AnEntrypoint/wasivst), [qemu-wasm](https://github.com/3dl-dev/qemu-wasm), Wine. Verify repository existence, exact revision, licensing, buildability, x64 support and actual TCG backend before adoption.
- Userspace alternative: [Boxedwine](https://www.boxedwine.org/) and [PrometheOS](https://github.com/dahlgrenmartin/prometheos-webclap-vstloader). Verify x86/x64, GUI support, callback overhead and shared-memory contract.
- Translation research: [FEX](https://github.com/FEX-Emu/FEX), [Box64](https://github.com/ptitSeb/box64), [Proton](https://github.com/ValveSoftware/Proton), [yabridge](https://github.com/robbert-vdh/yabridge). Study code caching, SIMD/AVX semantics, ABI transitions, native-library substitution and Wine integration. These native layers are NOT drop-in browser backends.
- Native comparative authority: VST3 SDK host / existing native host and, optionally, Wine-based host.
- Browser-native parallel alternatives: WAM 2.0, WebCLAP, Cmajor. Do not confuse source recompilation with loading an existing binary.

## Staged proof
1. Recover reproducible emulator build and legal minimal guest; isolate guest in worker. Measure startup and steady state.
2. Load a locally built redistributable test plugin, initially offline block rendering, with exact source and binary hashes. Verify metadata, component/controller, sample rate/block negotiation, audio bus activation, parameter events, note events, state round trip, bypass/tail.
3. Compare native and guest outputs with declared numeric tolerances and deterministic fixtures, including SSE/AVX edge cases where supported.
4. Bounded shared memory ring buffers and timestamped events to browser audio engine; never wait synchronously on guest. Measure actual deadline misses and queue occupancy; label offline-only separately.
5. Add GUI/editor and isolation, multiple plugin instances, plugin crash/hang containment and state recovery. Test selected legitimately available instruments/effects across architectures. No commercial binary redistribution or copy-protection circumvention.
6. Explore hot-block WASM recompilation, SIMD translation and specialised userspace ABI only against correctness reference; use profiling, not assumed speedups.

## Performance evidence
48 kHz: 128 samples = 2.67 ms, 256 = 5.33 ms, 512 = 10.67 ms per block. Compare native/WASM/emulated with identical workload, instance count and audio quality. Report sample rates, block size, total buffering, p50/p95/p99/max service time, xrun count, sustained wall time, CPU/memory, startup and editor responsiveness. Offline real-time factor is not proof of interactive low-latency audio. Treat Wine/Proton and graphics translation independently of DSP. Prefer simple parameter panel before arbitrary guest editor integration.

Licensing review is a gate: upstream licences, guest system files, SDK and fixture licensing, notices, redistribution and security provenance. Never ingest proprietary DLLs into repository or execute arbitrary uploaded plugins with privileged host access.
