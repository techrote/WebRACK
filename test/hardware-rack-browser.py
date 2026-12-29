"""Exercise generated MediaStream capture through the actual rack AudioWorklet.

No physical audio input, chooser, MIDI, Serial or HID device is opened. Requires
the cumulative rack source plus Playwright Python and an installed Chromium.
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
BROWSER = os.environ.get("WR_BROWSER_BINARY", "/tmp/webrack-browsers/chrome-headless-shell-linux64/chrome-headless-shell")
OUT = HERE / "evidence" / "hardware" / "rack-audio-browser-result.json"
SOURCES = ["src/audio.js", "src/graph.js", "src/dsp/core.js", "src/dsp/worklet.js", "src/hardware/audio-devices.js", "src/runtime/external-devices.js"]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
report = {
    "schema": "webrack-hardware-rack-browser/1",
    "generatedAt": datetime.now(timezone.utc).isoformat(),
    "status": "FAIL",
    "scope": "Generated MediaStream through actual browser adapter, asynchronous rack attachment and AudioWorklet; no physical audio or listening claim",
    "sourceCommit": subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip(),
    "sourceTrackedModifications": subprocess.check_output(["git", "-C", str(ROOT), "diff", "--name-only", "HEAD", "--", *SOURCES], text=True).splitlines(),
    "sourceFiles": {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in SOURCES},
    "testSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    "pageErrors": [],
    "physicalHardware": "NOT-RUN",
    "audibleListening": "NOT-RUN",
}
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=BROWSER, headless=True, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        report["browser"] = browser.version
        page = browser.new_page()
        page.on("pageerror", lambda error: report["pageErrors"].append(str(error)))
        page.goto(f"http://127.0.0.1:{server.server_port}/examples/hardware-evaluator.html")
        report["result"] = page.evaluate("""async () => {
          const {RackAudio} = await import('/src/audio.js');
          const {makeNode, cable} = await import('/src/graph.js');
          const {audioInputRackNode} = await import('/src/runtime/external-devices.js');
          const {BrowserAudioDevices} = await import('/src/hardware/audio-devices.js');
          const checks=[], measurements={}, events=[], faults=[];
          const require=(condition,message)=>{if(!condition)throw Error(message);checks.push(message);};
          const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
          const input=audioInputRackNode({id:'fixture_input',name:'Generated MediaStream fixture'});
          const filter=makeNode('filter','filter'), master=makeNode('out','master');
          filter.params.cutoff=1200; filter.params.q=.7; master.params.level=.5;
          const project={version:2,name:'Capture boundary fixture',tempo:120,steps:Array(16).fill(null),nodes:[input,filter,master],edges:[cable(input.id,filter.id),cable(filter.id,master.id)],automation:[]};
          const engine=new RackAudio(project); engine.onError=message=>faults.push(message);
          await engine.start({transport:false}); const context=engine.ctx;
          require(context.sampleRate===48000&&engine.mode==='AudioWorklet','Actual 48 kHz AudioWorklet engine starts');
          const oscillator=context.createOscillator(), gain=context.createGain(), generated=context.createMediaStreamDestination();
          oscillator.frequency.value=440; gain.gain.value=.25; oscillator.connect(gain).connect(generated); oscillator.start();
          let route, activeCapture=null;
          route=new BrowserAudioDevices({getAudioContext:()=>engine.ctx,
            mediaDevices:{getUserMedia:async()=>generated.stream},
            onChange:data=>events.push({kind:'status',status:data.status}),
            onAudioSource:async({source,captureId})=>{
              events.push({kind:source?'attach':'detach',captureId});
              if(source===null){if(activeCapture===captureId){activeCapture=null;await engine.detachExternal(input.id,{dispose:false});}return true;}
              activeCapture=captureId;
              await engine.attachExternal(input.id,source,{state:'active',dispose:()=>route.disconnect()});
              return true;
            }});
          const measure=()=>{const samples=new Float32Array(engine.analyser.fftSize);engine.analyser.getFloatTimeDomainData(samples);let power=0,peak=0;for(const sample of samples){power+=sample*sample;peak=Math.max(peak,Math.abs(sample));}return {rms:Math.sqrt(power/samples.length),peak};};
          try {
            await route.capture('deterministic-generated-stream'); await wait(180);
            measurements.muted=measure();
            require(route.routedExternally&&measurements.muted.peak<1e-6,'Awaited graph attachment starts with muted capture');
            route.monitorLevel(.2); await wait(300); measurements.connected=measure();
            require(measurements.connected.rms>.001&&Number.isFinite(measurements.connected.rms),'Generated PCM reaches the native filter and rack master');
            await engine.replaceProject({...project,edges:[cable(filter.id,master.id)]}); await wait(200); measurements.unpatched=measure();
            require(measurements.unpatched.peak<1e-5,'Removing the actual input cable silences the rack return');
            await engine.replaceProject(project); await wait(200); measurements.repatched=measure();
            require(measurements.repatched.rms>.001,'Repatching restores captured audio after graph replacement');
            await engine.stop(); await wait(40);
            require(context.state==='closed'&&route.stream===null&&generated.stream.getTracks().every(track=>track.readyState==='ended')&&engine.external.size===0,'Rack Stop closes context, stops owned capture tracks and clears external bindings');
            require(faults.length===0,'No processor or rack lifecycle faults occurred');
          } finally {route.destroy();try{oscillator.stop();}catch{}await engine.stop();}
          return {checks,measurements,events,faults,sampleRate:context.sampleRate,crossOriginIsolated,route:'generated stereo stream → zero-start monitor → async attachExternal → native filter → master'};
        }""")
        if report["pageErrors"]:
            raise RuntimeError("Browser page errors occurred")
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
