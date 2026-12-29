import {writeFile,mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {factoryProject,FACTORY_NAMES} from '../src/factories.js';
import {renderOffline,encodeWav} from '../src/dsp/core.js';
const out=path.resolve(process.argv[2]||'dist/factory-audio');await mkdir(out,{recursive:true});
const results=[],sha256=value=>createHash('sha256').update(value).digest('hex');
let sourceCommit=null;try{sourceCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();}catch{}
const sourceFilesSHA256={};for(const name of ['src/factories.js','src/graph.js','src/dsp/core.js','src/dsp/embedded-delay.js','tools/render-factories.mjs'])sourceFilesSHA256[name]=sha256(await readFile(name));
for(const name of FACTORY_NAMES){
  const project=factoryProject(name),rendered=renderOffline(project,{seconds:60/project.tempo*16,sampleRate:48000,blockSize:128});
  let peak=0,squares=0;for(let i=0;i<rendered.left.length;i++){peak=Math.max(peak,Math.abs(rendered.left[i]),Math.abs(rendered.right[i]));squares+=rendered.left[i]**2+rendered.right[i]**2;}
  const description=JSON.stringify(project,null,2)+'\n',wav=new Uint8Array(encodeWav(rendered));
  await writeFile(path.join(out,name+'.webrack.json'),description);await writeFile(path.join(out,name+'.wav'),wav);
  results.push({factory:name,name:project.name,sampleRate:48000,frames:rendered.left.length,peak,rms:Math.sqrt(squares/(2*rendered.left.length)),stats:rendered.stats,projectSHA256:sha256(description),wavSHA256:sha256(wav),wavBytes:wav.byteLength});
}
await writeFile(path.join(out,'factory-render-report.json'),JSON.stringify({scope:'Deterministic native DSP rendering, not an acoustic listening assessment',timestampUTC:new Date().toISOString(),sourceCommit,sourceFilesSHA256,results},null,2)+'\n');console.log(JSON.stringify(results,null,2));
