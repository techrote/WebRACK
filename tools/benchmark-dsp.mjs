// Offline CPU service measurements, never a claim of real-time glitch freedom.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {execFileSync} from "node:child_process";
import {defaultProject,makeNode,cable} from "../src/graph.js";
import {RackDSP} from "../src/dsp/core.js";
const args=process.argv.slice(2),opt=(key,fallback)=>{const i=args.indexOf(key);return i<0?fallback:args[i+1];};
const seconds=Number(opt("--seconds",15)),out=opt("--out",null);
if(!Number.isFinite(seconds)||seconds<1||seconds>180)throw Error("Use 1..180 simulated seconds");
const percentile=(a,p)=>a[Math.min(a.length-1,Math.floor((a.length-1)*p))];
const cases=[{name:"factory-nine-devices",project:defaultProject()}];
const stress=defaultProject();for(let i=0;i<3;i++){const n=makeNode("poly"+i,i%2?"fm":"synth");n.pattern=Array.from({length:16},()=>[48,52,55,60,64,67,72,76]);n.params.level=.03;stress.nodes.push(n);stress.edges.push(cable(n.id,"out"));}cases.push({name:"polyphonic-twelve-devices",project:stress});
const report={kind:"offline-service-time",source:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),timestamp:new Date().toISOString(),node:process.version,platform:process.platform,cpu:os.cpus()[0]?.model,logicalCPUs:os.cpus().length,sampleRate:48000,seconds,qualification:"Offline service distributions on a shared host; deadline exceedances are not live audio xruns, and no end-to-end latency is measured.",cases:[]};
for(const c of cases)for(const blockSize of [128,256,512]){
  const t0=performance.now(),dsp=new RackDSP(c.project,48000),a=new Float32Array(blockSize),b=new Float32Array(blockSize),initMs=performance.now()-t0;
  let peak=0,squares=0;for(let i=0;i<Math.ceil(48000/blockSize);i++)dsp.render(a,b);
  const times=[],blocks=Math.ceil(seconds*48000/blockSize),before=process.memoryUsage(),cpu=process.cpuUsage(),wall=performance.now();
  for(let i=0;i<blocks;i++){const start=performance.now();dsp.render(a,b);times.push(performance.now()-start);for(let k=0;k<blockSize;k++){peak=Math.max(peak,Math.abs(a[k]),Math.abs(b[k]));squares+=(a[k]*a[k]+b[k]*b[k])*.5;}}
  const elapsed=performance.now()-wall,cpuUsed=process.cpuUsage(cpu),sorted=[...times].sort((a,b)=>a-b),deadlineMs=blockSize/48000*1000;
  report.cases.push({name:c.name,devices:c.project.nodes.length,blockSize,blocks,deadlineMs,initMs,p50Ms:percentile(sorted,.5),p95Ms:percentile(sorted,.95),p99Ms:percentile(sorted,.99),maxMs:sorted.at(-1),offlineDeadlineExceedances:times.filter(t=>t>deadlineMs).length,elapsedMs:elapsed,realTimeFactor:seconds*1000/elapsed,cpuUserMs:cpuUsed.user/1000,cpuSystemMs:cpuUsed.system/1000,rssDeltaBytes:process.memoryUsage().rss-before.rss,peak,rms:Math.sqrt(squares/(blocks*blockSize)),nonFinite:dsp.stats.nonFinite,eventDrops:dsp.stats.eventDrops,clipped:dsp.stats.clipped,blockServiceMs:times});
}
if(out){fs.mkdirSync(path.dirname(path.resolve(out)),{recursive:true});fs.writeFileSync(out,JSON.stringify(report,null,2)+"\n");}
console.log(JSON.stringify({...report,cases:report.cases.map(({blockServiceMs,...c})=>c)},null,2));
