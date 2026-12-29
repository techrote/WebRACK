import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import http from "node:http";
import {createServer} from "../tools/serve.mjs";
const request=(port,path,method="GET")=>new Promise((resolve,reject)=>{const req=http.request({hostname:"127.0.0.1",port,path,method},res=>{let body="";res.setEncoding("utf8");res.on("data",c=>body+=c);res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,body}));});req.on("error",reject);req.end();});
test("loopback server serves modules with isolation and refuses hidden/traversal paths",async t=>{
  const s=createServer();s.listen(0,"127.0.0.1");await once(s,"listening");t.after(()=>s.close());const port=s.address().port;
  const index=await request(port,"/");assert.equal(index.status,200);assert.match(index.body,/WebRACK/);assert.equal(index.headers["cross-origin-opener-policy"],"same-origin");assert.equal(index.headers["cross-origin-embedder-policy"],"require-corp");
  const js=await request(port,"/src/graph.js");assert.match(js.headers["content-type"],/javascript/);
  for(const path of ["/.git/config","/%2e%2e/etc/passwd","/src%5c..%5cREADME.md"]){assert.equal((await request(port,path)).status,403);}
  assert.equal((await request(port,"/missing")).status,404);assert.equal((await request(port,"/","POST")).status,405);assert.equal((await request(port,"/","HEAD")).body,"");
});
test("plain server deliberately omits COOP/COEP for reference qualification",async t=>{
  const s=createServer({isolated:false});s.listen(0,"127.0.0.1");await once(s,"listening");t.after(()=>s.close());const reply=await request(s.address().port,"/");assert.equal(reply.status,200);assert.equal(reply.headers["cross-origin-opener-policy"],undefined);assert.equal(reply.headers["cross-origin-embedder-policy"],undefined);
});
