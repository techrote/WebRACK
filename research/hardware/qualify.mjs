import {readFile,readdir,mkdir,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import os from "node:os";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
import {PcmRing,ClockDriftEstimator,pcmPayloadBudget} from "../../src/hardware/buffering.js";
import {ManifestDevice} from "../../src/hardware/serial.js";
import {SimulatedTransport} from "../../src/hardware/simulator.js";
const root=new URL("../../",import.meta.url),out=new URL("evidence/hardware/",root);
await mkdir(out,{recursive:true});
const sourceFiles={};
for(const name of (await readdir(new URL("src/hardware/",root))).sort()){
  const bytes=await readFile(new URL("src/hardware/"+name,root));sourceFiles["src/hardware/"+name]={bytes:bytes.byteLength,sha256:createHash("sha256").update(bytes).digest("hex")};
}
const quantile=(values,q)=>values[Math.min(values.length-1,Math.floor(q*values.length))];
const timing=[],rawTiming=["block_frames,iteration,push_pull_ms"];
for(const blockFrames of [128,256,512]){
  const ring=new PcmRing({capacityFrames:2048,channels:2}),input=new Float32Array(blockFrames*2),output=new Float32Array(blockFrames*2),times=[];
  for(let i=0;i<input.length;i++)input[i]=Math.sin(i*.047)*.2;
  for(let iteration=0;iteration<10500;iteration++){
    const start=performance.now();ring.push(input);ring.pull(output);const elapsed=performance.now()-start;
    if(iteration>=500){times.push(elapsed);rawTiming.push(`${blockFrames},${iteration-500},${elapsed}`);}
  }
  assert.deepEqual([...output],[...input]);times.sort((a,b)=>a-b);
  timing.push({blockFrames,channels:2,iterations:10000,warmupIterations:500,operation:"ring push plus pull",clockMs:"host performance.now",p50Ms:quantile(times,.5),p95Ms:quantile(times,.95),p99Ms:quantile(times,.99),maximumMs:times.at(-1),budgetAt48kMs:blockFrames/48,exceededNominalBudget:times.filter(v=>v>blockFrames/48).length,scope:"Node host microbenchmark; not an AudioWorklet or USB deadline observation",counters:ring.stats});
}
const clockCases=[];
for(const ppm of [-200,0,200]){
  for(const jitterMs of [0,2]){
    const estimator=new ClockDriftEstimator({capacity:64});const rows=[];
    for(let i=0;i<601;i++){
      const timestamp=i*1000+jitterMs*Math.sin(i*1.618),sample=(0xffff0000+Math.round(i*48000*(1+ppm/1e6)))>>>0;
      const observation=estimator.observe(timestamp,sample);if(i%20===0||i===600)rows.push({i,hostMs:timestamp,deviceCounter:sample,...observation});
    }
    const final=estimator.estimate();assert.ok(Math.abs(final.ppm-ppm)<5);
    clockCases.push({truthPpm:ppm,timestampJitterMs:jitterMs,simulatedDurationSeconds:600,final,rows});
  }
}
const transportCases=[];
for(const chunkSize of [1,17,4096]){
  const transport=new SimulatedTransport({chunkSize}),device=new ManifestDevice(transport,{simulated:true});await device.connect();const start=performance.now();
  for(let i=0;i<1000;i++)await device.setParameter("tone",80+i*7);
  const elapsed=performance.now()-start;assert.equal((await device.getState()).tone,7073);
  transportCases.push({chunkSize,parameterRoundTrips:1000,elapsedMs:elapsed,roundTripsPerSecond:1000000/elapsed,scope:"In-process deterministic transport; not serial throughput",rpc:device.session.stats,framing:device.session.decoder.stats});await device.disconnect();
}
const report={schema:"webrack-hardware-qualification/1",generatedAt:new Date().toISOString(),status:"PASS",environment:{platform:process.platform,arch:process.arch,node:process.version,cpu:os.cpus()[0]?.model,logicalCpus:os.cpus().length},sourceFiles,timing,clockCases,transportCases,payloadBudget:pcmPayloadBudget({duplex:true}),physicalSerial:"NOT-RUN",physicalHid:"NOT-RUN",physicalUsbAudio:"NOT-RUN",latencyCompensation:"not physically measured",activeAsrc:"not implemented; browser/OS owns UAC resampling"};
await writeFile(new URL("numerical-result.json",out),JSON.stringify(report,null,2)+"\n");
await writeFile(new URL("timing-raw.csv",out),rawTiming.join("\n")+"\n");
console.log(JSON.stringify({status:report.status,timing:timing.map(({blockFrames,p50Ms,p99Ms,maximumMs,exceededNominalBudget})=>({blockFrames,p50Ms,p99Ms,maximumMs,exceededNominalBudget})),clockCases:clockCases.map(c=>({truthPpm:c.truthPpm,jitterMs:c.timestampJitterMs,estimatedPpm:c.final.ppm})),transportCases:transportCases.map(c=>({chunkSize:c.chunkSize,parameterRoundTrips:c.parameterRoundTrips,elapsedMs:c.elapsedMs})),physical:"NOT-RUN"},null,2));
