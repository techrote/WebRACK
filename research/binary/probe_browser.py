#!/usr/bin/env python3
"""Independent browser driver for the pinned optional PrometheOS experiment.
No native DLL is executed: Windows fixtures run in Wine inside WASM in Chromium.
Runtime installation is separate. Requires Python playwright and Chromium.
"""
import argparse, asyncio, hashlib, json, os, platform, time, threading, http.server
from functools import partial
from urllib.parse import urlparse
from pathlib import Path
from playwright.async_api import async_playwright

async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', default='http://127.0.0.1:8137')
    ap.add_argument('--mode', choices=['offline','realtime'],default='offline')
    ap.add_argument('--plugins',default='PoCSynth.vst3,PoCSynth.dll,PoCInvert.dll')
    ap.add_argument('--seconds',type=int,default=60)
    ap.add_argument('--block',type=int,default=256)
    ap.add_argument('--latency',type=int,default=2048)
    ap.add_argument('--out',default='research/binary/evidence')
    ap.add_argument('--browser',default=os.environ.get('CHROMIUM','/usr/bin/chromium'))
    ap.add_argument('--engine',choices=['chromium','firefox'],default='chromium')
    ap.add_argument('--serve',help='Directory to serve in this process (isolated executor friendly)')
    args=ap.parse_args()
    out=Path(args.out);out.mkdir(parents=True,exist_ok=True)
    server=None
    if args.serve:
        class Handler(http.server.SimpleHTTPRequestHandler):
            def end_headers(self):
                self.send_header('Cross-Origin-Opener-Policy','same-origin')
                self.send_header('Cross-Origin-Embedder-Policy','require-corp')
                self.send_header('Cross-Origin-Resource-Policy','same-origin')
                super().end_headers()
            def log_message(self,*_):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',urlparse(args.url).port),partial(Handler,directory=args.serve))
        threading.Thread(target=server.serve_forever,daemon=True).start()
    stamp=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
    records=[];errors=[]
    async with async_playwright() as pw:
        launcher=getattr(pw,args.engine)
        launch={'executable_path':args.browser,'headless':True}
        if args.engine=='chromium':launch['args']=['--autoplay-policy=no-user-gesture-required']
        else:launch['firefox_user_prefs']={'media.autoplay.default':0,'media.autoplay.block-webaudio':False}
        browser=await launcher.launch(**launch)
        context=await browser.new_context(viewport={'width':1200,'height':1000})
        # Optional runtime may run only local, inspected assets; no network/device access.
        await context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(args.url+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
        page=await context.new_page()
        page.on('pageerror',lambda e: errors.append(str(e)))
        page.on('console',lambda m: print(json.dumps({'console':m.text[:2000]}),flush=True) if ('vsthost:' in m.text or 'error' in m.text.lower()) else None)
        for plugin in args.plugins.split(','):
            started=time.perf_counter()
            if args.mode=='offline':
                await page.goto(args.url+'/index.html')
                await page.wait_for_selector('#plugin option',state='attached')
                await page.select_option('#plugin',plugin)
                await page.click('#render')
                for i in range(120):
                    await asyncio.sleep(2)
                    result=await page.evaluate('window.vstPocResult || null')
                    if result:break
                    if i%10==0: print(json.dumps({'plugin':plugin,'elapsed':round(time.perf_counter()-started,1),'state':await page.locator('#status').inner_text()}),flush=True)
                else: result={'error':'240 second evaluator deadline'}
            else:
                query=f'plugin={plugin}&block={args.block}&latency={args.latency}&seconds={args.seconds}&capture=2&sequence=1&autostart=1'
                await page.goto(args.url+'/realtime.html?'+query)
                for i in range((args.seconds+240)//2):
                    await asyncio.sleep(2)
                    result=await page.evaluate('''() => { const v=window.vstRealtime; if(!v)return null; const {capture,...rest}=v;return {...rest,capture:capture?{blocks:capture.blocks,frames:capture.frames}:null};}''')
                    if result and result.get('phase') in ['done','failed']:break
                    if i%10==0: print(json.dumps({'plugin':plugin,'elapsed':round(time.perf_counter()-started,1),'state':result}),flush=True)
                else: result={'error':'evaluator deadline'}
            record={'plugin':plugin,'mode':args.mode,'wallSeconds':round(time.perf_counter()-started,6),'result':result}
            name=plugin.replace('.','-')+'-'+args.mode+'-'+str(args.block)
            await page.screenshot(path=str(out/(name+'.png')),full_page=True)
            print(json.dumps(record),flush=True);records.append(record)
        report={'timestampUTC':stamp,'browser':browser.version,'browserEngine':args.engine,'platform':platform.platform(),'sampleRate':48000 if args.mode=='realtime' else 'see each guest report','block':args.block,'latencyFrames':args.latency,'scope':'headless browser software execution; no audible monitoring or physical audio loopback','records':records,'pageErrors':errors}
        (out/(args.mode+'-'+str(args.block)+'.json')).write_text(json.dumps(report,indent=2)+'\n')
        await context.close();await browser.close()
    if server:server.shutdown()

if __name__=='__main__':asyncio.run(main())
