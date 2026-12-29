#!/usr/bin/env python3
"""Actual pinned Windows instrument, shared rack graph and lifecycle qualification.

No mocked guest audio. Only the three pinned optional instruments can be loaded.
This is browser PCM evidence; physical listening and loopback latency are NOT-RUN.
"""
import argparse
import hashlib
import http.server
import json
import os
import pathlib
import platform
import subprocess
import threading
import time
import traceback
from functools import partial
from playwright.sync_api import sync_playwright

ROOT=pathlib.Path(__file__).resolve().parents[1]

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime',type=pathlib.Path,default=ROOT/'optional/vstloader')
    parser.add_argument('--browser',required=True)
    parser.add_argument('--plugin',choices=['PoCSynth.vst3','PoCSynth.dll','Dexed.dll'],default='PoCSynth.vst3')
    parser.add_argument('--seconds',type=int,default=15)
    parser.add_argument('--output',type=pathlib.Path,default=ROOT/'evidence/external-rack')
    args=parser.parse_args();args.output.mkdir(parents=True,exist_ok=True)
    class Handler(http.server.SimpleHTTPRequestHandler):
        def translate_path(self,path):
            if path.startswith('/optional/vstloader/'):
                target=(args.runtime/path.split('?',1)[0].removeprefix('/optional/vstloader/')).resolve()
                return str(target) if target.is_relative_to(args.runtime.resolve()) else os.devnull
            return super().translate_path(path)
        def end_headers(self):
            self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');self.send_header('Cross-Origin-Resource-Policy','same-origin');super().end_headers()
        def log_message(self,*args):pass
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=ROOT));threading.Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://127.0.0.1:{server.server_port}'
    report={'sourceCommit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
        'timestampUTC':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'platform':platform.platform(),'plugin':args.plugin,
        'workingTreeChanges':subprocess.check_output(['git','status','--short'],cwd=ROOT,text=True),
        'sourceFilesSHA256':{str(path.relative_to(ROOT)):hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted((ROOT/'src').rglob('*.js'))},
        'scope':'Actual browser guest and shared AudioWorklet PCM. Physical listening, hardware xruns and loopback latency are NOT-RUN.',
        'checks':[],'pageErrors':[],'browserEvents':[],'result':'FAIL'}
    def save(): (args.output/'external-rack-report.json').write_text(json.dumps(report,indent=2)+'\n')
    def passed(name,evidence=None):report['checks'].append({'name':name,'result':'PASS','evidence':evidence});save();print(name,flush=True)
    def data(page):return page.evaluate('window.__webrackDiagnostics()')
    def measure(page,seconds=1.5):
        observations=[];end=time.monotonic()+seconds
        while time.monotonic()<end:
            page.wait_for_timeout(150);observations.append(data(page)['engine']['stats'].get('peak',0))
        return {'maxPeak':max(observations,default=0),'lastPeak':observations[-1] if observations else 0,'observations':observations}
    browser=None;page=None
    try:
        with sync_playwright() as playwright:
            try:
                browser=playwright.chromium.launch(executable_path=args.browser,headless=True,args=['--autoplay-policy=no-user-gesture-required'],ignore_default_args=['--disable-dev-shm-usage'])
                report['browserVersion']=browser.version;report['chromiumDefaultArgsRemoved']=['--disable-dev-shm-usage']
                context=browser.new_context(viewport={'width':1920,'height':1080},accept_downloads=True)
                context.add_init_script("""window.__audioContexts=[];window.__permissionCalls=[];const Native=window.AudioContext;if(Native)window.AudioContext=new Proxy(Native,{construct(target,args){const c=Reflect.construct(target,args);window.__audioContexts.push(c);return c;}});
                  for(const [owner,key] of [[navigator.mediaDevices,'getUserMedia'],[navigator.serial,'requestPort'],[navigator.hid,'requestDevice']])if(owner&&owner[key]){const fn=owner[key].bind(owner);owner[key]=(...args)=>{window.__permissionCalls.push(key);return fn(...args);};}
                """)
                context.route('**/*',lambda route:route.continue_() if route.request.url.startswith(base+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
                page=context.new_page();page.set_default_timeout(15000);page.on('pageerror',lambda error:report['pageErrors'].append(str(error)));page.on('crash',lambda:report['browserEvents'].append('Page crashed'))
                page.goto(base);page.wait_for_function("typeof window.__webrackDiagnostics==='function'")
                fixture=page.evaluate("""async()=>{const {makeNode,cable,validateProject}=await import('/src/graph.js');const seq=makeNode('seq','sequencer'),mix=makeNode('mix','mixer'),filter=makeNode('filter','filter'),echo=makeNode('echo','delay'),out=makeNode('out','master');
                  seq.pattern=[48,null,55,null,60,null,55,null,46,null,53,null,58,null,53,null];mix.params.level=.7;filter.params.cutoff=14000;echo.params.mix=0;echo.params.feedback=0;
                  const p={version:2,name:'Actual Windows VST3 through the shared rack',tempo:112,steps:Array(16).fill(null),nodes:[seq,mix,filter,echo,out],edges:[cable('mix','filter'),cable('filter','echo'),cable('echo','out')],automation:[]};validateProject(p);return p;}""")
                page.locator("#file").set_input_files({"name":"external-fixture.webrack.json","mimeType":"application/json","buffer":json.dumps(fixture).encode()});page.wait_for_function("window.__webrackDiagnostics?.().project.nodes.length===5")
                page.locator('[data-drawer="binary"]').click();page.get_by_label('Windows instrument',exact=True).select_option(args.plugin)
                page.wait_for_function("!Array.from(document.querySelectorAll('#binary-panel button')).find(b=>b.textContent==='Start Windows instrument').disabled")
                started=time.monotonic();page.get_by_role('button',name='Start Windows instrument',exact=True).click()
                page.wait_for_function("()=>{const d=window.__webrackDiagnostics();return d.binary?.state==='failed'||(d.binary?.state==='active'&&d.engine.bindings.some(b=>b.binding?.state==='active'))}",timeout=240000)
                initial=data(page);report['startWallSeconds']=time.monotonic()-started
                assert initial['binary']['state']!='failed',initial['binary']
                binding=next(b for b in initial['engine']['bindings'] if b.get('binding',{}).get('state')=='active');device=binding['id'];report['deviceId']=device
                page.wait_for_function("Array.from(document.querySelectorAll('#binary-panel button')).find(b=>b.textContent==='Capture plugin state'&&!b.disabled)")
                assert initial['engine']['sampleRate']==48000 and initial['engine']['compensationSamples']>=5056
                passed('Genuine Windows fixture is attached to the shared 48 kHz AudioWorklet',initial)
                page.locator('#close-drawer').click();page.locator('#play').click()
                page.wait_for_function('window.__webrackDiagnostics().engine.stats.peak>0.001',timeout=15000)
                observations=measure(page,args.seconds);playing=data(page)
                assert observations['maxPeak']>.001 and playing['engine']['stats']['nonFinite']==0
                passed('Shared sequencer drives guest notes through native mixer, filter, delay and master',{'audio':observations,'engine':playing['engine'],'guest':playing['binary']})
                page.screenshot(path=str(args.output/'windows-instrument-front.png'),full_page=True)

                page.locator('[data-view="rear"]').click();page.wait_for_function('document.querySelectorAll(".cable-path").length===5')
                edges=data(page)['project']['edges'];index=next(i for i,e in enumerate(edges) if e['from']==device and e['kind']=='audio')
                page.get_by_label('Select cable',exact=True).select_option(str(index));page.locator('#disconnect-cable').click()
                page.wait_for_function('window.__webrackDiagnostics().project.edges.length===4');page.wait_for_timeout(1000)
                muted=measure(page);assert muted['maxPeak']<1e-6,muted
                passed('Removing the visible guest audio cable silences master',muted)
                page.get_by_label('Patch source',exact=True).select_option(device+'|out|audio');page.get_by_label('Patch destination',exact=True).select_option('mix|in');page.get_by_role('button',name='Connect',exact=True).click()
                page.wait_for_function('window.__webrackDiagnostics().project.edges.length===5');page.wait_for_function('window.__webrackDiagnostics().engine.stats.peak>.001',timeout=15000)
                passed('Reconnecting the visible cable restores actual guest PCM')
                page.screenshot(path=str(args.output/'windows-instrument-rear.png'),full_page=True)
                page.locator('[data-view="graph"]').click();page.wait_for_function('document.querySelectorAll("[data-graph-node]").length===6');page.screenshot(path=str(args.output/'windows-instrument-graph.png'),full_page=True)

                page.locator('[data-drawer="binary"]').click()
                parameter=page.locator('[data-plugin-param="p0"]');assert parameter.count()==1
                if args.plugin.startswith('PoCSynth'):
                    parameter.focus();parameter.press('Home');page.wait_for_timeout(800);muted=measure(page);assert muted['maxPeak']<1e-5,muted
                    parameter.press('End');page.wait_for_function('window.__webrackDiagnostics().engine.stats.peak>.001',timeout=15000)
                    passed('Generated plugin Gain control changes actual Windows processor output',{'zeroGain':muted,'restored':data(page)['engine']['stats']})
                page.locator('#close-drawer').click();page.locator('#play').click();assert not data(page)['playing']
                page.locator('#track').select_option(device);page.locator('[data-view="front"]').click();page.locator('body').click(position={'x':20,'y':160});page.keyboard.down('a')
                page.wait_for_function('window.__webrackDiagnostics().engine.stats.peak>.001',timeout=15000)
                page.locator('#panic').click();page.keyboard.up('a');page.wait_for_timeout(800);panic=measure(page);assert panic['maxPeak']<1e-5,panic
                passed('Panic silences a held guest note with the sequencer paused',panic)
                page.locator('[data-drawer="binary"]').click();page.get_by_role('button',name='Capture plugin state',exact=True).click()
                page.wait_for_function("window.__webrackDiagnostics().project.nodes.some(n=>n.state?.opaqueStateBase64)")
                snapshot=data(page)['project'];saved=next(n for n in snapshot['nodes'] if n['id']==device)
                assert len(saved['state']['opaqueStateBase64'])>0 and len(saved['params'])>0
                passed('Opaque guest state and stable parameter values are retained in the portable project',{'opaqueBase64Characters':len(saved['state']['opaqueStateBase64']),'parameters':len(saved['params'])})
                page.locator('#close-drawer').click()
                with page.expect_download() as info:page.locator('#save').click()
                info.value.save_as(str(args.output/'windows-instrument.webrack.json'))
                assert json.loads((args.output/'windows-instrument.webrack.json').read_text())==snapshot
                page.locator('#stop').click();page.wait_for_function("window.__webrackDiagnostics().engine.state==='closed'&&!document.querySelector('iframe[title=\"Experimental 32-bit Windows plugin emulator\"]')")
                contexts=page.evaluate('window.__audioContexts.map(c=>c.state)');assert contexts and all(s=='closed' for s in contexts),contexts
                assert page.evaluate('window.__permissionCalls')==[]
                passed('Stop releases the actual guest and AudioContext without requesting physical devices',{'contexts':contexts})
                page.wait_for_timeout(250);page.reload();page.wait_for_function("typeof window.__webrackDiagnostics==='function'")
                restored=data(page);assert restored['project']==snapshot and restored['engine']['state']=='closed' and restored['binary'] is None
                assert page.locator('iframe').count()==0
                passed('Reload preserves guest routing, values and state without automatic guest execution')
                assert not report['pageErrors'] and not report['browserEvents']
                report['result']='PASS'
            finally:
                if page and not page.is_closed():
                    try:report['lastDiagnostics']=data(page);page.screenshot(path=str(args.output/'final.png'),full_page=True,timeout=5000)
                    except Exception as error:report['finalCaptureError']=str(error)
                if browser:browser.close()
    except Exception as error:report['error']=type(error).__name__+': '+str(error);report['traceback']=traceback.format_exc()
    finally:server.shutdown();server.server_close();save();print(json.dumps({'result':report['result'],'checks':len(report['checks']),'error':report.get('error'),'report':str(args.output/'external-rack-report.json')}),flush=True)
    raise SystemExit(0 if report['result']=='PASS' else 1)

if __name__=='__main__':main()
