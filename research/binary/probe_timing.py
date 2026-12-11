#!/usr/bin/env python3
"""Measure actual VST3 onset against an independent AudioWorklet render clock.

This is an internal browser timeline experiment, not physical output latency.
Only the pinned redistributable PoCSynth fixture is loaded in the WASM guest.
"""
import argparse, asyncio, http.server, json, os, threading, time
from functools import partial
from pathlib import Path
from playwright.async_api import async_playwright

ROOT=Path(__file__).resolve().parents[2]
EXPERIMENT=r"""async () => {
  const {EmulatedVST}=await import('/src/backends/binary.js');
  const ctx=new AudioContext({sampleRate:48000}),records=[];
  const backend=new EmulatedVST();
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const worklet=`class Capture extends AudioWorkletProcessor {
    constructor(){super();this.arm=null;this.port.onmessage=({data})=>{this.arm={...data,first:null,peak:0,nonfinite:0,nonzeroBeforeTarget:0};};}
    process(inputs,outputs){
      for(const channel of outputs[0])channel.fill(0);
      const arm=this.arm,input=inputs[0]?.[0];if(!arm||!input)return true;
      for(let i=0;i<input.length;i++){
        const frame=currentFrame+i;if(frame<arm.start||frame>=arm.end)continue;
        const value=input[i];if(!Number.isFinite(value)){arm.nonfinite++;continue;}
        arm.peak=Math.max(arm.peak,Math.abs(value));
        if(Math.abs(value)>1e-7){if(arm.first===null)arm.first=frame;if(frame<arm.target)arm.nonzeroBeforeTarget++;}
      }
      if(currentFrame+input.length>=arm.end){this.port.postMessage(arm);this.arm=null;}
      return true;
    }
  }registerProcessor('binary-timing-capture',Capture);`;
  try{
    await Promise.race([ctx.resume(),delay(8000).then(()=>{throw Error('AudioContext resume timeout');})]);
    const url=URL.createObjectURL(new Blob([worklet],{type:'text/javascript'}));
    try{await ctx.audioWorklet.addModule(url);}finally{URL.revokeObjectURL(url);}
    await backend.boot();
    for(const blockFrames of [128,256,512]){
      const description=await backend.load({plugin:'PoCSynth.vst3',sampleRate:ctx.sampleRate,blockFrames});
      const node=await backend.createAudioNode(ctx,{latencyFrames:4096,sequence:false});
      const capture=new AudioWorkletNode(ctx,'binary-timing-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]});
      node.connect(capture).connect(ctx.destination);
      const target=Math.ceil(ctx.currentTime*ctx.sampleRate+24000)+37;
      let timer;const captured=new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(Error('Capture deadline exceeded')),4000);
        capture.port.onmessage=({data})=>{clearTimeout(timer);resolve(data);};
      });
      capture.port.postMessage({start:target-256,end:target+4096,target});
      // Deliberately submit the later event first to exercise sorted insertion.
      backend.note(60,false,0,{when:(target+2400)/ctx.sampleRate});
      backend.note(60,true,90,{when:target/ctx.sampleRate});
      const measured=await captured;await delay(600);
      const stream=backend.metrics.stream;
      const onsetOffsetFrames=measured.first===null?null:measured.first-target;
      const pass=onsetOffsetFrames===0&&measured.nonzeroBeforeTarget===0&&measured.nonfinite===0&&stream?.lateEventCount===0&&stream?.droppedEvents===0;
      records.push({plugin:description.name,blockFrames,latencyFrames:4096,sampleRate:ctx.sampleRate,targetContextFrame:target,...measured,onsetOffsetFrames,stream,pass});
      backend.allNotesOff();await delay(150);capture.disconnect();capture.port.close();await backend.unload();
    }
    return {records,allPassed:records.every(r=>r.pass),bootMs:backend.metrics.bootMs,scope:'Exact internal AudioContext render frames; no physical output or sustained reliability claim'};
  }finally{backend.dispose();await Promise.race([ctx.close(),delay(2000)]);}
}"""

async def main():
    p=argparse.ArgumentParser();p.add_argument('--runtime',type=Path,default=ROOT/'optional/vstloader');p.add_argument('--browser',default=os.environ.get('CHROMIUM','/usr/bin/chromium'));p.add_argument('--out',type=Path,default=ROOT/'research/binary/evidence/timing.json');a=p.parse_args()
    class Handler(http.server.SimpleHTTPRequestHandler):
        def translate_path(self,path):
            if path.startswith('/optional/vstloader/'):
                target=(a.runtime/path.split('?',1)[0].removeprefix('/optional/vstloader/')).resolve()
                return str(target) if target.is_relative_to(a.runtime.resolve()) else '/dev/null'
            return super().translate_path(path)
        def end_headers(self):
            self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');super().end_headers()
        def log_message(self,*_):pass
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=ROOT));threading.Thread(target=server.serve_forever,daemon=True).start();base=f'http://127.0.0.1:{server.server_port}'
    result={'timestampUTC':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'recoveryRerun':True};started=time.perf_counter();errors=[]
    try:
        async with async_playwright() as pw:
            browser=await pw.chromium.launch(executable_path=a.browser,headless=True,args=['--autoplay-policy=no-user-gesture-required'],ignore_default_args=['--disable-dev-shm-usage'])
            result['browser']=browser.version;context=await browser.new_context()
            await context.route('**/*',lambda route:route.continue_() if route.request.url.startswith(base+'/') or route.request.url.startswith(('blob:','data:')) else route.abort())
            page=await context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));await page.goto(base+'/research/binary/index.html')
            try:result.update(await asyncio.wait_for(page.evaluate(EXPERIMENT),240))
            except Exception as e:result.update({'error':str(e),'allPassed':False})
            await context.close();await browser.close()
    finally:
        server.shutdown();result.update({'wallSeconds':time.perf_counter()-started,'pageErrors':errors});a.out.parent.mkdir(parents=True,exist_ok=True);a.out.write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result),flush=True)
    if not result.get('allPassed'):raise SystemExit(1)

if __name__=='__main__':asyncio.run(main())
