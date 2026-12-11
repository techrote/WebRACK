#!/usr/bin/env python3
"""Exercise the actual Binary Lab and observable shutdown.
--base-url uses an existing loopback server, including Windows PowerShell 5.1.
Otherwise a local isolated Python server is provided. Runtime files are never
copied into the evidence directory or embedded in its report.
"""
import argparse
import asyncio
import http.server
import json
import math
import os
import platform
import subprocess
import threading
import time
from functools import partial
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parents[2]
PLUGINS=['PoCSynth.vst3','PoCSynth.dll','PoCInvert.dll','Dexed.dll']

def options():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime',type=Path,default=ROOT/'optional/vstloader')
    parser.add_argument('--base-url',help='Existing loopback server; the probe does not start or stop it')
    parser.add_argument('--browser',default=os.environ.get('CHROMIUM'),help='Executable path; omit for the installed Playwright browser')
    parser.add_argument('--engine',choices=['chromium','firefox'],default='chromium')
    parser.add_argument('--plugin',choices=PLUGINS,default='PoCSynth.vst3')
    parser.add_argument('--block',type=int,choices=[128,256,512],default=256)
    parser.add_argument('--latency',type=int,choices=[1024,2048,4096],default=4096)
    parser.add_argument('--seconds',type=int,default=120)
    parser.add_argument('--startup-timeout',type=int,default=240)
    parser.add_argument('--state-edit',action='store_true')
    parser.add_argument('--out',type=Path,default=ROOT/'research/binary/evidence')
    args=parser.parse_args()
    if not 1<=args.seconds<=1800 or not 10<=args.startup_timeout<=600:
        parser.error('Use 1–1800 playback seconds and a 10–600 second startup timeout')
    if args.base_url:
        url=urlparse(args.base_url)
        if url.scheme not in ('http','https') or url.hostname not in ('127.0.0.1','localhost','::1') or url.path not in ('','/') or url.query or url.fragment or url.username:
            parser.error('--base-url must be the root of a loopback HTTP(S) server')
    return args

def local_server(args):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def translate_path(self,path):
            if path.startswith('/optional/vstloader/'):
                target=(args.runtime/path.split('?',1)[0].removeprefix('/optional/vstloader/')).resolve()
                return str(target) if target.is_relative_to(args.runtime.resolve()) else os.devnull
            return super().translate_path(path)
        def end_headers(self):
            self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');self.send_header('Cross-Origin-Resource-Policy','same-origin');super().end_headers()
        def log_message(self,*args):pass
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=ROOT))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    return server

