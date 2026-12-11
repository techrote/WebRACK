#!/usr/bin/env python3
"""Focused sustained test of the actual WebRACK Binary Lab, with optional state editing."""
import argparse,asyncio,http.server,json,os,threading,time
from functools import partial
from pathlib import Path
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parents[2]
async def main():
 p=argparse.ArgumentParser();p.add_argument('--runtime',type=Path,default=ROOT/'optional/vstloader');p.add_argument('--browser',default=os.environ.get('CHROMIUM','/usr/bin/chromium'));p.add_argument('--engine',choices=['chromium','firefox'],default='chromium');p.add_argument('--plugin',default='PoCSynth.vst3');p.add_argument('--block',type=int,default=256);p.add_argument('--latency',type=int,default=4096);p.add_argument('--seconds',type=int,default=120);p.add_argument('--state-edit',action='store_true');p.add_argument('--out',type=Path,default=ROOT/'research/binary/evidence');a=p.parse_args();a.out.mkdir(parents=True,exist_ok=True)
 class Handler(http.server.SimpleHTTPRequestHandler):
  def translate_path(self,path):
   if path.startswith('/optional/vstloader/'):
    target=(a.runtime/path.split('?',1)[0].removeprefix('/optional/vstloader/')).resolve()
    return str(target) if target.is_relative_to(a.runtime.resolve()) else '/dev/null'
   return super().translate_path(path)
  def end_headers(self):
   self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');self.send_header('Cross-Origin-Resource-Policy','same-origin');super().end_headers()
  def log_message(self,*_):pass
 server=http.server.ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=ROOT));threading.Thread(target=server.serve_forever,daemon=True).start();base=f'http://127.0.0.1:{server.server_port}'
 async with async_playwright() as pw:
  launch={'executable_path':a.browser,'headless':True}
  if a.engine=='chromium':launch['args']=['--autoplay-policy=no-user-gesture-required']
  else:launch['firefox_user_prefs']={'media.autoplay.default':0,'media.autoplay.block-webaudio':False}
  browser=await getattr(pw,a.engine).launch(**launch);ctx=await browser.new_context(viewport={'width':1200,'height':1100})
  await ctx.route('**/*',lambda route:route.continue_() if route.request.url.startswith(base+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
  page=await ctx.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));await page.goto(base+'/research/binary/index.html');await page.select_option('#plugin',a.plugin);await page.select_option('#block',str(a.block));await page.select_option('#latency',str(a.latency));started=time.perf_counter();await page.click('#start')
  snapshots=[];stateEdited=False;failure=None
  for i in range((a.seconds+240)//2):
   await asyncio.sleep(2);r=await page.evaluate('JSON.parse(JSON.stringify(webrackBinary))');m=r.get('metrics',{}).get('stream',{})
   if r.get('phase')=='failed':failure=r.get('error') or r.get('status',{}).get('reason');break
   if a.state_edit and m.get('seconds',0)>5 and not stateEdited:
    await page.click('#save-state');await page.wait_for_function('webrackBinary.stateTest?.capturedBytes>0')
    await page.locator('#parameters input').first.evaluate("el=>{el.value='.25';el.dispatchEvent(new Event('input',{bubbles:true}))}")
    await page.click('#restore-state');stateEdited=True
   if i%10==0:
    snapshots.append({'wallSeconds':time.perf_counter()-started,'phase':r.get('phase'),'metrics':r.get('metrics')});print(json.dumps(snapshots[-1]),flush=True)
   if m.get('seconds',0)>=a.seconds:break
  else:failure='Driver deadline exceeded'
  result={'timestampUTC':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'browser':browser.version,'engine':a.engine,'requestedSeconds':a.seconds,'stateEditRequested':a.state_edit,'snapshots':snapshots,'final':r,'error':failure,'pageErrors':errors,'wallSeconds':time.perf_counter()-started,'scope':'headless software execution only; no physical latency or listening authority'}
  name=f"lab-{a.engine}-{a.plugin.replace('.','-')}-B{a.block}-L{a.latency}"+('-state' if a.state_edit else '-steady')
  await page.screenshot(path=str(a.out/(name+'.png')),full_page=True);(a.out/(name+'.json')).write_text(json.dumps(result,indent=2)+'\n')
  await page.click('#stop');await ctx.close();await browser.close();print(json.dumps({'final':r,'error':failure,'pageErrors':errors}),flush=True)
 server.shutdown()
if __name__=='__main__':asyncio.run(main())
