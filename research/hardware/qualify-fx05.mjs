import {readFile,writeFile,mkdir,mkdtemp,open,rm} from "node:fs/promises";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {tmpdir,cpus,endianness} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {performance} from "node:perf_hooks";
import {FX05Delay,FX05_PRESETS,FX05_PROVENANCE} from "../../src/dsp/embedded-delay.js";

const root=fileURLToPath(new URL("../../",import.meta.url)),donor=path.resolve(process.argv[2]||path.join(root,"../donor-usbaudio"));
const out=path.join(root,"evidence/hardware"),directory="specimens/fx/FX-05-stereo-delay",compiler=process.env.CXX||"g++";
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
function run(command,args,options={}) {const result=spawnSync(command,args,{encoding:"utf8",timeout:30000,...options});if(result.error||result.status!==0)throw Error(`${command} failed: ${result.error?.message||result.stderr||result.stdout}`);return result.stdout.trim();}
if(endianness()!=="LE")throw Error("This evaluator currently writes little-endian host fixture buffers");
const commit=run("git",["-C",donor,"rev-parse","HEAD"]);
if(commit!==FX05_PROVENANCE.commit)throw Error("Donor checkout is not the exact authenticated commit");
const files={};
for(const name of ["dsp.hpp","LICENSE"]){
  const relative=`${directory}/${name}`,bytes=await readFile(path.join(donor,relative));
  const expected=spawnSync("git",["-C",donor,"show",`${commit}:${relative}`],{maxBuffer:1048576});
  if(expected.status!==0||!bytes.equals(expected.stdout))throw Error("Donor source differs from its pinned Git object");
  files[relative]={sha256:hash(bytes),bytes:bytes.length,gitBlob:run("git",["-C",donor,"rev-parse",`${commit}:${relative}`])};
}
if(files[`${directory}/dsp.hpp`].sha256!==FX05_PROVENANCE.sourceSha256||files[`${directory}/LICENSE`].sha256!==FX05_PROVENANCE.licenseSha256)throw Error("Pinned source/license hash mismatch");
const flags=["-std=c++17","-O2","-Wall","-Wextra","-Wpedantic","-Werror","-ffp-contract=off"];
const workspace=await mkdtemp(path.join(tmpdir(),"webrack-fx05-")),binary=path.join(workspace,"native");
const wrapper=path.join(root,"research/hardware/fx05-native-fixture.cpp");
const report={schema:"webrack-fx05-native-browser-reference/1",generatedAt:new Date().toISOString(),status:"FAIL",scope:"Exact PCM16 comparison against pinned scalar native DSP; no physical USB/ESP32 or real-time deadline claim",donor:{repository:"https://github.com/techrote/USBaudio-ESP32S3",commit,tree:run("git",["-C",donor,"rev-parse","HEAD^{tree}"]),files},source:{portSha256:hash(await readFile(path.join(root,"src/dsp/embedded-delay.js"))),wrapperSha256:hash(await readFile(wrapper)),evaluatorSha256:hash(await readFile(fileURLToPath(import.meta.url)))},environment:{node:process.version,platform:process.platform,arch:process.arch,cpu:cpus()[0]?.model,compiler:run(compiler,["--version"]).split("\n")[0],flags},comparison:{format:"stereo PCM16",sampleRate:48000,tolerancePcmCounts:0,controlArithmetic:"explicit float32; native FP contraction disabled"},cases:[],physicalExecution:"NOT-RUN",audibleListening:"NOT-RUN"};

