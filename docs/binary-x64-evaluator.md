# Windows x64 VST3 offline evaluator

**Experimental / Draft / HOLD.** This is a reproducible source-build experiment for one open-source Windows x64 VST3 instrument. It runs the Windows DLL inside QEMU/WebAssembly and Wine in a browser. The separate 32-bit evaluator supplies the playable optional rack backend; this x64 page renders a fixed two-second polyphonic phrase offline.

The ordinary workstation needs neither of these runtimes. Use `000PLAY.bat` or the main README to launch it. For the playable 32-bit optional backend, use `research/binary/000INSTALL-VST-RUNTIME.bat` and the Plugin bay. The commands below are for the distinct x64 research experiment.

For an immediate result without rebuilding, open the retained [actual x64 plugin rendering](../research/binary/evidence/qemu-vst64-pcm/x64-render.wav), [browser screenshot](../research/binary/evidence/qemu-vst64-pcm/qemu-vst64-offline.png) and [complete execution receipt](../research/binary/evidence/qemu-vst64-pcm/qemu-vst64-offline.json). The successful retrieval took about 99 seconds including guest startup and a 48-second diagnostic transfer. This establishes an offline rendering, not interactive x64 playback.

## What the evaluator actually checks

The original Windows PE host loads the source-built `PoCSynth64.vst3`, obtains its factory, instantiates its component, processor and combined controller, and negotiates stereo float32 processing at 48 kHz. It submits a polyphonic note sequence with offsets that do not fall on block boundaries and renders 96,000 frames at each of 128-, 256- and 512-frame block sizes.

Every returned sample is compared with a separately compiled native C counterpart of the upstream fixture. The host also reports the actual controller parameter count and component state behavior. The pinned VST3 fixture supplies an empty opaque state: explicit parameter restoration is necessary and is shown separately. This is an implementation-equivalence check for the selected fixture, not a certification of general VST3 or x86 instruction compatibility.

At 256-frame blocks, the actual Windows processor output is written to a guest file and exported to the browser. The page checks its SHA-256 against the native reference and provides a float32 WAV player and download. The browser starts with its player paused and its volume at 20%. The independent Python driver also extracts and hashes those bytes, records their peak/RMS/non-finite count, and saves the WAV.

## Build prerequisites

Use a Linux build environment with Git, Python 3.10 or newer, GCC/G++, and GNU binutils with the `i386pep` linker target. The retained build used GCC 14.2.0 and binutils 2.44. `ld -V` must list `i386pep`; the narrow freestanding compiler path is not a substitute for a general Windows SDK.

The research scripts require Python's `cryptography` and `playwright` packages. Create a virtual environment if they are not already installed:

```sh
python3 -m venv .venv-x64
. .venv-x64/bin/activate
python -m pip install cryptography playwright
```

Use an existing Chromium-family executable with `--browser /absolute/path/to/chromium`. The driver does not install a browser. The qualified run used Chromium 159; other browser versions and operating systems should be treated as new evaluations.

A fresh build fetches 146,684,949 bytes of pinned QEMU/demo assets and 121,237,667 bytes of signed Alpine packages, plus the two small source repositories. The selected image is approximately 29 MB compressed. The measured QEMU Wasm linear memory is **2300 MiB**, separate from the configured **256 MiB** guest RAM; a machine must have adequate additional memory for the browser and operating system. Reducing guest RAM does not reduce this prebuilt Wasm memory reservation.

## Rebuild the exact fixture

Run these commands from the WebRACK repository root. Keep downloaded code and generated files under the ignored `optional/` directory. The source checkouts are read-only donors; the builder rejects changed tracked files or a different commit.

```sh
mkdir -p optional/sources
git clone https://github.com/dahlgrenmartin/prometheos-webclap-vstloader.git optional/sources/prometheos
git -C optional/sources/prometheos checkout e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82
git clone https://github.com/steinbergmedia/vst3_pluginterfaces.git optional/sources/pluginterfaces
git -C optional/sources/pluginterfaces checkout 4f547e8e102b47de4a8b8aaf343c73b700786372

python research/binary/probe_qemu.py --download --fetch-only
python research/binary/build_x64_smoke.py --output optional/x64-vst/smoke.exe
python research/binary/build_x64_vst.py --plugin-source optional/sources/prometheos --interfaces optional/sources/pluginterfaces --out optional/x64-vst
python research/binary/build_qemu_wine_probe.py --download --skip-wineboot --pe-smoke optional/x64-vst/smoke.exe --vst-build optional/x64-vst
```

