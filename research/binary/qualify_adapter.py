#!/usr/bin/env python3
"""Reproduce WebRACK's own emulator bridge, numerical tests and state behavior."""
import argparse, array, asyncio, base64, hashlib, http.server, json, math, os, platform, subprocess, threading, time
from pathlib import Path
from functools import partial
from playwright.async_api import async_playwright

ROOT=Path(__file__).resolve().parents[2]
SOURCE_HASHES={'plugins/vst2/poc_synth_vst2.c':'c346b14a592ad2e38b6439b8c6b8013b4259fe05d3ca4a1ac113625f25aa7542','include/vst2_abi.h':'666fa76ef7681e922f43a1d4eed00a1a4db77a420599d961cb526c26f540c74e'}
NOTES=[{'frame':f,'type':'note','on':on,'note':n,'velocity':90 if on else 0} for f,on,n in [(37,True,60),(5003,True,64),(11017,True,67),(32021,False,60),(33333,False,64),(35039,False,67),(48037,True,72),(65013,False,72)]]

async def main():
 p=argparse.ArgumentParser();p.add_argument('--browser',default=os.environ.get('CHROMIUM','/usr/bin/chromium'));p.add_argument('--runtime',type=Path,default=ROOT/'optional/vstloader');p.add_argument('--native-source',type=Path);p.add_argument('--out',type=Path,default=ROOT/'research/binary/evidence');p.add_argument('--stream-seconds',type=int,default=60);a=p.parse_args();a.out.mkdir(parents=True,exist_ok=True)
 class Handler(http.server.SimpleHTTPRequestHandler):
  def translate_path(self,path):
   if path.startswith('/optional/vstloader/'):
    rel=path.split('?',1)[0].removeprefix('/optional/vstloader/')
    candidate=(a.runtime/rel).resolve()
    if not candidate.is_relative_to(a.runtime.resolve()):return '/dev/null'
    return str(candidate)
   return super().translate_path(path)
  def end_headers(self):
   self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');self.send_header('Cross-Origin-Resource-Policy','same-origin');super().end_headers()
  def log_message(self,*args):pass
 server=http.server.ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=ROOT));port=server.server_port;threading.Thread(target=server.serve_forever,daemon=True).start();url=f'http://127.0.0.1:{port}'
 native={}
 if a.native_source:
  for file,digest in SOURCE_HASHES.items():
   if hashlib.sha256((a.native_source/file).read_bytes()).hexdigest()!=digest:raise ValueError('Native source identity mismatch: '+file)
  exe=a.out/'native-reference'
  subprocess.run(['gcc','-O2','-fno-fast-math','-ffp-contract=off','-I'+str(a.native_source/'include'),'-I'+str(a.native_source/'plugins/vst2'),str(ROOT/'research/binary/native_reference.c'),'-o',str(exe),'-lm'],check=True)
  for B in [128,256,512]:
   pcm=a.out/f'native-{B}.f32';r=json.loads(subprocess.check_output([str(exe),str(B),str(pcm)]));native[B]={'report':r,'bytes':pcm.read_bytes()};pcm.unlink()
  exe.unlink()
 records=[];errors=[]
 async with async_playwright() as pw:
  browser=await pw.chromium.launch(executable_path=a.browser,headless=True,args=['--autoplay-policy=no-user-gesture-required'])
  context=await browser.new_context(viewport={'width':1200,'height':1100})
  await context.route('**/*',lambda route:route.continue_() if route.request.url.startswith(url+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
  page=await context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
  await page.goto(url+'/research/binary/index.html')
  await page.evaluate("""async()=>{const {EmulatedVST}=await import('/src/backends/binary.js');window.statuses=[];window.probe=new EmulatedVST({onStatus:s=>statuses.push(s)});await probe.boot();}""")
  async def fixture(options):
   report=await page.evaluate("""async(o)=>{return await new Promise((resolve,reject)=>{const worker=new Worker('/src/backends/binary-offline-worker.js',{type:'module'});const timer=setTimeout(()=>{worker.terminate();reject(Error('offline worker deadline'))},45000);worker.onmessage=({data:m})=>{clearTimeout(timer);window.lastPCM=m.output;delete m.output;worker.terminate();resolve(m)};worker.onerror=e=>reject(Error(e.message));worker.postMessage({...o,buffer:probe.buffer,base:probe.base,channel:1,inputPorts:probe.description.inPorts.length,sampleRate:48000,blockFrames:probe.blockFrames});});}""",options)
   if report.get('ok'):
    encoded=await page.evaluate("""()=>{const a=new Uint8Array(lastPCM);let s='';for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));return btoa(s)}""")
    pcm=base64.b64decode(encoded);report['pcmSha256']=hashlib.sha256(pcm).hexdigest()
   else:pcm=b''
   return report,pcm
  for plugin in ['PoCSynth.dll','PoCSynth.vst3']:
   for B in [128,256,512]:
    await page.evaluate("async([plugin,B])=>await probe.load({plugin,blockFrames:B,warmup:false})",[plugin,B])
    report,pcm=await fixture({'fixture':'notes','frames':96000,'events':NOTES})
    if pcm and B in native:
     x=array.array('f');x.frombytes(pcm);y=array.array('f');y.frombytes(native[B]['bytes']);d=[abs(xv-yv) for xv,yv in zip(x,y)]
     max_error=max(d);rms_error=math.sqrt(sum(v*v for v in d)/len(d));report['nativeComparison']={'maxAbsError':max_error,'rmsError':rms_error,'exactDifferentSamples':sum(v!=0 for v in d),'tolerance':1e-6,'passed':max_error<=1e-6,'reference':native[B]['report'],'referencePcmSha256':hashlib.sha256(native[B]['bytes']).hexdigest()}
    records.append({'plugin':plugin,**report});print(json.dumps(records[-1]),flush=True)
    await page.evaluate('async()=>await probe.unload()')
  for B in [128,256,512]:
   await page.evaluate("async B=>await probe.load({plugin:'PoCInvert.dll',blockFrames:B,warmup:false})",B)
   for name in ['silence','impulse','sine','sweep']:
    report,pcm=await fixture({'fixture':name,'frames':24000,'expected':'invert'})
    records.append({'plugin':'PoCInvert.dll',**report});print(json.dumps(records[-1]),flush=True)
   report,pcm=await fixture({'fixture':'sine','frames':24000,'expected':'invert','parameterTiming':'block-start','events':[{'type':'param','frame':37,'index':0,'value':.25},{'type':'param','frame':13013,'index':0,'value':.75}]})
   records.append({'plugin':'PoCInvert.dll','automation':True,**report});print(json.dumps(records[-1]),flush=True)
   await page.evaluate('async()=>await probe.unload()')
  # VST2's parameter state versus the deliberately empty VST3 fixture state.
  states=[]
  for plugin in ['PoCSynth.dll','PoCSynth.vst3']:
   await page.evaluate("async plugin=>await probe.load({plugin,warmup:false})",plugin)
   before=await page.evaluate('async()=>{window.saved=await probe.getState();return {bytes:saved.length,description:await probe.describe()}}')
   await fixture({'fixture':'silence','frames':512,'events':[{'type':'param','frame':37,'index':0,'value':.25}]})
   changed=await page.evaluate('async()=>await probe.describe()')
   restored=await page.evaluate('async()=>{await probe.setState(saved);return await probe.describe()}')
   await fixture({'fixture':'silence','frames':512,'events':[{'type':'param','frame':0,'index':0,'value':before['description']['params'][0]['value']}]})
   explicit=await page.evaluate('async()=>await probe.describe()')
   states.append({'plugin':plugin,'opaqueBytes':before['bytes'],'gainBefore':before['description']['params'][0]['value'],'gainChanged':changed['params'][0]['value'],'gainAfterOpaqueRestore':restored['params'][0]['value'],'gainAfterExplicitParameterRestore':explicit['params'][0]['value']})
   print(json.dumps({'state':states[-1]}),flush=True);await page.evaluate('async()=>await probe.unload()')
  await page.evaluate('probe.dispose()')
  # Exercise user-visible adapter and original worklet, including state UI.
  await page.select_option('#plugin','PoCSynth.vst3');await page.click('#start')
  await page.wait_for_function("webrackBinary.metrics?.stream?.seconds>=3",timeout=90000)
  await page.click('#save-state');await page.wait_for_function('webrackBinary.stateTest?.capturedBytes>0')
  await page.locator('#parameters input').first.evaluate("el=>{el.value='.25';el.dispatchEvent(new Event('input',{bubbles:true}))}")
  await page.click('#restore-state');await page.wait_for_function('webrackBinary.stateTest?.restoredParameters')
  await page.wait_for_function(f'webrackBinary.metrics?.stream?.seconds>={a.stream_seconds}',timeout=(a.stream_seconds+30)*1000)
  stream=await page.evaluate('JSON.parse(JSON.stringify(webrackBinary))');await page.screenshot(path=str(a.out/'WebRACK-Binary-Lab.png'),full_page=True)
  await page.click('#stop');await page.wait_for_function('webrackBinary.phase==="disabled"')
  report={'timestampUTC':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'browser':browser.version,'platform':platform.platform(),'scope':'software/headless; no physical audio loopback or audible monitoring','numerical':records,'state':states,'stream':stream,'pageErrors':errors}
  (a.out/'adapter-qualification.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({'stream':stream,'pageErrors':errors}),flush=True)
  await context.close();await browser.close()
 server.shutdown()

if __name__=='__main__':asyncio.run(main())
