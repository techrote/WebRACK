#!/usr/bin/env python3
"""Pinned x86-64 QEMU/Wasm guest preflight. A boot is not a Wine/VST pass."""
import argparse,asyncio,base64,concurrent.futures,gzip,hashlib,http.server,io,json,math,os,re,struct,threading,time,urllib.request
from functools import partial
from pathlib import Path
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parents[2]

def extract_pcm(transcript,reference):
 """Independently decode guest bytes; do not trust the page's comparison result."""
 match=re.search(r'WR-X64-PCM-BEGIN\r?\n([\s\S]*?)WR-X64-PCM-END',transcript)
 if not match:raise ValueError('Guest PCM framing is absent or incomplete')
 framed=re.sub(r'^WR-X64-PCM-CHUNK:\d+\r?$','',match[1],flags=re.M)
 if 'WR-X64-PCM-ERROR' in framed:raise ValueError('Guest reported a PCM acknowledgement failure')
 encoded=re.sub(r'\s','',framed)
 if len(encoded)>1400000:raise ValueError('Encoded PCM exceeds capture limit')
 compressed=base64.b64decode(encoded,validate=True)
 with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
  pcm=stream.read(2000001)
 if len(pcm)!=768000:raise ValueError('Expected exactly 768000 PCM bytes, got '+str(len(pcm)))
 nonfinite=0;peak=0.;squares=0.
 for (value,) in struct.iter_unpack('<f',pcm):
  if not math.isfinite(value):nonfinite+=1
  else:peak=max(peak,abs(value));squares+=value*value
 digest=hashlib.sha256(pcm).hexdigest()
 report={'bytes':len(pcm),'frames':len(pcm)//8,'sampleRate':48000,'channels':2,'sha256':digest,'referenceSha256':reference.get('sha256'),'referenceMatches':digest==reference.get('sha256'),'nonfinite':nonfinite,'peak':peak,'rms':math.sqrt(squares/(len(pcm)//4)),'transport':'Guest file -> gzip/base64 UART -> browser; offline retrieval, not an audio transport'}
 return pcm,report

def float_wave(pcm):
 header=struct.pack('<4sI4s4sIHHIIHHH4sII4sI',b'RIFF',len(pcm)+50,b'WAVE',b'fmt ',18,3,2,48000,384000,8,32,0,b'fact',4,len(pcm)//8,b'data',len(pcm))
 assert len(header)==58
 return header+pcm

async def main():
 p=argparse.ArgumentParser();p.add_argument('--assets',type=Path,default=ROOT/'optional/qemu-alpine');p.add_argument('--download',action='store_true');p.add_argument('--fetch-only',action='store_true');p.add_argument('--wine',action='store_true');p.add_argument('--vst',action='store_true');p.add_argument('--browser',default=os.environ.get('CHROMIUM','/usr/bin/chromium'));p.add_argument('--out',type=Path,default=ROOT/'research/binary/evidence/qemu');args=p.parse_args();args.out.mkdir(parents=True,exist_ok=True)
 if args.vst:args.wine=True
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
 if args.fetch_only:
  print(json.dumps({'scope':'Verified source assets only; no guest or PE execution','imageCommit':manifest['commit'],'identities':identities}),flush=True);return
 driver_sha=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
 page_sha=hashlib.sha256(Path(__file__).with_name('qemu-wine-probe.html' if args.wine else 'qemu-probe.html').read_bytes()).hexdigest()
 wine_receipt=None
 if args.wine:
  wine_receipt=json.loads((args.assets/'webrack-wine-receipt.json').read_text());image=args.assets/'webrack-wine-initramfs.gz'
  if hashlib.sha256(image.read_bytes()).hexdigest()!=wine_receipt['initramfsSha256']:raise ValueError('Wine ramdisk differs from its build receipt')
  if args.vst and not wine_receipt.get('vstBuild'):raise ValueError('Build the VST fixture into the image before requesting --vst')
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
  browser=await pw.chromium.launch(executable_path=args.browser,headless=True,args=['--autoplay-policy=no-user-gesture-required'],ignore_default_args=['--disable-dev-shm-usage']);ctx=await browser.new_context(viewport={'width':1100,'height':850})
  await ctx.route('**/*',lambda route:route.continue_() if route.request.url.startswith(base+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
  page=await ctx.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));await page.goto(base+'/research/binary/'+('qemu-wine-probe.html' if args.wine else 'qemu-probe.html')+('?vst=1' if args.vst else ''))
  start=time.perf_counter();logged=False;sent=False;result={}
  for i in range(120):
   await asyncio.sleep(2)
   try:result=await asyncio.wait_for(page.evaluate('JSON.parse(JSON.stringify(qemuProbe))'),timeout=10)
   except Exception as error:result['error']=str(error);break
   text=result.get('transcript','')
   if result.get('error') or 'Kernel panic' in text:break
   if args.wine and 'WR-WINE-PROBE-END' in text:
    if wine_receipt.get('vstBuild',{}).get('exportsPCM'):
     try:
      await page.wait_for_function('qemuProbe.pcm || qemuProbe.pcmError',timeout=10000)
      result=await asyncio.wait_for(page.evaluate('JSON.parse(JSON.stringify(qemuProbe))'),timeout=5)
     except Exception as error:result['pcmWaitError']=str(error)
    break
   if not args.wine and not logged and 'login:' in text:await page.evaluate("terminalSend('root\\r')");logged=True
   if logged and not sent and ('# ' in text or '~ #' in text):
    await page.evaluate("terminalSend('printf \"WR-QEMU-CHECK\\\\n\"; uname -m; command -v wine || echo WR_NO_WINE; command -v wine64 || true; printf \"WR-QEMU-END\\\\n\"\\r')")
    sent=True
   if sent and 'WR_NO_WINE' in text and text.count('WR-QEMU-END')>1:break
   if i%10==0:print(json.dumps({'elapsed':round(time.perf_counter()-start,1),'transcriptCharacters':len(text),'pcmChunks':result.get('pcmChunks'),'tail':text[-1000:],'errors':errors}),flush=True)
  transcript=result.get('transcript','')
  result.update({'timestampUTC':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'recoveryRerun':True,'wallSeconds':time.perf_counter()-start,'browser':browser.version,'pageErrors':errors,'guestLoginObserved':logged,'probeCommandSent':sent,'wineQualified':False,'wineVersionObserved':'wine-9.17' in transcript,'wineConsoleQualified':'WR-WINE-COMMAND-STATUS=0' in transcript,'peSmokeQualified':'WR-X64-PE-SMOKE: Windows kernel32 imports executed' in transcript and 'WR-PE-SMOKE-STATUS=42' in transcript,'vstQualified':False,'imageCommit':manifest['commit'],'identities':identities,'wineReceipt':wine_receipt,'chromiumAllocationPolicy':'Playwright default --disable-dev-shm-usage removed; actual WASM heap backing was not measured'})
  result.update({'driverSha256':driver_sha,'pageSourceSha256':page_sha,'probeCompleted':'WR-WINE-PROBE-END' in transcript if args.wine else 'WR_NO_WINE' in transcript})
  if args.vst:
   plain=re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]','',transcript)
   cases=[json.loads(item) for item in re.findall(r'WR-X64-VST-CASE (\{[^\r\n]*\})',plain)]
   references={r['blockFrames']:r for r in wine_receipt['vstBuild']['nativeReferences']}
   for case in cases:case['referenceFingerprintMatches']=case.get('fnv1a32')==references.get(case.get('blockFrames'),{}).get('fnv1a32')
   passed=len(cases)==3 and {c.get('blockFrames') for c in cases}=={128,256,512} and all(c.get('passed') and c.get('referenceFingerprintMatches') for c in cases) and 'WR-VST-HOST-STATUS=0' in plain
   wall=result.get('vstProcessEndMs',0)-result.get('vstProcessStartMs',0)
   result.update({'vstCases':cases,'vstInstantiationQualified':bool(cases),'vstOfflineQualified':passed,'vstQualified':passed,'vstRealtimeQualified':False,'interactiveQualified':False,'offlineBrowserWallMsIncludingStartupAndReferenceIO':wall if wall>0 else None,'offlineBrowserThroughput':6000/wall if passed and wall>0 else None,'offlineFasterThanRealtime':passed and wall>0 and wall<6000})
   if wine_receipt['vstBuild'].get('exportsPCM'):
    try:
     pcm,independent=extract_pcm(transcript,references[256]);result['independentPCM']=independent
     result['browserPCMMatchesIndependent']=result.get('pcm',{}).get('sha256')==independent['sha256'] and result.get('pcm',{}).get('nonfinite')==independent['nonfinite']
     duration=result.get('pcmTransferEndMs',0)-result.get('pcmTransferStartMs',0)
     result['offlinePCMTransferWallMs']=duration if duration>0 else None
     result['returnedPCMQualified']=independent['referenceMatches'] and independent['nonfinite']==0 and result['browserPCMMatchesIndependent']
     # The deliberately corrupted reference is not a second audio deliverable.
     if not wine_receipt['vstBuild'].get('negativeOracle'):
      wave=float_wave(pcm);(args.out/'x64-render.wav').write_bytes(wave)
      result['wav']={'file':'x64-render.wav','bytes':len(wave),'sha256':hashlib.sha256(wave).hexdigest(),'format':'IEEE float32 stereo 48 kHz','durationSeconds':2}
     await page.wait_for_function('document.getElementById("audio").readyState >= 1 || document.getElementById("audio").error',timeout=10000)
     result['browserAudioFile']=await asyncio.wait_for(page.evaluate('(()=>{const a=document.getElementById("audio");return {readyState:a.readyState,duration:a.duration,paused:a.paused,volume:a.volume,error:a.error?{code:a.error.code,message:a.error.message}:null};})()'),timeout=5)
    except Exception as error:result['returnedPCMQualified']=False;result['pcmExtractionError']=str(error)
   negative=wine_receipt['vstBuild'].get('negativeOracle',False)
   if negative:
    by_block={c.get('blockFrames'):c for c in cases};bad=by_block.get(256,{})
    result['negativeOracleQualified']=len(cases)==3 and all(by_block.get(b,{}).get('passed') and by_block.get(b,{}).get('referenceFingerprintMatches') for b in (128,512)) and bad.get('passed') is False and bad.get('referenceFingerprintMatches') is False and abs(bad.get('maxAbsErrorPico',0)/1e12-.125)<1e-6 and 'WR-VST-HOST-STATUS=30' in plain and result.get('independentPCM',{}).get('sha256')==references[256].get('controlledMutation',{}).get('originalPcmSha256')
    result['expectedFailure']='One B256 reference sample, frame1000/channel0, was increased by0.125; B256 must fail, other blocks must pass, and actual PCM must still equal the original unmodified reference'
   else:result['negativeOracleQualified']=None
  result.pop('imageReceipt',None) # Same exact receipt is retained once as wineReceipt.
  name='qemu-vst64-offline' if args.vst else 'qemu-wine-console' if args.wine else 'qemu-preflight'
  try:await page.screenshot(path=str(args.out/(name+'.png')),full_page=True,timeout=10000)
  except Exception as error:result['screenshotError']=str(error)
  (args.out/(name+'.json')).write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({k:v for k,v in result.items() if k not in ('transcript','identities','wineReceipt')}),flush=True)
  try:await asyncio.wait_for(ctx.close(),timeout=5)
  except Exception:pass
  try:await asyncio.wait_for(browser.close(),timeout=5)
  except Exception:pass
 server.shutdown()
if __name__=='__main__':asyncio.run(main())