async def main():
    args=options();args.out.mkdir(parents=True,exist_ok=True)
    server=None if args.base_url else local_server(args)
    base=args.base_url.rstrip('/') if args.base_url else f'http://127.0.0.1:{server.server_port}'
    name=f"lab-{args.engine}-{args.plugin.replace('.','-')}-B{args.block}-L{args.latency}"+('-state' if args.state_edit else '-steady')
    try:commit=subprocess.check_output(['git','-C',str(ROOT),'rev-parse','HEAD'],text=True,stderr=subprocess.DEVNULL).strip()
    except (OSError,subprocess.CalledProcessError):commit=None
    result={'timestampUTC':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'sourceCommit':commit,
            'platform':platform.platform(),'engine':args.engine,'baseUrl':base,
            'server':'external' if args.base_url else 'Python isolated server',
            'requestedSeconds':args.seconds,'startupTimeoutSeconds':args.startup_timeout,
            'stateEditRequested':args.state_edit,'snapshots':[],'pageErrors':[],'browserEvents':[],'requestFailures':[],
            'final':{},'error':None,'stop':{'attempted':False,'passed':False},
            'scope':'Headless browser execution only. Playback duration and recorded underruns do not establish physical listening, hardware latency or sustained low-latency reliability.'}
    begun=time.perf_counter();browser=context=page=None;observed_peak=0.0
    try:
        async with async_playwright() as playwright:
            try:
                launch={'headless':True}
                if args.browser:launch['executable_path']=args.browser
                if args.engine=='chromium':
                    launch['args']=['--autoplay-policy=no-user-gesture-required']
                    if os.name!='nt':launch['ignore_default_args']=['--disable-dev-shm-usage']
                else:launch['firefox_user_prefs']={'media.autoplay.default':0,'media.autoplay.block-webaudio':False}
                browser=await getattr(playwright,args.engine).launch(**launch);result['browser']=browser.version
                context=await browser.new_context(viewport={'width':1200,'height':1100})
                await context.route('**/*',lambda route:route.continue_() if route.request.url.startswith(base+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
                page=await context.new_page();page.set_default_timeout(15000)
                page.on('pageerror',lambda error:result['pageErrors'].append(str(error)))
                page.on('crash',lambda:result['browserEvents'].append('Page crashed'))
                page.on('requestfailed',lambda request:result['requestFailures'].append({'url':request.url,'failure':request.failure}) if len(result['requestFailures'])<50 else None)
                await page.goto(base+'/research/binary/index.html')
                caps=await page.evaluate('webrackBinary.capabilities');result['capabilities']=caps
                if not caps.get('available'):raise RuntimeError('Binary backend unavailable: '+', '.join(caps.get('missing',[])))
                await page.select_option('#plugin',args.plugin);await page.select_option('#block',str(args.block));await page.select_option('#latency',str(args.latency))
                started=time.perf_counter();await page.click('#start');next_snapshot=0.0;streaming_started=None;state_edited=False
                while True:
                    await asyncio.sleep(.5)
                    state=await page.evaluate('JSON.parse(JSON.stringify(webrackBinary))');result['final']=state
                    metrics=state.get('metrics',{}).get('stream',{});elapsed=time.perf_counter()-started;peak=metrics.get('peak',0)
                    if isinstance(peak,(int,float)) and math.isfinite(peak):observed_peak=max(observed_peak,peak)
                    if state.get('phase')=='failed':raise RuntimeError(state.get('error') or state.get('status',{}).get('reason') or 'Guest failed without a reason')
                    if metrics.get('frames',0)>0 and streaming_started is None:streaming_started=time.perf_counter();result['firstStreamingWallSeconds']=elapsed
                    if streaming_started is None and elapsed>args.startup_timeout:raise TimeoutError('Guest did not begin streaming before the startup deadline')
                    if streaming_started is not None and time.perf_counter()-streaming_started>args.seconds+30:raise TimeoutError('Audio stream did not reach the requested duration')
                    if args.state_edit and metrics.get('seconds',0)>5 and not state_edited:
                        await page.click('#save-state')
                        # Empty VST3 component state is valid; controller values
                        # are explicitly included in the lab's captured state.
                        await page.wait_for_function('webrackBinary.stateTest?.parameters?.length > 0')
                        await page.locator('#parameters input').first.evaluate("el=>{el.value='.25';el.dispatchEvent(new Event('input',{bubbles:true}));}")
                        await page.click('#restore-state');await page.wait_for_function('Number.isFinite(webrackBinary.stateTest?.maxParameterError)');state_edited=True
                    if elapsed>=next_snapshot:
                        snapshot={'wallSeconds':elapsed,'phase':state.get('phase'),'metrics':state.get('metrics')};result['snapshots'].append(snapshot);print(json.dumps(snapshot),flush=True);next_snapshot=elapsed+10
                    if metrics.get('seconds',0)>=args.seconds and (not args.state_edit or state_edited):break
                final=result['final']=await page.evaluate('JSON.parse(JSON.stringify(webrackBinary))');stream=final.get('metrics',{}).get('stream',{})
                if final.get('plugin')!=args.plugin or final.get('sampleRate')!=48000 or final.get('audioContextState')!='running':raise RuntimeError('Fixture identity, sample rate or live AudioContext did not match the selected experiment')
                if final.get('candidate',{}).get('architecture')!='x86-32':raise RuntimeError('The selected guest architecture was not observed')
                if observed_peak<=1e-6 or stream.get('nonfinite',0)!=0:raise RuntimeError('No finite nonzero guest audio was observed')
                if args.state_edit and final.get('stateTest',{}).get('maxParameterError',1)>.005:raise RuntimeError('State-restored controller values did not match the captured state')
            except Exception as error:result['error']=type(error).__name__+': '+str(error)
            finally:
                if page is not None and not page.is_closed():
                    try:await page.screenshot(path=str(args.out/(name+'.png')),full_page=True,timeout=10000)
                    except Exception as error:result['screenshotError']=str(error)
                    try:
                        audio_context=await page.evaluate_handle('window.webrackBinaryAdapter?.node?.context || null')
                        if await page.locator('#stop').count() and await page.locator('#stop').is_enabled():
                            stop_started=time.perf_counter();result['stop']['attempted']=True;await page.click('#stop',timeout=3000)
                            # dispose() reports disabled before close() completes.
                            # Wait for the lab's recovered controls, not only that
                            # earlier status, then inspect the actual old context.
                            await page.wait_for_function("webrackBinary.phase==='disabled' && !document.querySelector('iframe[title=\"Experimental 32-bit Windows plugin emulator\"]') && !document.getElementById('start').disabled && document.getElementById('stop').disabled",timeout=5000)
                            after=await page.evaluate('({phase:webrackBinary.phase,adapterState:window.webrackBinaryAdapter?.state,nodeReleased:!window.webrackBinaryAdapter?.node,iframeReleased:!window.webrackBinaryAdapter?.frame,startEnabled:!document.getElementById("start").disabled,stopDisabled:document.getElementById("stop").disabled})')
                            after['audioContextState']=await audio_context.evaluate('value=>value?.state||null')
                            result['stop']={'attempted':True,'wallSeconds':time.perf_counter()-stop_started,**after}
                            result['stop']['passed']=after['phase']=='disabled' and after['adapterState']=='disabled' and after['nodeReleased'] and after['iframeReleased'] and after['startEnabled'] and after['stopDisabled'] and after['audioContextState']=='closed'
                            await page.screenshot(path=str(args.out/(name+'-stopped.png')),full_page=True,timeout=10000)
                        await audio_context.dispose()
                    except Exception as error:result['stop']['error']=type(error).__name__+': '+str(error)
                if context is not None:
                    try:await context.close()
                    except Exception as error:result['browserEvents'].append('Context cleanup: '+str(error))
                if browser is not None:
                    try:await browser.close()
                    except Exception as error:result['browserEvents'].append('Browser cleanup: '+str(error))
    except Exception as error:result['error']=result['error'] or type(error).__name__+': '+str(error)
    finally:
        if server:server.shutdown();server.server_close()
        result['wallSeconds']=time.perf_counter()-begun;result['observedPeak']=observed_peak
        result['passed']=not result['error'] and not result['pageErrors'] and not result['browserEvents'] and result['stop'].get('passed',False)
        (args.out/(name+'.json')).write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
        print(json.dumps({'passed':result['passed'],'error':result['error'],'stop':result['stop'],'pageErrors':result['pageErrors']}),flush=True)
    if not result['passed']:raise SystemExit(1)
if __name__=='__main__':asyncio.run(main())
