# Optional Windows VST32 evaluator

**Experimental / Draft / HOLD.** This focused gate qualifies the Windows distribution path for the optional browser-local emulator. It uses the Windows PowerShell 5.1 installer and loopback server supplied to the owner, then opens the real Binary Lab in Chromium. It does not install a native Wine environment, native plugin host or companion application.

The gate downloads the separately licensed, pinned upstream runtime. The normal WebRACK launcher and native rack do not require this download, Python, Playwright or the qualification helper.

## Selected experiment

| Item | Selection |
|---|---|
| Host | GitHub-hosted `windows-latest`; exact OS and PowerShell version recorded |
| Installer | `research/binary/fetch-runtime.ps1`, invoked by Windows PowerShell 5.1 `powershell.exe` |
| Runtime source | `e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82` |
| Archive | 157,490,610 bytes; SHA-256 `f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4` |
| Guest | Wine/Boxedwine executing the pinned **32-bit** Windows `PoCSynth.vst3` |
| Audio | 48 kHz, 256-frame guest blocks, 4,096-frame render-ahead |
| Initial playback gate | Five seconds of reported streaming with finite, nonzero guest output |
| Server | `tools/serve.ps1`, an owned loopback process using an ephemeral port |
| Browser | Installed Playwright Chromium; actual version recorded |
| Cleanup | Explicit Lab Stop, AudioContext closed, node released, guest iframe removed and controls recovered |

Five seconds is a startup/playback/Stop smoke test. Reported underruns are retained even when the smoke gate passes. It does not establish uninterrupted long-session performance, low-latency playing, physical output, loopback latency, audible quality, hardware compatibility or modern 64-bit VST support.

## Running it

The workflow is [`.github/workflows/windows-optional-runtime.yml`](../.github/workflows/windows-optional-runtime.yml). It is separate from ordinary CI. A narrowly scoped push trigger applies only to `integration/heterogeneous-audio-renaissance-001` when the workflow, its PowerShell helper, the optional installer or the Lab probe changes. This permits the first draft-branch result without merging the implementation. There is no pull-request trigger. Later manual and reusable invocation are also declared.

GitHub requires a manual workflow to be present on the default branch before its initial `workflow_dispatch` registration; see [GitHub's manual workflow guidance](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow). This evaluator does not change the default branch or merge policy.

For local developer evaluation on Windows, install Python 3.12 and the selected test browser, then run:

```powershell
python -m pip install playwright==1.62.0
python -m playwright install chromium
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File .\tools\qualify-windows-optional.ps1 -PlaybackSeconds 5
```

The helper rejects a PowerShell edition other than Windows PowerShell 5.1. It downloads through the owner-facing installer, checks the receipt and every selected upstream experiment-page hash, verifies required assets, and repeats installation to test the existing-install path. The server's actual loopback address, cross-origin isolation headers, served receipt and WebAssembly MIME type are checked before Chromium begins.

The existing Lab probe can also qualify an already running server:

```powershell
python research\binary\probe_lab.py --base-url http://127.0.0.1:8086 --plugin PoCSynth.vst3 --block 256 --latency 4096 --seconds 5 --out evidence\ci-windows-optional
```

Omit `--browser` to use installed Playwright Chromium, or pass an executable. Omitting `--base-url` retains the local Python server and `--runtime` override for research campaigns. The probe exits nonzero on failure and records observable Stop outcomes as well as playback.

## Retained evidence

The helper writes `evidence/ci-windows-optional/windows-optional-runtime.json`: evaluated source commit, Windows and PowerShell versions, installer identity and timing, verified page hashes, runtime receipt, server configuration, browser metrics, Stop state and bounded diagnostic log text.

The Lab writes `lab-chromium-PoCSynth-vst3-B256-L4096-steady.json`, a screenshot while running and one after Stop. The report includes guest startup/load timing, sample counts, peak, non-finite count, underruns, dropped events, page errors and cleanup state. Navigation, initialization, streaming and renderer failures retain a failure report.

Only JSON and screenshots are uploaded. The archive, runtime assets, DLLs, guest filesystem, Wine image and plugin state are not uploaded. These remain in the temporary runner workspace until its normal disposal.

Success requires the selected fixture and architecture, a running 48 kHz AudioContext, requested stream duration, finite nonzero output, no uncaught page errors, and observable cleanup. The workflow has a twenty-minute bound and the browser a separate 240-second startup bound. Read the retained run result; the existence of this workflow does not establish Windows qualification.
