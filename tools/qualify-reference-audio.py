#!/usr/bin/env python3
"""Actual Chromium reference controls and output-monitor qualification.
No physical output, listening, latency or xrun result is inferred.
"""
import argparse
import datetime
import functools
import hashlib
import json
import subprocess
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--executable', required=True)
    parser.add_argument('--output', default='evidence/rack/reference-controls.json')
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    report = {'evaluatedAtUTC': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'sourceCommit': subprocess.check_output(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True).strip(),
              'sourceFilesSha256': {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in ['src/audio.js','src/visualizer.js','src/graph.js','src/dsp/core.js']},
              'pageErrors': [], 'scope': 'Actual browser reference audio and analyser; no physical output qualification', 'passed': False}
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=args.executable, headless=True, args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
            report['browserVersion'] = browser.version
            page = browser.new_page()
            page.on('pageerror', lambda error: report['pageErrors'].append(str(error)))
            page.goto(f'http://127.0.0.1:{server.server_port}')
            report['results'] = page.evaluate('''async () => {
              const {RackAudio} = await import('./src/audio.js');
              const {OutputMonitor} = await import('./src/visualizer.js');
              const {defaultProject,makeNode,cable,catalog} = await import('./src/graph.js');
              const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
              const p=defaultProject(),engine=new RackAudio(p),errors=[];engine.onError=message=>errors.push(message);
              await engine.start({reference:true,transport:false});
              const graph=engine.stage.reference,reverb=graph.devices.get('r1'),reverbNode=p.nodes.find(n=>n.id==='r1');
              const oldLength=reverb.convolution.buffer.length,oldData=reverb.convolution.buffer.getChannelData(0).slice(0,128);
              let rebuilds=0;const makeImpulse=graph.makeImpulse.bind(graph);graph.makeImpulse=params=>{rebuilds++;return makeImpulse(params);};
              for(let i=0;i<20;i++){reverbNode.params.size=.5+i*.01;reverbNode.params.damping=.2+i*.01;engine.update(reverbNode);}
              await wait(250);const newData=reverb.convolution.buffer.getChannelData(0),newLength=reverb.convolution.buffer.length;
              let difference=0;for(let i=0;i<oldData.length;i++)difference+=Math.abs(oldData[i]-newData[i]);
              const reverbResult={rebuilds,oldLength,newLength,expectedLength:Math.round(engine.ctx.sampleRate*(.4+.69*2.5)),config:reverb.reverbConfig,difference,retiring:graph.reverbRetiring.size};
              for(let i=0;i<32;i++)engine.noteOn(40+i,.3,'s1');const voiceBound=graph.voices.filter(v=>v.id==='s1').length;
              await wait(200);engine.panic();await wait(300);const releasedVoices=graph.voices.length;
              reverbNode.params.size=.6;engine.update(reverbNode);await engine.stop();await wait(100);
              const cleanup={alive:graph.alive,retiring:graph.reverbRetiring.size,voices:graph.voices.length,rebuilds};
              const q=defaultProject();q.nodes=[makeNode('source','synth'),catalog.fx05?makeNode('fx','fx05'):{id:'fx',type:'fx05',backend:'audio-worklet',params:{},ports:{inputs:[{id:'in',kind:'audio',channels:2}],outputs:[{id:'out',kind:'audio',channels:2}]}},makeNode('out','master')];
              q.edges=[cable('source','fx'),cable('fx','out')];q.steps.fill(null);q.automation=[];
              const unsupported=new RackAudio(q),warnings=[];unsupported.onError=message=>warnings.push(message);
              await unsupported.start({reference:true,transport:false});unsupported.noteOn(60,.5,'source');await wait(250);
              const samples=new Float32Array(unsupported.analyser.fftSize);unsupported.analyser.getFloatTimeDomainData(samples);
              const unsupportedResult={types:unsupported.unsupportedTypes,warnings,peak:Math.max(...samples.map(Math.abs)),sourceVoices:unsupported.stage.reference.voices.length};await unsupported.stop();
              const context=new AudioContext({sampleRate:48000}),osc=context.createOscillator(),gain=context.createGain(),analyser=context.createAnalyser(),mute=context.createGain();
              osc.frequency.value=1000;gain.gain.value=.1;mute.gain.value=0;analyser.fftSize=2048;osc.connect(gain).connect(analyser).connect(mute).connect(context.destination);
              const container=document.createElement('section'),canvas=document.createElement('canvas');canvas.width=320;canvas.height=90;container.append(canvas);document.body.append(container);
              const monitor=new OutputMonitor(canvas,{getAnalyser:()=>analyser});osc.start();await context.resume();await wait(150);monitor.draw();const waveform={...monitor.snapshot};
              monitor.button.click();monitor.draw();let largest=0;for(let i=1;i<monitor.frequency.length;i++)if(monitor.frequency[i]>monitor.frequency[largest])largest=i;
              const spectrum={mode:monitor.mode,peakFrequency:largest*context.sampleRate/analyser.fftSize};monitor.dispose();osc.stop();await context.close();container.remove();
              return {reverb:reverbResult,voiceBound,releasedVoices,cleanup,unsupported:unsupportedResult,visualizer:{waveform,spectrum,disposed:monitor.disposed},errors};
            }''')
            browser.close()
        r=report['results'];v=r['visualizer']
        report['passed']=(r['reverb']['rebuilds']==1 and r['reverb']['newLength']==r['reverb']['expectedLength']
                          and r['reverb']['difference']>0 and r['reverb']['retiring']==0 and r['voiceBound']<=16
                          and r['releasedVoices']==0 and not r['cleanup']['alive'] and r['cleanup']['rebuilds']==1
                          and r['unsupported']['types']==['fx05'] and r['unsupported']['peak']==0
                          and r['unsupported']['sourceVoices']>0 and len(r['unsupported']['warnings'])==1
                          and abs(v['waveform']['peak']-.1)<.001 and abs(v['waveform']['rms']-.07071)<.002
                          and v['spectrum']['mode']=='spectrum' and abs(v['spectrum']['peakFrequency']-1000)<24 and v['disposed']
                          and not r['errors'] and not report['pageErrors'])
    except Exception as error:
        report['error']=type(error).__name__+': '+str(error)
    finally:
        server.shutdown();server.server_close()
        output=ROOT/args.output;output.parent.mkdir(parents=True,exist_ok=True);output.write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps(report,indent=2))
    if not report['passed']:
        raise SystemExit(1)
if __name__=='__main__':main()
