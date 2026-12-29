"""Actual Chromium/Firefox DOM and permission-free hardware evaluator smoke test.

Requires Playwright Python and WR_CHROMIUM pointing at an installed browser.
Never clicks a physical hardware permission chooser or opens real devices.
"""
import functools
import http.server
import json
import os
import pathlib
import threading
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "evidence" / "hardware"
OUT.mkdir(parents=True, exist_ok=True)

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

handler = functools.partial(QuietHandler, directory=str(ROOT))
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
errors = []
checks = []
try:
    with sync_playwright() as p:
        browser_name = os.environ.get("WR_BROWSER", "chromium")
        default_binary = "/tmp/webrack-firefox/firefox/firefox" if browser_name == "firefox" else "/tmp/webrack-browsers/chrome-headless-shell-linux64/chrome-headless-shell"
        binary = os.environ.get("WR_BROWSER_BINARY", os.environ.get("WR_CHROMIUM", default_binary))
        browser = getattr(p, browser_name).launch(executable_path=binary, headless=True, args=[] if browser_name == "firefox" else ["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 1100})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"http://127.0.0.1:{server.server_port}/examples/hardware-evaluator.html")
        page.get_by_role("button", name="Connect simulator", exact=True).click()
        page.locator('.hw-status[data-state="simulated"]').wait_for()
        checks.append("Real module mount and asynchronous manifest negotiation")
        tone = page.get_by_role("slider", name="Tone", exact=True)
        tone.fill("2400")
        tone.dispatch_event("change")
        page.get_by_text("Device parameter acknowledged.", exact=True).wait_for()
        assert tone.input_value() == "2400"
        checks.append("Manifest-generated control acknowledges value 2400")
        page.get_by_role("button", name="Read telemetry", exact=True).click()
        page.wait_for_function("document.querySelector('.hw-telemetry').textContent.includes('deterministic-protocol-fixture')")
        checks.append("Explicit simulation telemetry")
        with page.expect_download() as info:
            page.get_by_role("button", name="Save device state", exact=True).click()
        saved = pathlib.Path(info.value.path()).read_text()
        assert json.loads(saved)["state"]["tone"] == 2400
        tone.fill("900")
        tone.dispatch_event("change")
        page.wait_for_timeout(20)
        page.locator('input[type="file"]').set_input_files({"name":"state.json","mimeType":"application/json","buffer":saved.encode()})
        page.get_by_text("Device state acknowledged.", exact=True).wait_for()
        assert tone.input_value() == "2400"
        checks.append("Device-state JSON download and import round trip")
        page.get_by_role("button", name="Simulate unplug", exact=True).click()
        page.locator('.hw-status[data-state="failed"]').wait_for()
        assert page.get_by_role("button", name="Read telemetry", exact=True).is_disabled()
        page.get_by_role("button", name="Disconnect", exact=True).click()
        page.get_by_role("button", name="Connect simulator", exact=True).click()
        page.locator('.hw-status[data-state="simulated"]').wait_for()
        checks.append("Hot-unplug disables controls; explicit reconnect negotiates again")
        page.get_by_role("button", name="Start silent audio context", exact=True).click()
        page.wait_for_function("document.querySelector('#engine-state').textContent !== 'Starting audio…' && document.querySelector('#engine-state').textContent !== 'Audio closed'")
        audio_context_observation = page.locator('#engine-state').inner_text()
        audio_started = audio_context_observation == 'running · 48000 Hz'
        if audio_started:
            checks.append("Real AudioContext opens at 48000 Hz without hardware access")
        capabilities = page.evaluate("({secureContext:isSecureContext,serial:!!navigator.serial,hid:!!navigator.hid,midi:!!navigator.requestMIDIAccess,capture:!!navigator.mediaDevices?.getUserMedia,output:typeof AudioContext.prototype.setSinkId==='function'})")
        page.get_by_role("button", name="Read telemetry", exact=True).click()
        page.get_by_text("Device telemetry & connection details", exact=True).click()
        page.screenshot(path=str(OUT / f"hardware-evaluator-{browser_name}.png"), full_page=True)
        page.set_viewport_size({"width":640,"height":1000})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        checks.append("640 px layout has no horizontal page overflow")
        page.screenshot(path=str(OUT / f"hardware-evaluator-{browser_name}-mobile.png"), full_page=True)
        assert not errors, errors
        result={"status":"PASS" if audio_started else "PARTIAL","scope":f"Actual {browser_name} DOM and browser AudioContext; deterministic protocol simulation only","browser":browser.version,"checks":checks,"audioContextObservation":audio_context_observation,"pageErrors":errors,"capabilities":capabilities,"physicalSerial":"NOT-RUN","physicalHid":"NOT-RUN","physicalMidi":"NOT-RUN","physicalAudio":"NOT-RUN","audibleListening":"NOT-RUN"}
        (OUT / f"browser-{browser_name}-result.json").write_text(json.dumps(result,indent=2)+"\n")
        print(json.dumps(result,indent=2))
        browser.close()
        if not audio_started:
            raise SystemExit(2)
finally:
    server.shutdown()
    server.server_close()
