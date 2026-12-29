"""Qualify manifest-driven hardware controls in the cumulative workstation UI.

Uses the deterministic control simulator only. No audio or physical permission
is requested; firmware, USB and acoustic operation remain untested here.
"""
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import subprocess
import threading
from datetime import datetime, timezone
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("WR_RACK_ROOT", HERE)).resolve()
OUT = HERE / "evidence" / "hardware" / "workstation-browser-result.json"
BROWSER = os.environ.get("WR_BROWSER_BINARY", "/tmp/webrack-browsers/chrome-headless-shell-linux64/chrome-headless-shell")
SOURCES = ["src/app.js", "src/graph.js", "src/runtime/hardware-rack-panel.js", "src/hardware/panel.js", "src/hardware/controller.js", "src/hardware/audio-devices.js"]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
report = {
    "schema": "webrack-hardware-workstation-browser/1", "generatedAt": datetime.now(timezone.utc).isoformat(), "status": "FAIL",
    "scope": "Actual Chromium DOM with deterministic control simulator; no physical device, audio rendering or acoustic qualification",
    "sourceCommit": subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip(),
    "sourceTrackedModifications": subprocess.check_output(["git", "-C", str(ROOT), "diff", "--name-only", "HEAD", "--", *SOURCES], text=True).splitlines(),
    "sourceFiles": {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in SOURCES},
    "testSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    "checks": [], "pageErrors": [], "physicalHardware": "NOT-RUN",
}
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=BROWSER, headless=True, args=["--no-sandbox"])
        report["browser"] = browser.version
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        page.on("pageerror", lambda error: report["pageErrors"].append(str(error)))
        page.add_init_script("""window.__hardwarePermissionCalls={serial:0,hid:0,midi:0,capture:0};
          for(const [owner,key,name] of [[navigator.serial,'requestPort','serial'],[navigator.hid,'requestDevice','hid'],[navigator,'requestMIDIAccess','midi'],[navigator.mediaDevices,'getUserMedia','capture']])
            if(owner&&typeof owner[key]==='function')Object.defineProperty(owner,key,{configurable:true,value:()=>{window.__hardwarePermissionCalls[name]++;throw Error('Physical permission forbidden in this simulator test');}});
        """)
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.wait_for_function("window.__webrackDiagnostics")
        page.locator('[data-drawer="hardware"]').click()
        page.get_by_role("button", name="Connect simulator", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().project.nodes.some(n=>n.type==='hardware'&&n.backend==='simulated-hardware')")
        device_id = page.evaluate("window.__webrackDiagnostics().project.nodes.find(n=>n.type==='hardware').id")
        report["checks"].append("Connecting the simulator creates a preserved hardware rack node with an explicit simulated backend")

        page.get_by_role("slider", name="Tone", exact=True).evaluate("input=>{input.value=2400;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));}")
        page.wait_for_function("window.__webrackDiagnostics().hardware.parameters.tone===2400")
        page.locator("#close-drawer").click()
        front = page.locator(f'input[data-node="{device_id}"][data-param="tone"]')
        assert float(front.input_value()) == 2400
        report["checks"].append("Acknowledged drawer controls update the common front-rack control")

        front.focus()
        front.press("ArrowRight")
        page.wait_for_function("window.__webrackDiagnostics().hardware.parameters.tone===2410")
        assert float(front.input_value()) == 2410
        report["checks"].append("Keyboard editing in the front rack reaches the acknowledged hardware parameter")

        dial = front.locator("..").locator(".dial")
        dial.scroll_into_view_if_needed()
        box = dial.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x, y - 32, steps=4)
        desired = page.evaluate("window.__webrackDiagnostics().project.nodes.find(n=>n.type==='hardware').params.tone")
        assert desired != 2410
        prior_requests = page.evaluate("window.__webrackDiagnostics().hardware.telemetry?.requests||0")
        page.locator("#hardware-panel button").filter(has_text="Read telemetry").evaluate("button=>button.click()")
        page.wait_for_function("prior=>(window.__webrackDiagnostics().hardware.telemetry?.requests||0)>prior", arg=prior_requests)
        assert page.evaluate("window.__webrackDiagnostics().project.nodes.find(n=>n.type==='hardware').params.tone") == desired
        page.mouse.up()
        page.wait_for_function("value=>window.__webrackDiagnostics().hardware.parameters.tone===value", arg=desired)
        assert float(front.input_value()) == desired
        report["acknowledgedToneHz"] = desired
        report["checks"].append("Telemetry readback during pointer editing cannot overwrite the active knob; release commits the selected value")

        with page.expect_download() as pending:
            page.locator("#save").click()
        exported = Path(pending.value.path()).read_bytes()
        saved = json.loads(exported)
        saved_device = next(node for node in saved["nodes"] if node["id"] == device_id)
        assert saved_device["params"]["tone"] == desired
        assert saved_device["state"]["manifest"]["deviceId"] == "simulated_s3_001"
        report["exportSha256"] = hashlib.sha256(exported).hexdigest()
        report["checks"].append("Project export preserves acknowledged parameters and the hardware identity manifest")

        page.locator('[data-drawer="hardware"]').click()
        page.get_by_role("button", name="Simulate unplug", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().hardware.status==='failed'")
        unplugged = page.evaluate("window.__webrackDiagnostics().project.nodes.find(n=>n.type==='hardware')")
        assert unplugged["params"]["tone"] == desired and unplugged["state"]["lastObservedStatus"] == "failed"
        report["checks"].append("Simulated unplug records failure while preserving the rack node and its controls")

        page.get_by_role("button", name="Disconnect", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().hardware.status==='disconnected'")
        page.locator("#close-drawer").click()
        page.locator("#file").set_input_files({"name": "hardware-roundtrip.json", "mimeType": "application/json", "buffer": exported})
        page.wait_for_function("expected=>window.__webrackDiagnostics().project.nodes.some(n=>n.type==='hardware'&&n.params.tone===expected&&n.state.lastObservedStatus==='simulated')", arg=desired)
        page.wait_for_function("expected=>JSON.parse(localStorage.getItem('webrack-project-v2'))?.nodes?.some(n=>n.type==='hardware'&&n.params.tone===expected&&n.state.lastObservedStatus==='simulated')", arg=desired)
        assert page.evaluate("window.__webrackDiagnostics().hardware.status") == "disconnected"
        report["checks"].append("Import restores portable hardware state without reconnecting or changing the actual disconnected session")

        prior_permission_calls = page.evaluate("window.__hardwarePermissionCalls")
        page.reload()
        page.wait_for_function("window.__webrackDiagnostics")
        restored = page.evaluate("window.__webrackDiagnostics()")
        assert next(node for node in restored["project"]["nodes"] if node["id"] == device_id)["params"]["tone"] == desired
        assert restored["hardware"] is None and restored["engine"]["state"] == "closed"
        report["checks"].append("Reload recovers the project while the optional hardware backend and audio remain inactive")
        after_permission_calls = page.evaluate("window.__hardwarePermissionCalls")
        report["permissionCalls"] = {name: count + after_permission_calls[name] for name, count in prior_permission_calls.items()}
        assert all(count == 0 for count in report["permissionCalls"].values())
        assert not report["pageErrors"]
        report["checks"].append("All nine simulator UI scenarios complete without physical permission calls or page errors")
        report["status"] = "PASS"
        browser.close()
except Exception as error:
    report["error"] = str(error)
finally:
    server.shutdown()
    report["sourceChangedDuringRun"] = [name for name, digest in report["sourceFiles"].items() if hashlib.sha256((ROOT / name).read_bytes()).hexdigest() != digest]
    if report["sourceChangedDuringRun"]:
        report["status"] = "FAIL"
        report["error"] = "Selected source changed during browser execution; repeat on a stable checkpoint"
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report, indent=2))
raise SystemExit(0 if report["status"] == "PASS" else 1)
