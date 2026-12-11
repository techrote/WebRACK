# WebRACK

**A browser-first physical and virtual modular audio workstation.**

WebRACK combines original rack-style instruments and effects, rear-panel patching and a unified node graph with a long-term heterogeneous audio engine: browser-native DSP, WebAssembly, experimental Windows VST2/VST3 execution, optional native companions and programmable ESP32-S3 devices.

## WR-FOUNDATION-000 — experimental

The initial runnable rack uses Web Audio nodes, not VST emulation or real hardware DSP. It provides a monophonic step-sequenced oscillator, filter, feedback delay, master bus, typed audio patching, project import/export and a permission-gated Web Serial discovery panel. All rendering and audio processing are local. No commercial plugin binary is bundled. No hardware is modified.

### Run

Install Node.js 22+ for tests and Python 3 for a local static server (no package installation needed).

```sh
python -m http.server 8000
```

Open http://localhost:8000, then click **Start**. Turn the master down before connecting external monitors. Use the 16-step pattern, change rack parameters, flip to rear patching or inspect the signal graph. Editing cables stops playback; restart after editing. Project JSON can be exported and imported. Web Serial requires a supporting browser and secure context (localhost or HTTPS).

```sh
node --test
```

## Architecture and workstreams

- [Architecture and admission policy](docs/architecture.md)
- [Physical device protocol proposal](docs/hardware.md)
- [Binary plugin translation research](docs/vst-research.md)
- [Parallel mission charters](docs/missions.md)
- [Device manifest schema](schemas/device-manifest.schema.json)
- [Implementation and limitations](docs/qualification.md)

Related research (independent repositories, no source copied): [USBaudio-ESP32S3](https://github.com/techrote/USBaudio-ESP32S3), [WiDAC](https://github.com/techrote/WiDAC-ESP32S3-SDR), [SDR8266](https://github.com/techrote/SDR8266).

WebRACK has an original visual identity; Reason is interaction inspiration, not an affiliation or asset source. Third-party engine and plugin licensing must be reviewed before redistribution. Project license not selected yet.

**Disposition:** Experimental. Subsequent research branches and PRs remain Draft/HOLD until independently qualified. Physical audio, browser timing, VST and hardware claims require actual measurements.
