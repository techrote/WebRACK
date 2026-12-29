// Dependency-free Node alternative to the built-in Windows PowerShell launcher.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawn} from "node:child_process";
export const root=fileURLToPath(new URL("../",import.meta.url));
const mime={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".mjs":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".json":"application/json",".wasm":"application/wasm",".svg":"image/svg+xml",".png":"image/png",".webp":"image/webp",".wav":"audio/wav",".txt":"text/plain; charset=utf-8",".md":"text/plain; charset=utf-8"};
export function createServer({isolated=true,directory=root}={}){
  const served=fs.realpathSync(directory);
  return http.createServer((req,res)=>{
    const headers={"Cross-Origin-Resource-Policy":"same-origin","X-Content-Type-Options":"nosniff","Cache-Control":"no-cache"};
    if(isolated)Object.assign(headers,{"Cross-Origin-Opener-Policy":"same-origin","Cross-Origin-Embedder-Policy":"require-corp"});
    const fail=(status,message)=>{res.writeHead(status,{...headers,"Content-Type":"text/plain"});res.end(message);};
    if(req.method!=="GET"&&req.method!=="HEAD")return fail(405,"GET or HEAD required");
    let relative;
    try{relative=decodeURIComponent((req.url||"/").split("?")[0]);}catch{return fail(400,"Malformed URL");}
    if(relative.includes("\\")||relative.includes("\0")||relative.split("/").some(p=>p.startsWith(".")))return fail(403,"Path not served");
    const candidate=path.resolve(served,"."+relative+(relative.endsWith("/")?"index.html":""));
    if(!candidate.startsWith(served+path.sep))return fail(403,"Path outside evaluator");
    fs.realpath(candidate,(error,full)=>{
      if(error)return fail(404,"File not found");
      if(!full.startsWith(served+path.sep))return fail(403,"Path outside evaluator");
      fs.stat(full,(error,stat)=>{
        if(error||!stat.isFile())return fail(404,"File not found");
        res.writeHead(200,{...headers,"Content-Type":mime[path.extname(full)]||"application/octet-stream","Content-Length":stat.size});
        if(req.method==="HEAD")return res.end();
        const stream=fs.createReadStream(full);stream.on("error",()=>res.destroy());stream.pipe(res);
      });
    });
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2),index=args.indexOf("--port"),port=index<0?8086:Number(args[index+1]);
  const server=createServer({isolated:!args.includes("--plain")});
  server.on("error",e=>{console.error(e.message);process.exitCode=1;});
  server.listen(port,"127.0.0.1",()=>{
    const url=`http://127.0.0.1:${server.address().port}/`;
    console.log(`WebRACK / Experimental / Draft / HOLD\n${url}\nLoopback only. Ctrl+C stops the server.`);
    if(args.includes("--open")){
      const [command,openArgs]=process.platform==="win32"?["cmd",["/c","start","",url]]:process.platform==="darwin"?["open",[url]]:["xdg-open",[url]];
      const child=spawn(command,openArgs,{stdio:"ignore",detached:true});child.on("error",()=>{});child.unref();
    }
  });
}
