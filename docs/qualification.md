# Foundation qualification

Implemented: pure validated v1 audio graph, browser Web Audio reference instruments/effects, live parameter controls, step sequencer, rear cable selection, read-only topology view, JSON project import/export and local persistence, permission-gated Web Serial listing. No dependencies beyond modern browser and static serving.

Automated tests: Node built-in test runner covers graph ordering, validation, bounds, import, MIDI frequency, duplicate and cycle rejection. CI runs model tests and JS syntax checks. This does not verify audible playback, actual browser compatibility, real-time performance or hardware. See workflow evidence for actual status.

Known limits: monophonic oscillator per synth, shared 16-step pattern, no per-track sequencing, AudioWorklet/WASM not yet implemented, main-thread lookahead can be throttled, no sample-accurate visual playhead, graph changes stop playback, no arbitrary external feedback, graph view is read-only, no native VST or emulated plugin execution, serial permission discovery only. No physical audio, device handshake, firmware or WiDAC transport yet. No calibrated limiter or audio export. The app is not production ready.

Manual evaluator: serve on localhost, start with low external monitor volume, verify audible pattern and parameter changes, stop, disconnect/reconnect cables, verify invalid route error, export/import project, reload and compare settings, check serial permissions without opening a device. Record browser version, OS, actual audio device, sample rate and observed defects. No performance claim until measured.
