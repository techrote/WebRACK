"""Exercise actual workstation capture/send UI with generated browser audio.

The capture fixture replaces getUserMedia and never opens an input device. The
send observation adds only a zero-gain analyser branch, not an OS output sink.
"""
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import subprocess
import threading
import traceback
from datetime import datetime, timezone
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("WR_RACK_ROOT", HERE)).resolve()
OUT = HERE / "evidence" / "hardware" / "audio-ui-browser-result.json"
BROWSER = os.environ.get("WR_BROWSER_BINARY", "/tmp/webrack-browsers/chrome-headless-shell-linux64/chrome-headless-shell")
SOURCES = ["src/app.js", "src/audio.js", "src/graph.js", "src/dsp/core.js", "src/dsp/worklet.js", "src/runtime/hardware-rack-panel.js", "src/runtime/send-routing.js", "src/hardware/audio-devices.js", "src/hardware/panel.js"]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
report = {
    "schema": "webrack-hardware-audio-ui/1", "generatedAt": datetime.now(timezone.utc).isoformat(), "status": "FAIL",
    "scope": "Generated capture through actual common rack UI and AudioWorklet; native send tap observed without opening an OS audio endpoint",
    "sourceCommit": subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip(),
    "sourceTrackedModifications": subprocess.check_output(["git", "-C", str(ROOT), "diff", "--name-only", "HEAD", "--", *SOURCES], text=True).splitlines(),
    "sourceFiles": {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in SOURCES},
    "testSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    "checks": [], "measurements": {}, "pageErrors": [],
    "physicalInput": "NOT-RUN", "physicalOutput": "NOT-RUN", "audibleListening": "NOT-RUN",
}
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=BROWSER, headless=True, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        report["browser"] = browser.version
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        page.on("pageerror", lambda error: report["pageErrors"].append(str(error)))
        page.add_init_script("""
          const NativeContext=window.AudioContext;
          window.__generatedCaptureFixtures=[];
          window.__physicalPermissionCalls={serial:0,hid:0,midi:0,capture:0,output:0};
          window.AudioContext=class extends NativeContext {
            constructor(options){
              super(options);window.__hardwareFixtureContext=this;
              const create=this.createAnalyser.bind(this);
              this.createAnalyser=()=>{const analyser=create();if(!window.__hardwareMasterAnalyser||window.__hardwareMasterAnalyser.context!==this)window.__hardwareMasterAnalyser=analyser;return analyser;};
            }
          };
          Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async constraints=>{
            const context=window.__hardwareFixtureContext;if(!context||context.state!=='running')throw Error('Start the fixture rack first');
            const oscillator=context.createOscillator(),gain=context.createGain(),destination=context.createMediaStreamDestination();
            oscillator.frequency.value=440;gain.gain.value=.1;oscillator.connect(gain).connect(destination);oscillator.start();
            const track=destination.stream.getAudioTracks()[0];
            Object.defineProperty(track,'label',{configurable:true,get:()=> 'GENERATED TEST STREAM / NOT HARDWARE'});
            window.__generatedCaptureFixtures.push({context,oscillator,gain,destination,track,constraints});return destination.stream;
          }});
          Object.defineProperty(navigator.mediaDevices,'enumerateDevices',{configurable:true,value:async()=>[
            {kind:'audioinput',deviceId:'generated-fixture',groupId:'generated',label:'GENERATED TEST STREAM / NOT HARDWARE'}
          ]});
          for(const [owner,key,name] of [[navigator.serial,'requestPort','serial'],[navigator.hid,'requestDevice','hid'],[navigator,'requestMIDIAccess','midi'],[navigator.mediaDevices,'selectAudioOutput','output']])
            if(owner&&typeof owner[key]==='function')Object.defineProperty(owner,key,{configurable:true,value:()=>{window.__physicalPermissionCalls[name]++;throw Error('Physical permission forbidden in generated audio test');}});
          window.__measureHardwareFixture=which=>{
            const analyser=which==='send'?window.__hardwareSendAnalyser:window.__hardwareMasterAnalyser;if(!analyser)return {rms:0,peak:0};
            const data=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(data);let power=0,peak=0;
            for(const sample of data){power+=sample*sample;peak=Math.max(peak,Math.abs(sample));}return {rms:Math.sqrt(power/data.length),peak};
          };
        """)
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.wait_for_function("window.__webrackDiagnostics")
        empty = page.evaluate("""async()=>{const {makeNode}=await import('/src/graph.js');return {version:2,name:'Generated capture UI fixture',tempo:120,steps:Array(16).fill(null),nodes:[makeNode('out','master')],edges:[],automation:[]};}""")
        page.locator("#file").set_input_files({"name": "generated-capture-fixture.json", "mimeType": "application/json", "buffer": json.dumps(empty).encode()})
        page.wait_for_function("window.__webrackDiagnostics().project.nodes.length===1")
        page.locator("#play").click()
        page.wait_for_function("window.__webrackDiagnostics().engine.state==='running'&&window.__webrackDiagnostics().engine.mode==='AudioWorklet'")
        report["measurements"]["emptyMaster"] = page.evaluate("window.__measureHardwareFixture('master')")
        assert report["measurements"]["emptyMaster"]["peak"] < 1e-7
        report["checks"].append("An actual master-only AudioWorklet graph starts silent")

        page.locator('[data-drawer="hardware"]').click()
        page.get_by_role("button", name="Open input", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().engine.bindings.some(item=>item.id==='audio_return'&&item.binding?.state==='active')")
        captured = page.evaluate("window.__webrackDiagnostics().project")
        return_node = next(node for node in captured["nodes"] if node["id"] == "audio_return")
        assert return_node["params"]["level"] == 0
        assert "GENERATED" in json.dumps(return_node)
        assert any(edge["from"] == "audio_return" and edge["to"] == "out" for edge in captured["edges"])
        report["measurements"]["captureMuted"] = page.evaluate("window.__measureHardwareFixture('master')")
        assert report["measurements"]["captureMuted"]["peak"] < 1e-7
        input_details = page.locator("#hardware-panel details").filter(has_text="Actual input settings")
        input_details.locator("summary").click()
        page.get_by_role("button", name="Read input settings", exact=True).click()
        report["inputSettings"] = json.loads(input_details.locator("pre").inner_text())
        assert report["inputSettings"]["active"] is True and report["inputSettings"]["route"] == "shared rack"
        actual = page.evaluate("window.__generatedCaptureFixtures.at(-1).track.getSettings()")
        for name in ["sampleRate", "channelCount", "echoCancellation", "noiseSuppression", "autoGainControl"]:
            assert report["inputSettings"]["actual"][name] == actual.get(name, "not reported")
        report["checks"].append("Open input preserves a labelled, muted return and visible cable; the diagnostic reports actual track settings without inferring missing flags")

        page.locator("#close-drawer").click()
        front = page.locator('input[data-node="audio_return"][data-param="level"]')
        front.focus()
        front.press("End")
        page.wait_for_function("window.__webrackDiagnostics().project.nodes.find(n=>n.id==='audio_return').params.level===.5")
        page.wait_for_function("window.__measureHardwareFixture('master').rms>.001")
        report["measurements"]["captureRaised"] = page.evaluate("window.__measureHardwareFixture('master')")
        page.locator('[data-drawer="hardware"]').click()
        assert float(page.get_by_role("slider", name="Input monitor gain", exact=True).input_value()) == .5
        page.locator("#close-drawer").click()
        report["checks"].append("The common front-rack gain reaches generated PCM and acknowledges the same value in the hardware drawer")

        page.locator('[data-view="rear"]').click()
        page.get_by_role("button", name="Select cable audio_return to out", exact=True).wait_for(state="visible")
        assert page.get_by_role("button", name="Select cable audio_return to out", exact=True).count() == 1
        page.get_by_label("Select cable", exact=True).select_option("0")
        page.get_by_role("button", name="Remove cable", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().project.edges.length===0")
        page.wait_for_function("window.__measureHardwareFixture('master').peak<1e-6")
        report["measurements"]["captureUnpatched"] = page.evaluate("window.__measureHardwareFixture('master')")
        report["checks"].append("Removing the visible rear return cable silences the actual shared master")

        page.locator("#stop").click()
        page.wait_for_function("window.__webrackDiagnostics().engine.state==='closed'&&window.__generatedCaptureFixtures.every(fixture=>fixture.track.readyState==='ended')")
        page.locator('[data-drawer="hardware"]').click()
        page.get_by_role("button", name="Read input settings", exact=True).click()
        released_settings = json.loads(input_details.locator("pre").inner_text())
        assert released_settings["active"] is False and released_settings["actual"] is None
        page.locator("#close-drawer").click()
        report["checks"].append("Stop closes the rack and releases every generated input track")

        page.evaluate("""async()=>{
          const {RackAudio}=await import('/src/audio.js'),set=RackAudio.prototype.setSendTap;
          RackAudio.prototype.setSendTap=async function(...args){
            const result=await set.apply(this,args);
            if(result&&window.__observedSendTap!==result){
              window.__observedSendTap=result;const analyser=this.ctx.createAnalyser(),mute=this.ctx.createGain();mute.gain.value=0;
              result.connect(analyser).connect(mute).connect(this.ctx.destination);window.__hardwareSendAnalyser=analyser;
            }
            return result;
          };
        }""")
        page.locator("#factory").select_option("copper")
        page.locator("#load-factory").click()
        page.wait_for_function("window.__webrackDiagnostics().project.name==='Copper at midnight'")
        page.locator("#play").click()
        page.wait_for_function("window.__webrackDiagnostics().engine.state==='running'")
        page.get_by_role("button", name="Add SPECTRA Resonant low-pass", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().project.nodes.some(n=>n.id==='filter1')")
        page.locator('[data-drawer="hardware"]').click()
        page.get_by_label("Rack send source", exact=True).select_option("s1")
        page.get_by_role("button", name="Set send source", exact=True).click()
        page.wait_for_function("window.__hardwareSendAnalyser&&window.__measureHardwareFixture('send').rms>1e-6")
        report["measurements"]["factorySend"] = page.evaluate("window.__measureHardwareFixture('send')")
        assert page.evaluate("window.__webrackDiagnostics().project.nodes.find(n=>n.id==='hardware_send').params.level") == 0
        report["checks"].append("Selecting a factory tap creates a preserved hardware send with output gain zero, without opening an OS endpoint")
        page.locator("#close-drawer").click()

        def choose_send_cable():
            index = page.evaluate("window.__webrackDiagnostics().project.edges.findIndex(edge=>edge.to==='hardware_send')")
            assert index >= 0
            page.get_by_label("Select cable", exact=True).select_option(str(index))

        choose_send_cable()
        page.get_by_label("Patch source", exact=True).select_option("filter1|out|audio")
        page.get_by_label("Patch destination", exact=True).select_option("hardware_send|in")
        page.get_by_role("button", name="Reroute", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().project.edges.some(edge=>edge.from==='filter1'&&edge.to==='hardware_send')")
        page.wait_for_function("window.__measureHardwareFixture('send').peak<1e-6")
        page.wait_for_function("window.__measureHardwareFixture('master').rms>1e-5")
        report["measurements"]["masterWhileSendSilent"] = page.evaluate("window.__measureHardwareFixture('master')")
        report["measurements"]["rewiredSilentSend"] = page.evaluate("window.__measureHardwareFixture('send')")
        report["checks"].append("Rerouting the visible send cable to an unconnected filter silences that tap while the factory master continues")

        choose_send_cable()
        page.get_by_label("Patch source", exact=True).select_option("s1|out|audio")
        page.get_by_label("Patch destination", exact=True).select_option("hardware_send|in")
        page.get_by_role("button", name="Reroute", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().project.edges.some(edge=>edge.from==='s1'&&edge.to==='hardware_send')")
        page.wait_for_function("window.__measureHardwareFixture('send').rms>1e-6")
        choose_send_cable()
        page.get_by_role("button", name="Remove cable", exact=True).click()
        page.wait_for_function("!window.__webrackDiagnostics().project.edges.some(edge=>edge.to==='hardware_send')")
        page.wait_for_function("window.__measureHardwareFixture('send').peak<1e-6")
        report["measurements"]["removedSend"] = page.evaluate("window.__measureHardwareFixture('send')")
        report["checks"].append("Repatching restores the send; deleting its cable mutes it with no fallback source")

        page.locator('[data-drawer="hardware"]').click()
        page.get_by_role("button", name="Open input", exact=True).click()
        page.wait_for_function("window.__webrackDiagnostics().engine.bindings.some(item=>item.id==='audio_return'&&item.binding?.state==='active')")
        assert "audio_return" not in page.get_by_label("Rack send source", exact=True).locator("option").evaluate_all("options=>options.map(option=>option.value)")
        page.locator("#close-drawer").click()
        page.get_by_label("Select cable", exact=True).select_option("-1")
        page.get_by_label("Patch source", exact=True).select_option("audio_return|out|audio")
        page.get_by_label("Patch destination", exact=True).select_option("hardware_send|in")
        page.get_by_role("button", name="Connect", exact=True).click()
        page.wait_for_function("document.querySelector('#status').textContent.includes('physical audio return')")
        assert not page.evaluate("window.__webrackDiagnostics().project.edges.some(edge=>edge.from==='audio_return'&&edge.to==='hardware_send')")
        report["checks"].append("The send chooser excludes physical returns and the generic patch editor rejects a return-to-send loop")

        page.locator("#stop").click()
        page.wait_for_function("window.__webrackDiagnostics().engine.state==='closed'&&window.__generatedCaptureFixtures.every(fixture=>fixture.track.readyState==='ended')")
        report["generatedCaptureCount"] = page.evaluate("window.__generatedCaptureFixtures.length")
        report["permissionCalls"] = page.evaluate("window.__physicalPermissionCalls")
        assert report["generatedCaptureCount"] == 2
        assert all(count == 0 for count in report["permissionCalls"].values())
        assert not report["pageErrors"]
        report["checks"].append("All ten UI audio scenarios finish with released tracks, no physical permission calls and no page errors")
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
