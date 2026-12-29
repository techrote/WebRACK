#!/usr/bin/env python3
"""Exercise the actual evaluator in Chromium/Firefox and retain observations.

Requires Playwright only for qualification, never for running WebRACK.
"""
import argparse
import contextlib
import importlib.util
import hashlib
import json
import pathlib
import struct
import subprocess
import threading
import time
import traceback
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("rack_server", ROOT / "tools" / "serve.py")
server_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server_module)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", choices=["chromium", "firefox"], default="chromium")
    parser.add_argument("--executable")
    parser.add_argument("--output", type=pathlib.Path, default=ROOT / "evidence" / "local" / "browser")
    parser.add_argument("--seconds", type=float, default=15)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    server = server_module.create_server(0)
    plain = server_module.create_server(0, isolated=False)
    for current in (server, plain):
        threading.Thread(target=current.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}/"
    report = {"kind": "actual-browser-evaluator", "source": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
              "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "browser": args.browser,
              "physicalAudio": "NOT-RUN: headless browser processing is not an audible hardware test",
              "checks": [], "pageErrors": [], "result": "FAIL"}
    report["sourceFilesSHA256"] = {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted((ROOT / "src").rglob("*.js"))}
    report["workingTreeChanges"] = subprocess.check_output(["git", "status", "--short"], cwd=ROOT, text=True)
    def passed(name, evidence=None):
        report["checks"].append({"name": name, "result": "PASS", "evidence": evidence})
    def diagnostics(page):
        return page.evaluate("window.__webrackDiagnostics()")
    try:
        with sync_playwright() as playwright:
            launch = {"headless": True}
            if args.executable:
                launch["executable_path"] = args.executable
            if args.browser == "chromium":
                launch["args"] = ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]
            browser = getattr(playwright, args.browser).launch(**launch)
            report["browserVersion"] = browser.version
            context = browser.new_context(viewport={"width": 1920, "height": 1080}, accept_downloads=True)
            page = context.new_page()
            page.on("pageerror", lambda error: report["pageErrors"].append(str(error)))
            page.goto(base)
            page.wait_for_function("typeof window.__webrackDiagnostics === 'function'")
            initial = diagnostics(page)
            assert initial["engine"]["state"] == "closed"
            assert len(initial["project"]["nodes"]) == 9
            passed("Initial factory has nine devices and does not auto-start audio", initial["capabilities"])
            page.locator("#play").click()
            page.wait_for_function("window.__webrackDiagnostics().engine.stats.frames > 48000", timeout=15000)
            first = diagnostics(page)
            assert first["engine"]["mode"] == "AudioWorklet"
            assert first["engine"]["sampleRate"] == 48000
            assert first["engine"]["stats"]["peak"] > 0
            passed("48 kHz AudioWorklet produces measured output", first["engine"])
            page.screenshot(path=str(args.output / "front-playing.png"), full_page=True)

            slider = page.locator('input[data-node="f1"][data-param="cutoff"]')
            before = diagnostics(page)["project"]["nodes"][2]["params"]["cutoff"]
            slider.focus()
            slider.press("ArrowRight")
            slider.press("Tab")
            after = next(n for n in diagnostics(page)["project"]["nodes"] if n["id"] == "f1")["params"]["cutoff"]
            assert after > before
            passed("Rack controls edit the live shared project", {"before": before, "after": after})

            page.locator('[data-view="rear"]').click()
            page.wait_for_function("document.querySelectorAll('.cable-path:not(.pending-cable)').length === 8")
            page.locator('.cable-path[data-cable="3"]').focus()
            page.locator('.cable-path[data-cable="3"]').press("Enter")
            page.locator("#disconnect-cable").click()
            page.wait_for_function("window.__webrackDiagnostics().project.edges.length === 7")
            page.get_by_label("Patch source", exact=True).select_option("d1|out|audio")
            page.get_by_label("Patch destination", exact=True).select_option("mix|in")
            page.get_by_role("button", name="Connect", exact=True).click()
            page.wait_for_function("window.__webrackDiagnostics().project.edges.length === 8")
            assert diagnostics(page)["playing"]
            passed("Cable disconnect/reconnect updates the active graph")
            page.screenshot(path=str(args.output / "rear-patchbay.png"), full_page=True)

            page.locator('[data-view="graph"]').click()
            page.wait_for_function("document.querySelectorAll('[data-graph-node]').length === 9")
            seq = page.locator('[data-graph-node="seq"] .node-handle')
            seq.scroll_into_view_if_needed()
            bounds = seq.bounding_box()
            before_pos = next(n for n in diagnostics(page)["project"]["nodes"] if n["id"] == "seq")["position"]
            page.mouse.move(bounds["x"] + 40, bounds["y"] + 20)
            page.mouse.down()
            page.mouse.move(bounds["x"] + 110, bounds["y"] + 55, steps=6)
            page.mouse.up()
            after_pos = next(n for n in diagnostics(page)["project"]["nodes"] if n["id"] == "seq")["position"]
            assert after_pos != before_pos
            passed("Spatial graph drag persists in the shared project", {"before": before_pos, "after": after_pos})
            page.screenshot(path=str(args.output / "spatial-graph.png"), full_page=True)

            page.locator("#track").select_option("fm1")
            page.locator('[data-editor="piano"]').click()
            page.get_by_role("button", name="C4 step 2", exact=True).click()
            page.get_by_role("button", name="E4 step 2", exact=True).click()
            chord = next(n for n in diagnostics(page)["project"]["nodes"] if n["id"] == "fm1")["pattern"][1]
            assert chord == [60, 64]
            passed("Piano roll writes a two-note chord", chord)
            page.locator('[data-editor="automation"]').click()
            page.get_by_label("Automation target", exact=True).select_option("f1|cutoff")
            page.get_by_role("button", name="Add lane", exact=True).click()
            assert len(diagnostics(page)["project"]["automation"]) == 1
            passed("Automation lane becomes portable project data")

            with page.expect_download() as info:
                page.locator("#save").click()
            project_path = args.output / "roundtrip.webrack.json"
            info.value.save_as(str(project_path))
            exported = json.loads(project_path.read_text())
            assert exported == diagnostics(page)["project"]
            page.locator("#file").set_input_files(str(project_path))
            page.wait_for_function("document.querySelector('#status').textContent.includes('Project imported')")
            assert diagnostics(page)["project"] == exported
            passed("Project download/import preserves notes, automation, routing and positions")
            page.locator("#file").set_input_files({"name": "invalid.json", "mimeType": "application/json", "buffer": b'{"version":999}'})
            page.wait_for_function("document.querySelector('#status').textContent.includes('Import rejected')")
            assert diagnostics(page)["project"] == exported
            passed("Malformed import leaves the current project intact")

            with page.expect_download(timeout=30000) as info:
                page.locator("#bounce").click()
            wav_path = args.output / "four-bars.wav"
            info.value.save_as(str(wav_path))
            header = wav_path.read_bytes()[:44]
            assert header[:4] == b"RIFF" and header[8:12] == b"WAVE"
            assert struct.unpack_from("<I", header, 24)[0] == 48000
            assert struct.unpack_from("<H", header, 22)[0] == 2
            passed("Four-bar offline render downloads a real stereo 48 kHz WAV", {"bytes": wav_path.stat().st_size})

            page.locator('[data-drawer="hardware"]').click()
            page.get_by_role("button", name="Connect simulator", exact=True).click()
            page.wait_for_function("document.querySelector('.hw-status').textContent === 'SIMULATED'")
            page.get_by_role("button", name="Simulate unplug", exact=True).click()
            page.wait_for_function("document.querySelector('.hw-status').textContent === 'FAILED'")
            page.get_by_role("button", name="Disconnect", exact=True).click()
            page.get_by_role("button", name="Connect simulator", exact=True).click()
            page.wait_for_function("document.querySelector('.hw-status').textContent === 'SIMULATED'")
            passed("Hardware control simulator faults and reconnects without claiming physical DSP")
            page.screenshot(path=str(args.output / "hardware-panel.png"), full_page=True)
            page.locator("#close-drawer").click()

            page.locator('[data-view="front"]').click()
            before_frames = diagnostics(page)["engine"]["stats"]["frames"]
            duration = max(1, min(args.seconds, 900))
            samples = []
            elapsed = 0.0
            while elapsed < duration:
                interval = min(15.0, duration - elapsed)
                page.wait_for_timeout(interval * 1000)
                elapsed += interval
                observed = diagnostics(page)["engine"]
                assert observed["stats"]["frames"] > before_frames, "AudioWorklet frame clock stopped"
                assert observed["stats"]["nonFinite"] == 0, "AudioWorklet reported non-finite samples"
                assert observed["stats"]["eventDrops"] == 0, "AudioWorklet reported dropped events"
                before_frames = observed["stats"]["frames"]
                samples.append({"elapsedSeconds": round(elapsed, 3), "frames": before_frames,
                                "nonFinite": observed["stats"]["nonFinite"], "eventDrops": observed["stats"]["eventDrops"]})
            sustained = diagnostics(page)
            passed("Sustained actual worklet rendering has no reported numeric faults or control drops", sustained["engine"])
            report["liveObservation"] = {"durationSeconds": duration, "samples": samples,
                                         "hardwareXruns": "Not instrumented", "engine": sustained["engine"]}

            page.locator("#stop").click()
            page.wait_for_function("window.__webrackDiagnostics().engine.state === 'closed'")
            page.locator("#engine-mode").select_option("reference")
            page.locator("#play").click()
            page.wait_for_function("window.__webrackDiagnostics().engine.state === 'running'")
            assert diagnostics(page)["engine"]["mode"] == "Web Audio reference"
            page.wait_for_function("window.__webrackDiagnostics().engine.stats.peak > 0", timeout=15000)
            passed("Explicit Web Audio reference mode runs and reports its own identity", diagnostics(page)["engine"])
            page.locator("#stop").click()
            page.wait_for_function("window.__webrackDiagnostics().engine.state === 'closed'")
            recovered_project = diagnostics(page)["project"]
            page.wait_for_timeout(200)
            page.reload()
            page.wait_for_function("typeof window.__webrackDiagnostics === 'function'")
            assert diagnostics(page)["project"] == recovered_project
            assert diagnostics(page)["engine"]["state"] == "closed"
            passed("Reload recovers the project and keeps audio off")

            page.set_viewport_size({"width": 900, "height": 900})
            page.screenshot(path=str(args.output / "compact-layout.png"), full_page=True)
            assert page.locator("#play").is_visible()
            passed("Compact layout retains visible transport")
            nonisolated = context.new_page()
            nonisolated.on("pageerror", lambda error: report["pageErrors"].append(str(error)))
            nonisolated.goto(f"http://127.0.0.1:{plain.server_port}/")
            nonisolated.wait_for_function("typeof window.__webrackDiagnostics === 'function'")
            assert not nonisolated.evaluate("crossOriginIsolated")
            nonisolated.locator("#play").click()
            nonisolated.wait_for_function("window.__webrackDiagnostics().engine.stats.frames > 24000", timeout=15000)
            passed("Core AudioWorklet works without cross-origin isolation or SharedArrayBuffer", diagnostics(nonisolated)["capabilities"])
            nonisolated.locator("#stop").click()
            assert not report["pageErrors"], report["pageErrors"]
            passed("No uncaught browser page errors")
            browser.close()
            report["result"] = "PASS"
    except Exception as error:
        report["error"] = str(error)
        report["traceback"] = traceback.format_exc()
    finally:
        for current in (server, plain):
            current.shutdown()
            current.server_close()
        (args.output / "browser-report.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps({"result": report["result"], "browser": args.browser, "version": report.get("browserVersion"),
                          "checks": len(report["checks"]), "error": report.get("error"), "report": str(args.output / "browser-report.json")}, indent=2))
    raise SystemExit(0 if report["result"] == "PASS" else 1)

if __name__ == "__main__":
    main()