The builders execute no Windows PE or Wine binary on the Linux build host. Only the hash-pinned native C reference executes there. The PE DLL and host execute later, inside the browser guest. The Wine builder checks package sizes and SHA-256 hashes, RSA signatures against the pinned Alpine trust store, signed payload hashes and selected file checksums. Its receipt records the selected modules, missing static imports, source identities and component licenses.

`--skip-wineboot` is deliberate: this reduced research image omits normal Wine desktop/prefix bootstrap. Earlier full-bootstrap attempts failed and their transcripts are retained. Do not remove the option and expect an ordinary Wine desktop or arbitrary Windows plugin installation.

## Run, inspect and listen

Run the automated evaluator with your actual Chromium executable:

```sh
python research/binary/probe_qemu.py --vst --browser /absolute/path/to/chromium --out evidence/local/x64
```

The driver launches an isolated localhost server, blocks nonlocal browser requests, starts a guest with no network adapter, and records the full console, package/build receipts, timings, numerical results, screenshot and returned WAV. Inspect `qemu-vst64-offline.json`; an offline comparison pass, a returned-PCM pass and a real-time pass are distinct fields. Real-time and interactive qualification intentionally remain false.

For an interactive page after building, start the normal WebRACK isolated localhost server and open:

```text
/research/binary/qemu-wine-probe.html?vst=1
```

The page checks the Wine image against its receipt and presents the three numerical cases. Wait for the PCM transfer to finish, then select Play or download the float32 WAV. Closing the tab stops the guest. Start external monitoring at a conservative level; a browser gain value does not determine the physical sound pressure at headphones or speakers.

The output transfer uses gzip/base64 over an emulated diagnostic serial console. Its wall time is recorded separately from the host's DSP execution. It is a reproducible file retrieval mechanism, **not a real-time audio transport**. Headless evidence establishes bytes and browser decoding, not that a person heard the result or that physical monitoring latency was measured.

## Exercise the numerical failure oracle

The builder can deliberately add 0.125 to the left-channel reference sample at frame 1000 for the 256-frame case. The Windows plugin and host are unchanged. The comparator should reject only that reference while the actual rendered audio remains identical to the original native result.

```sh
python research/binary/build_x64_vst.py --plugin-source optional/sources/prometheos --interfaces optional/sources/pluginterfaces --out optional/x64-negative --negative-reference
python research/binary/build_qemu_wine_probe.py --skip-wineboot --pe-smoke optional/x64-vst/smoke.exe --vst-build optional/x64-negative
python research/binary/probe_qemu.py --vst --browser /absolute/path/to/chromium --out evidence/local/x64-negative
```

An expected negative result has `negativeOracleQualified: true`, `vstOfflineQualified: false`, a B256 maximum error of approximately 0.125, and host status 30. B128 and B512 must still pass. The receipt names the deliberate mutation and the original unmodified reference hash. A failing comparison is never relabelled as a successful plugin qualification.

Restore the ordinary image afterward:

```sh
python research/binary/build_qemu_wine_probe.py --skip-wineboot --pe-smoke optional/x64-vst/smoke.exe --vst-build optional/x64-vst
```

## Provenance and practical limits

The exact source, runtime, toolchain and evidence identities are in [binary-research.md](binary-research.md) and each machine-readable receipt. The upstream fixture is GPL-3.0, the selected VST3 interfaces are MIT, Wine is LGPL-2.1-or-later, and QEMU and its bundled firmware have their recorded component licenses. The build retains the fixture and interface license texts. Generated runtime images and PE files are not included in this repository; local builds do not publish a combined binary distribution.

This result qualifies a small, pinned x64 VST3 offline fixture. It does not establish arbitrary plugin discovery, a persistent streaming host, sustained x64 real-time operation, AudioWorklet integration, low-latency interaction, editor embedding, full Wine compatibility or compatibility with commercial plugins. The retained 32-bit and x64 experiments use different hosts and runtimes; their performance figures cannot be interchanged.

The strongest next x64 step is a bounded research pass that replaces diagnostic PCM export with a persistent, timestamped, bounded transport, measures startup and memory reduction, and tries a small number of legally redistributable real plugins. The result does not justify implementing a new general-purpose emulator.
