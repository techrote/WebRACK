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

The workflow is [`.github/workflows/windows-optional-runtime.yml`](../.github/workflows/windows-optional-runtime.yml). It is separate from ordinary CI. A narrowly scoped push trigger applies only to `integration/heterogeneous-audio-renaissance-001` when the workflow, its PowerShell helper, the optional installer, the captured-process runner/tests or the Lab probe changes. This permits the first draft-branch result without merging the implementation. There is no pull-request trigger. Later manual and reusable invocation are also declared.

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

The helper writes `evidence/ci-windows-optional/windows-optional-runtime.json`: evaluated source commit, Windows and PowerShell versions, installer identity and timing, verified page hashes, runtime receipt, server configuration, browser metrics, Stop state and bounded diagnostic log text. It checkpoints its current phase before waits, so a cancelled run can retain the last completed boundary. The separate `probe-process.json` distinguishes process exit or a watchdog expiry from the browser's own audio result. Standard output and error are captured to files with explicit handle ownership; the probe process has a 330-second wall deadline. `server-process.json` records creation of the exact PowerShell server PID, with its output directed to real files and inherited handles explicitly closed. The helper remains responsible for stopping that owned server and recording whether it exited.

The Lab writes `lab-chromium-PoCSynth-vst3-B256-L4096-steady.json`, a screenshot while running and one after Stop. The report includes guest startup/load timing, sample counts, peak, non-finite count, underruns, dropped events, page errors and cleanup state. Navigation, initialization, streaming and renderer failures retain a failure report.

Only JSON and screenshots are uploaded. The archive, runtime assets, DLLs, guest filesystem, Wine image and plugin state are not uploaded. These remain in the temporary runner workspace until its normal disposal.

Success requires the selected fixture and architecture, a running 48 kHz AudioContext, requested stream duration, finite nonzero output, no uncaught page errors, and observable cleanup. The qualification step has a ten-minute bound within a twenty-minute job bound; the browser has a separate 240-second startup bound. Read the complete retained run result; a browser playback pass and a fully completed qualification process are separate outcomes.

## Initial Windows result and cleanup follow-up

The [initial retained run](../evidence/windows-optional/initial-run/ci-origin.json), on Windows Server 2025 with Chromium 151.0.7922.34, **did execute and pass the actual Windows32 VST3 playback and Stop probe**. The guest boot took 22.012 seconds; the probe reported 240,000 frames over five seconds, peak 0.3311, and zero reported underrun, non-finite or dropped-event counts in that short sample. Stop took 45.7 ms and the actual AudioContext was closed, guest iframe removed and controls recovered. These observations are in the [browser receipt](../evidence/windows-optional/initial-run/lab-chromium-PoCSynth-vst3-B256-L4096-steady.json), with running/stopped screenshots beside it.

The aggregate PowerShell step did not return after the probe printed its successful result. The twenty-minute job deadline cancelled it, and no aggregate completion receipt was produced. The [original job log](../evidence/windows-optional/initial-run/job.log) retains this distinction. The cause was narrowed to the post-probe process or cleanup boundary; the first run does not identify the exact pending call. The bounded captured-process runner and phase checkpoints support a targeted Windows retry without changing the runtime, plugin fixture, installer identity or browser audio assertions.

The [next run](../evidence/windows-optional/retry1/ci-origin.json) retained a different, earlier orchestration failure. Its three captured-process tests passed, the actual PowerShell 5.1 installer completed in 5.48 seconds, the pinned runtime and page hashes matched, and repeat installation preserved the receipt. Its last checkpoint was `starting-server` at 9.065 seconds; no browser-probe receipt was created. The job again reached its timeout. The [raw phase receipt](../evidence/windows-optional/retry1/windows-optional-runtime.json) and [job log](../evidence/windows-optional/retry1/job.log) preserve that result. They identify the server-startup region, without proving the precise pending Windows API call.

The follow-up evaluator replaces that region's `Start-Process` launch with a small, explicitly owned Python process launch of the same PowerShell 5.1 `serve.ps1`. It returns the server PID without waiting for the server lifetime, keeps its standard streams in files, and adds checkpoints after process creation, address discovery and HTTP verification. A focused regression verifies that a long-lived child retaining its output files does not hold the launcher open. The installer, server implementation, runtime identities and audio assertions are unchanged. The subsequent [successful Windows-hosted CI run 52364087209](https://github.com/techrote/WebRACK/actions/runs/52364087209) completed the entire optional-runtime qualification after bounded direct loopback HTTP verification was introduced. Its accompanying [core CI run 52364090280](https://github.com/techrote/WebRACK/actions/runs/52364090280) also passed. This closes that particular historical orchestration blocker, not the remaining physical and performance requirements.

The server was further hardened with a five-second whole-request header deadline. A subsequent core CI run [52415610158](https://github.com/techrote/WebRACK/actions/runs/52415610158) passed, but the optional Windows-specific workflow must also be read on the final candidate rather than assuming the prior receipt applies to later changes. The Windows workflow now includes both the PowerShell server and the Python loopback verifier in its change-triggered scope.
