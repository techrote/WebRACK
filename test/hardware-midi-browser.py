"""Real rack/AudioWorklet MIDI workflow; explicitly injected MIDI output, no hardware."""
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import traceback
from datetime import datetime, timezone
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("WR_RACK_ROOT", HERE)).resolve()
OUT = HERE / "evidence" / "hardware" / "midi-browser-result.json"
FIXTURE = HERE / "research" / "hardware" / "midi-browser-fixture.js"
BROWSER = os.environ.get("WR_BROWSER_BINARY")  # Otherwise use the installed Playwright Chromium.
SOURCES = ["src/app.js", "src/audio.js", "src/graph.js", "src/dsp/core.js", "src/dsp/worklet.js", "src/hardware/midi.js",
           "src/hardware/panel.js", "src/runtime/midi-device.js", "src/runtime/hardware-rack-panel.js", "style.css"]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
report = {"schema": "webrack-event-only-midi-browser/1", "generatedAt": datetime.now(timezone.utc).isoformat(), "status": "FAIL",
          "scope": "Actual Chromium UI, sample-indexed AudioWorklet sequencer and clock conversion; injected labelled Web MIDI output, no physical transmission or PCM source",
          "sourceCommit": subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip(),
          "sourceTrackedModifications": subprocess.check_output(["git", "-C", str(ROOT), "diff", "--name-only", "HEAD", "--", *SOURCES], text=True).splitlines(),
          "sourceFiles": {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in SOURCES},
          "testSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), "fixtureSha256": hashlib.sha256(FIXTURE.read_bytes()).hexdigest(),
          "checks": [], "pageErrors": [], "physicalMIDI": "NOT-RUN", "physicalAudio": "NOT-RUN", "audibleListening": "NOT-RUN"}
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=BROWSER, headless=True, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        report["browser"] = browser.version
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        page.on("pageerror", lambda error: report["pageErrors"].append(str(error)))
        page.add_init_script(path=str(FIXTURE))
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.wait_for_function("window.__webrackDiagnostics")
        project = page.evaluate("""async()=>{const {makeNode}=await import('/src/graph.js');const seq=makeNode('seq','sequencer');seq.params.gate=.95;seq.pattern=[60,null,null,null,64,null,null,null,67,null,null,null,60,null,null,null];return {version:2,name:'Explicit MIDI browser fixture',tempo:120,steps:Array(16).fill(null),nodes:[seq,makeNode('out','master')],edges:[],automation:[]};}""")
        page.locator("#file").set_input_files({"name": "midi-browser-fixture.json", "mimeType": "application/json", "buffer": json.dumps(project).encode()})
        page.wait_for_function("window.__webrackDiagnostics().project.name==='Explicit MIDI browser fixture'")
        page.evaluate("""async()=>{const {HardwareMidiOutput}=await import('/src/hardware/midi.js'),send=HardwareMidiOutput.prototype.sendNoteAtFrame;HardwareMidiOutput.prototype.sendNoteAtFrame=function(note,velocity,on,options){window.__midiFixture.frames.push({note,velocity,on,frame:options.frame,sampleRate:options.context.sampleRate,contextTime:options.context.currentTime});return send.call(this,note,velocity,on,options);};}""")
        page.locator('[data-drawer="hardware"]').click()
        page.get_by_text("USBaudio synthesizer / standard MIDI", exact=True).click()
        page.get_by_role("button", name="Allow MIDI outputs", exact=True).click()
        assert page.evaluate("window.__midiFixture.accessCalls") == 1
        assert page.evaluate("window.__midiFixture.opens") == 0
        assert page.evaluate("window.__webrackDiagnostics().engine.state") == "closed"
        assert not page.evaluate("window.__webrackDiagnostics().project.nodes.some(n=>n.type==='midi-output')")
        report["checks"].append("Fixture access enumerates the output without starting audio or creating a live rack device")

        page.get_by_label("Physical synthesizer MIDI output", exact=True).select_option("explicit-midi-fixture")
        page.get_by_role("button", name="Use MIDI output", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().engine.bindings.some(item=>item.id==='midi_out'&&item.binding?.state==='active'&&item.binding.kind==='events')")
        connected = page.evaluate("window.__webrackDiagnostics()")
        node = next(item for item in connected["project"]["nodes"] if item["id"] == "midi_out")
        assert node["backend"] == "web-midi" and node["ports"]["outputs"] == []
        assert node["ports"]["inputs"][0]["kind"] == "midi"
        assert any(edge["from"] == "seq" and edge["to"] == "midi_out" and edge["kind"] == "midi" for edge in connected["project"]["edges"])
        assert page.evaluate("window.__midiFixture.pcmSources") == 0
        assert page.evaluate("window.__midiFixture.worklets.every(node=>node.numberOfInputs===0&&node.externalInputs.length===0)")
        assert page.evaluate("window.__midiFixture.worklets.some(node=>node.externalEventIds.includes('midi_out'))")
        assert page.evaluate("window.__midiFixture.masterPeak()") == 0
        report["checks"].append("Use MIDI output creates a persistent notes-only device and an actual event binding with zero PCM inputs")

        page.locator("#close-drawer").click()
        page.locator("#track").select_option("midi_out")
        page.locator("#track").evaluate("element=>element.blur()")
        page.keyboard.down("a")
        page.wait_for_function("window.__midiFixture.history.some(event=>event.bytes[0]===0x90&&event.bytes[1]===48)")
        page.keyboard.up("a")
        page.wait_for_function("window.__midiFixture.history.some(event=>event.bytes[0]===0x80&&event.bytes[1]===48)")
        report["checks"].append("The common computer keyboard sends channel-1 note-on and note-off to the selected MIDI rack device")

        page.keyboard.down("a")
        page.locator("#play").click()
        page.wait_for_function("window.__midiFixture.queue.some(event=>event.bytes[0]===0x80&&event.bytes[1]===60&&event.timestamp>performance.now()+10)")
        before_panic = page.evaluate("window.__midiFixture.clears")
        page.locator("#panic").click()
        page.wait_for_function("before=>window.__midiFixture.clears>before", arg=before_panic)
        assert page.evaluate("window.__midiFixture.flush().active") == []
        assert page.evaluate("window.__midiFixture.queue.length") == 0
        page.keyboard.up("a")
        page.locator("#play").click()
        page.wait_for_function("!window.__webrackDiagnostics().playing")
        report["checks"].append("Actual PULSE events carry future release timestamps; Panic clears queued releases and held notes")

        module = page.locator('.module[data-node-id="midi_out"]')
        module.get_by_role("button", name=re.compile("^Enable ")).click()
        page.wait_for_function("window.__webrackDiagnostics().project.nodes.find(n=>n.id==='midi_out').enabled===false")
        before_muted = page.evaluate("window.__midiFixture.history.length")
        page.keyboard.press("a")
        page.wait_for_timeout(40)
        assert not page.evaluate("index=>window.__midiFixture.history.slice(index).some(event=>event.bytes[0]===0x90)", before_muted)
        module.get_by_role("button", name=re.compile("^Enable ")).click()
        page.wait_for_function("window.__webrackDiagnostics().engine.bindings.some(item=>item.id==='midi_out'&&item.binding?.state==='active')")
        report["checks"].append("Muting the retained MIDI device suppresses live Note On without deleting its description")

        page.keyboard.down("a")
        page.wait_for_function("window.__midiFixture.frames.filter(event=>event.on&&event.note===48).length>=3")
        opens = page.evaluate("window.__midiFixture.opens")
        page.evaluate("window.__midiFixture.unplug()")
        page.wait_for_function("window.__midiFixture.port.connection==='closed'&&window.__webrackDiagnostics().engine.bindings.find(item=>item.id==='midi_out')?.binding===null")
        assert page.evaluate("window.__midiFixture.queue.length") == 0
        assert page.evaluate("window.__webrackDiagnostics().engine.state") == "running"
        page.evaluate("window.__midiFixture.replug()")
        page.wait_for_timeout(60)
        assert page.evaluate("window.__midiFixture.opens") == opens
        assert page.evaluate("window.__webrackDiagnostics().engine.bindings.find(item=>item.id==='midi_out').binding") is None
        report["checks"].append("Injected unplug closes the pending output and live binding; replug alone cannot reopen or reactivate it")

        page.locator('[data-drawer="hardware"]').click()
        page.get_by_role("button", name="Use MIDI output", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().engine.bindings.some(item=>item.id==='midi_out'&&item.binding?.state==='active')")
        assert page.evaluate("window.__midiFixture.opens") == opens + 1
        assert page.evaluate("window.__midiFixture.accessCalls") == 1
        page.locator("#close-drawer").click()
        page.locator("#track").select_option("midi_out")
        key = page.locator('[data-key-note="48"]')
        key.scroll_into_view_if_needed()
        box = key.bounding_box()
        # The fixed status footer can cover a key's lower area at this viewport.
        # Target the visible key surface and prove it receives the real pointer.
        x, y = box["x"] + box["width"] / 2, box["y"] + min(8, box["height"] / 4)
        report["pointerTarget"] = page.evaluate("point=>{const element=document.elementFromPoint(point.x,point.y);return {...point,tag:element?.tagName,note:element?.closest('[data-key-note]')?.dataset.keyNote};}", {"x": x, "y": y})
        assert report["pointerTarget"]["note"] == "48"
        page.mouse.move(x, y)
        page.mouse.down()
        try:
            page.wait_for_function("window.__midiFixture.frames.filter(event=>event.on&&event.note===48).length>=4", timeout=3000)
        except Exception:
            report["pointerFailure"] = page.evaluate("({frames:window.__midiFixture.frames,messages:window.__midiFixture.history,diagnostics:window.__webrackDiagnostics(),key:document.querySelector('[data-key-note=\"48\"]').outerHTML,status:document.getElementById('status')?.innerText})")
            page.screenshot(path=str(OUT.parent / "midi-browser-pointer-failure.png"), full_page=True)
            raise
        before_old_release = page.evaluate("window.__midiFixture.history.length")
        page.keyboard.up("a")
        page.wait_for_timeout(30)
        assert not page.evaluate("index=>window.__midiFixture.history.slice(index).some(event=>event.bytes[0]===0x80&&event.bytes[1]===48)", before_old_release)
        page.mouse.up()
        page.wait_for_function("index=>window.__midiFixture.history.slice(index).some(event=>event.bytes[0]===0x80&&event.bytes[1]===48)", arg=before_old_release)
        report["checks"].append("Explicit reopen reuses the saved MIDI node; a stale held-key release cannot stop the newer binding's note")

        page.locator('[data-drawer="hardware"]').click()
        page.get_by_text("MIDI timing & ownership", exact=True).click()
        page.get_by_role("button", name="Read MIDI timing", exact=True).click()
        timing = page.locator("#hardware-panel details").filter(has=page.locator("summary", has_text="MIDI timing & ownership")).last.locator("pre")
        report["adapterDiagnostics"] = json.loads(timing.inner_text())
        assert report["adapterDiagnostics"]["physicalLatencyMs"] is None
        assert report["adapterDiagnostics"]["audioConnected"] is False
        assert report["adapterDiagnostics"]["stats"]["timestampMode"] in ["output-timestamp", "current-time-estimate"]
        page.locator("#close-drawer").click()
        page.screenshot(path=str(OUT.parent / "midi-workstation-chromium.png"), full_page=True)
        report["checks"].append("Timing diagnostics expose the actual mapping mode and keep physical response latency explicitly unknown")

        with page.expect_download() as pending:
            page.locator("#save").click()
        exported = Path(pending.value.path()).read_bytes()
        saved_node = next(item for item in json.loads(exported)["nodes"] if item["id"] == "midi_out")
        assert saved_node["state"]["requiresExplicitSelection"] is True
        assert saved_node["state"]["output"]["id"] == "explicit-midi-fixture"
        report["exportSha256"] = hashlib.sha256(exported).hexdigest()
        page.locator("#stop").click()
        page.wait_for_function("window.__webrackDiagnostics().engine.state==='closed'&&window.__midiFixture.port.connection==='closed'")
        assert page.evaluate("window.__midiFixture.queue.length") == 0
        report["observations"] = page.evaluate("""(()=>{const f=window.__midiFixture;return {accessCalls:f.accessCalls,permissionOptions:f.permissions,opens:f.opens,closes:f.closes,clears:f.clears,pcmSources:f.pcmSources,worklets:f.worklets,frames:f.frames,messages:f.history,physicalCalls:f.physicalCalls};})()""")
        assert all(value == 0 for value in report["observations"]["physicalCalls"].values())
        assert all(event["timestamp"] <= event["sentAt"] + 1000.1 for event in report["observations"]["messages"])
        assert all(event["bytes"][0] in [0x80, 0x90] for event in report["observations"]["messages"])
        assert any(event["timestamp"] > event["sentAt"] + 10 for event in report["observations"]["messages"])
        report["checks"].append("Export retains the selected identity without permission handles; Stop clears scheduled MIDI and closes the output")

        page.wait_for_function("JSON.parse(localStorage.getItem('webrack-project-v2'))?.nodes?.some(node=>node.id==='midi_out')")
        page.reload()
        page.wait_for_function("window.__webrackDiagnostics")
        assert page.evaluate("window.__webrackDiagnostics().engine.state") == "closed"
        assert page.evaluate("window.__webrackDiagnostics().project.nodes.some(node=>node.id==='midi_out'&&node.backend==='web-midi')")
        assert page.evaluate("window.__midiFixture.accessCalls") == 0
        assert page.evaluate("window.__midiFixture.opens") == 0
        assert page.evaluate("window.__midiFixture.contexts.length") == 0
        assert not report["pageErrors"]
        report["checks"].append("Reload retains the unavailable MIDI descriptor without requesting permission, opening a port or starting audio")
        report["status"] = "PASS"
        browser.close()
except Exception as error:
    report["error"] = str(error)
    report["errorType"] = type(error).__name__
    report["traceback"] = traceback.format_exc()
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
