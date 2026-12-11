#!/usr/bin/env python3
"""Pinned x86-64 QEMU/Wasm guest preflight. A boot is not a Wine/VST pass."""
import argparse,asyncio,concurrent.futures,hashlib,http.server,json,os,threading,time,urllib.request
from functools import partial
from pathlib import Path
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parents[2]
async def main():
 p=argparse.ArgumentParser();p.add_argument('--assets',type=Path,default=ROOT/'optional/qemu-alpine');p.add_argument('--download',action='store_true');p.add_argument('--browser',default=os.environ.get('CHROMIUM','/usr/bin/chromium'));p.add_argument('--out',type=Path,default=ROOT/'research/binary/evidence/qemu');args=p.parse_args();args.out.mkdir(parents=True,exist_ok=True)
 manifest=json.loads(Path(__file__).with_name('qemu-image-manifest.json').read_text())
 def verify(item):
  path=args.assets/Path(item['path']).name
  if not path.exists():
   if not args.download:raise ValueError('Missing '+str(path)+'; use --download to retrieve pinned assets')
   args.assets.mkdir(parents=True,exist_ok=True)
   url='https://raw.githubusercontent.com/ktock/qemu-wasm-demo-images/'+manifest['commit']+'/'+item['path']
   with urllib.request.urlopen(url,timeout=120) as r:path.write_bytes(r.read())
  data=path.read_bytes();identity=hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
  if identity!=item['gitBlobSha1'] or len(data)!=item['size']:raise ValueError('Image identity mismatch '+str(path))
  return {'path':item['path'],'bytes':len(data),'gitBlobSha1':identity,'sha256':hashlib.sha256(data).hexdigest()}
 with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:identities=list(pool.map(verify,manifest['files']))
 class Handler(http.server.SimpleHTTPRequestHandler):
  def translate_path(self,path):
   if path.startswith('/optional/qemu-alpine/'):
    rel=path.split('?',1)[0].removeprefix('/optional/qemu-alpine/');target=(args.assets/rel).resolve()
    return str(target) if target.is_relative_to(args.assets.resolve()) else '/dev/null'
   return super().translate_path(path)
  def end_headers(self):
   self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');super().end_headers()
  def log_message(self,*_):pass
 server=http.server.ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=ROOT));threading.Thread(target=server.serve_forever,daemon=True).start();base=f'http://127.0.0.1:{server.server_port}'
 async with async_playwright() as pw:
  browser=await pw.chromium.launch(executable_path=args.browser,headless=True,args=['--autoplay-policy=no-user-gesture-required']);ctx=await browser.new_context(viewport={'width':1100,'height':850})
  await ctx.route('**/*',lambda route:route.continue_() if route.request.url.startswith(base+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
  page=await ctx.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));await page.goto(base+'/research/binary/qemu-probe.html')
  start=time.perf_counter();logged=False;sent=False;result={}
  for i in range(120):
   await asyncio.sleep(2);result=await page.evaluate('JSON.parse(JSON.stringify(qemuProbe))');text=result.get('transcript','')
   if result.get('error') or 'Kernel panic' in text:break
   if not logged and 'login:' in text:await page.evaluate("terminalSend('root\\r')");logged=True
   if logged and not sent and ('# ' in text or '~ #' in text):
    await page.evaluate("terminalSend('printf \"WR-QEMU-CHECK\\\\n\"; uname -m; command -v wine || echo WR_NO_WINE; command -v wine64 || true; printf \"WR-QEMU-END\\\\n\"\\r')")
    sent=True
   if sent and 'WR_NO_WINE' in text and text.count('WR-QEMU-END')>1:break
   if i%10==0:print(json.dumps({'elapsed':round(time.perf_counter()-start,1),'tail':text[-1000:],'errors':errors}),flush=True)
  result.update({'wallSeconds':time.perf_counter()-start,'browser':browser.version,'pageErrors':errors,'guestLoginObserved':logged,'probeCommandSent':sent,'wineQualified':False,'vstQualified':False,'imageCommit':manifest['commit'],'identities':identities})
  await page.screenshot(path=str(args.out/'QEMU-x64-preflight.png'),full_page=True);(args.out/'qemu-preflight.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result),flush=True);await ctx.close();await browser.close()
 server.shutdown()
if __name__=='__main__':asyncio.run(main())
