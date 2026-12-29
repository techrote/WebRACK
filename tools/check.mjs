import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
const roots=["src","test","tools","research"];
let count=0;
function visit(dir){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    const name=path.join(dir,entry.name);
    if(entry.isDirectory())visit(name);
    else if(/\.(m?js)$/.test(name)){
      const check=spawnSync(process.execPath,["--check",name],{encoding:"utf8"});
      if(check.status!==0){process.stderr.write(check.stderr);process.exitCode=1;}count++;
    }
  }
}
for(const dir of roots)if(fs.existsSync(dir))visit(dir);
console.log(`Syntax checked ${count} JavaScript modules`);
