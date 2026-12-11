import {writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {factoryProject,FACTORY_NAMES} from '../src/factories.js';
import {renderOffline,encodeWav} from '../src/dsp/core.js';
const out=path.resolve(process.argv[2]||'dist/factory-audio');await mkdir(out,{recursive:true});
const results=[];
for(const name of FACTORY_NAMES){
  const project=factoryProject(name),rendered=renderOffline(project,{seconds:60/project.tempo*16,sampleRate:48000,blockSize:128});
  let peak=0,squares=0;for(let i=0;i<rendered.left.length;i++){peak=Math.max(peak,Math.abs(rendered.left[i]),Math.abs(rendered.right[i]));squares+=rendered.left[i]**2+rendered.right[i]**2;}
  await writeFile(path.join(out,name+'.webrack.json'),JSON.stringify(project,null,2)+'\n');await writeFile(path.join(out,name+'.wav'),new Uint8Array(encodeWav(rendered)));
  results.push({factory:name,name:project.name,sampleRate:48000,frames:rendered.left.length,peak,rms:Math.sqrt(squares/(2*rendered.left.length)),stats:rendered.stats});
}
await writeFile(path.join(out,'factory-render-report.json'),JSON.stringify({scope:'Deterministic native DSP rendering, not an acoustic listening assessment',results},null,2)+'\n');console.log(JSON.stringify(results,null,2));