const keys=["left_ms","right_ms","feedback","cross_feedback","wet","damping","input_gain","output_gain"];
const action=(frame,kind,values=[])=>({frame,kind,values:Array.from({length:9},(_,i)=>values[i]??0)});
const parameters=(frame,p)=>action(frame,2,[...keys.map(k=>p[k]??FX05_PRESETS[0][k]),p.interpolation||0]);
const preset=(index)=>[action(0,1,[index]),action(0,4)];
const cases=[
  {name:"silence",frames:4096,kind:"silence",actions:preset(0)},
  {name:"independent-stereo-impulses",frames:96000,kind:"impulses",actions:preset(0)},
  ...[0,1,2].map(index=>({name:`sweep-preset-${index}`,frames:96000,kind:"sweep",actions:preset(index)})),
  ...[128,256,512].map(block=>({name:`automation-and-bypass-${block}`,frames:48000,kind:"notes",block,actions:[parameters(0,{left_ms:10.03125,right_ms:13.072917,feedback:.61,wet:.82}),action(0,4),parameters(1105,{left_ms:91.71,right_ms:30.25,feedback:.72,cross_feedback:.91,wet:.63,damping:.77}),parameters(5001,{left_ms:1.01,right_ms:3.019,feedback:.86,wet:1,interpolation:1}),action(17000,3,[1]),action(18000,3,[0]),action(24001,1,[2]),action(40000,4)]})),
  {name:"exhaustive-stereo-bypass",frames:65536,kind:"codes",actions:[action(0,3,[1])]},
  {name:"invalid-controls-full-scale",frames:48000,kind:"limits",actions:[parameters(0,{left_ms:NaN,right_ms:Infinity,feedback:2,cross_feedback:-1,wet:-10,damping:Infinity,input_gain:NaN,output_gain:2}),action(0,4),parameters(17001,{left_ms:-1,right_ms:1e9,feedback:NaN,wet:1,damping:-.2})]},
  {name:"planar-pcm-conversion",frames:8192,kind:"float",format:1,actions:preset(1)},
  {name:"maximum-feedback-decay-120s",frames:5760000,kind:"decay",actions:[parameters(0,{left_ms:682.625,right_ms:682.625,feedback:.86,cross_feedback:.5,wet:1,damping:.98,input_gain:1,output_gain:1}),action(0,4)]}
];
function inputFor(c){
  const input=c.format?new Float32Array(c.frames*2):new Int16Array(c.frames*2);let seed=0x5eed1234,phase=0;
  const noise=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/4294967296*2-1;};
  for(let i=0;i<c.frames;i++){
    if(c.kind==="codes"){input[i*2]=i-32768;input[i*2+1]=32767-i;}
    else if(c.kind==="limits"){input[i*2]=i%2?32767:-32768;input[i*2+1]=Math.trunc(noise()*32768);}
    else if(c.kind==="decay"){if(i<1024){input[i*2]=Math.trunc(noise()*30000);input[i*2+1]=Math.trunc(noise()*30000);}}
    else if(c.kind==="sweep"){phase+=Math.PI*2*(20+15000*i/c.frames)/48000;input[i*2]=Math.round(Math.sin(phase)*14000);input[i*2+1]=Math.round(Math.sin(phase*.731)*12000);}
    else if(c.kind==="notes"){
      const note=[48,55,60,63][Math.floor(i/6000)%4],hz=440*2**((note-69)/12),envelope=Math.exp(-(i%6000)/2300);
      input[i*2]=Math.round((Math.sin(i*hz*Math.PI*2/48000)+.3*Math.sin(i*hz*Math.PI*4/48000))*envelope*10000);
      input[i*2+1]=Math.round(Math.sin(i*hz*1.5*Math.PI*2/48000)*envelope*12000);
    }else if(c.kind==="float"){input[i*2]=noise()*1.5;input[i*2+1]=noise()*1.5;}
  }
  if(c.kind==="impulses"){input[0]=16384;input[255]=-8192;}
  if(c.kind==="float")for(const [i,value]of [NaN,Infinity,-Infinity,1e-40,-1e-40,.5/32768,-.5/32768,1.5/32768,-1.5/32768].entries())input[i]=value;
  return input;
}
function apply(engine,a){
  if(a.kind===1)engine.setPreset(a.values[0]);
  else if(a.kind===2)engine.setParams({...Object.fromEntries(keys.map((key,i)=>[key,a.values[i]])),interpolation:a.values[8]});
  else if(a.kind===3)engine.setBypass(a.values[0]!==0);
  else engine.reset();
}
async function fixture(c,input,filename){
  const header=Buffer.alloc(24+c.actions.length*44);header.write("WRFX05A1");header.writeUInt32LE(c.frames,8);header.writeUInt32LE(c.actions.length,12);header.writeUInt32LE(c.block||128,16);header.writeUInt32LE(c.format||0,20);
  c.actions.forEach((a,i)=>{const at=24+i*44;header.writeUInt32LE(a.frame,at);header.writeUInt32LE(a.kind,at+4);a.values.forEach((value,j)=>header.writeFloatLE(value,at+8+j*4));});
  const file=await open(filename,"w");try{await file.write(header);await file.write(Buffer.from(input.buffer,input.byteOffset,input.byteLength));}finally{await file.close();}
}
try{
  run(compiler,[...flags,"-I",path.join(donor,directory),wrapper,"-o",binary]);
  for(const c of cases){
    const input=inputFor(c),inputFile=path.join(workspace,"input.fixture"),outputFile=path.join(workspace,"output.pcm16");await fixture(c,input,inputFile);
    const nativeStart=performance.now(),nativeStats=JSON.parse(run(binary,[inputFile,outputFile])),nativeElapsedMs=performance.now()-nativeStart;
    const nativeBytes=await readFile(outputFile),native=new Int16Array(nativeBytes.buffer,nativeBytes.byteOffset,nativeBytes.byteLength/2);
    const engine=new FX05Delay(),output=new Int16Array(c.frames*2),block=c.block||128;
    const inL=new Float32Array(block),inR=new Float32Array(block),outL=new Float32Array(block),outR=new Float32Array(block);
    let position=0,index=0;const start=performance.now();
    while(position<c.frames){
      while(index<c.actions.length&&c.actions[index].frame===position)apply(engine,c.actions[index++]);
      const next=index<c.actions.length?c.actions[index].frame:c.frames,size=Math.min(block,c.frames-position,next-position);
      if(c.format){for(let i=0;i<size;i++){inL[i]=input[(position+i)*2];inR[i]=input[(position+i)*2+1];}engine.processPlanar(inL,inR,outL,outR,size);for(let i=0;i<size;i++){output[(position+i)*2]=outL[i]*32768;output[(position+i)*2+1]=outR[i]*32768;}}
      else engine.process(input.subarray(position*2,(position+size)*2),output.subarray(position*2,(position+size)*2),size);
      position+=size;
    }
    const jsElapsedMs=performance.now()-start;let mismatches=0,maxDifference=0,squared=0,lastNonzero=-1;const firstMismatches=[];
    for(let i=0;i<output.length;i++){const difference=Math.abs(output[i]-native[i]);maxDifference=Math.max(maxDifference,difference);squared+=difference*difference;if(output[i])lastNonzero=i>>1;if(difference){mismatches++;if(firstMismatches.length<8)firstMismatches.push({sample:i,browser:output[i],native:native[i]});}}
    const row={name:c.name,frames:c.frames,blockFrames:block,inputFormat:c.format?"float32 planar boundary":"PCM16",inputSha256:hash(Buffer.from(input.buffer)),nativeOutputSha256:hash(nativeBytes),browserOutputSha256:hash(Buffer.from(output.buffer)),mismatchedSamples:mismatches,maximumDifferencePcmCounts:maxDifference,rmsDifferencePcmCounts:Math.sqrt(squared/output.length),firstMismatches,lastNonzeroFrame:lastNonzero,nativeStats,browserMaximumState:engine.maximumState(),offlineJsElapsedMs:jsElapsedMs,nativeProcessPlusFileIoMs:nativeElapsedMs};
    report.cases.push(row);console.log(`${c.name}: ${mismatches===0?"PASS":"FAIL"}, ${c.frames} frames, max difference ${maxDifference} PCM counts`);
    if(mismatches)throw Error(`Numerical mismatch in ${c.name}`);
    if(c.kind==="decay"&&(lastNonzero>=c.frames-1024||engine.maximumState()!==0))throw Error("Maximum-feedback tail did not decay to exact silence");
    if(nativeStats.subnormalState)throw Error("Native reference reported subnormal state");
    await rm(inputFile);await rm(outputFile);
  }
  report.status="PASS";
}catch(error){report.error=error.message;console.error(error.message);}
finally{await mkdir(out,{recursive:true});await writeFile(path.join(out,"fx05-native-comparison.json"),JSON.stringify(report,null,2)+"\n");await rm(workspace,{recursive:true,force:true});}
console.log(JSON.stringify({status:report.status,cases:report.cases.length,totalFrames:report.cases.reduce((n,c)=>n+c.frames,0),maximumDifferencePcmCounts:Math.max(...report.cases.map(c=>c.maximumDifferencePcmCounts)),physical:"NOT-RUN"},null,2));
if(report.status!=="PASS")process.exitCode=1;
