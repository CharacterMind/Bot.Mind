"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const {spawn}=require("node:child_process");
const {once}=require("node:events");
const mock=http.createServer(async(req,res)=>{
 if(req.url!=="/v1/chat/completions"){res.writeHead(404).end();return}
 let body="";for await(const part of req)body+=part;
 mock.last=JSON.parse(body);
 res.writeHead(200,{"content-type":"text/event-stream"});
 res.write('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n');
 res.write('data: {"choices":[{"delta":{"content":" there!"}}]}\n\n');
 res.write('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}\n\n');
 res.end('data: [DONE]\n\n');
});
async function waitReady(port){
 for(let i=0;i<50;i++){try{const r=await fetch("http://127.0.0.1:"+port+"/api/health");if(r.ok)return}catch{}await new Promise(r=>setTimeout(r,100))}
 throw Error("server failed to start")
}
test("Bot.Mind self-hosted AI routes Opas and Opes, streams text and exact tokens",async()=>{
 await new Promise(r=>mock.listen(0,"127.0.0.1",r));
 const upstream=mock.address().port;
 const port=22000+Math.floor(Math.random()*20000);
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),AI_BASE_URL:"http://127.0.0.1:"+upstream+"/v1"},stdio:"pipe"});
 try{
  await waitReady(port);
  for(const tier of ["opas","opes"]){
   const response=await fetch("http://127.0.0.1:"+port+"/api/chat-stream",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({tier,message:"Hello",character:{name:"Poppy",personality:"Kind"},history:[]})});
   assert.equal(response.status,200);
   const raw=await response.text();
   assert.match(raw,/event: delta\ndata: /);
   assert.match(raw,/event: done\ndata: /);
   assert.match(raw,/"completionTokens":3/);
   assert.match(raw,/"reply":"Hello there!"/);
   assert.equal(mock.last.model,tier==="opas"?"botmind-opas":"botmind-opes");
  }
  const health=await (await fetch("http://127.0.0.1:"+port+"/api/health")).json();
  assert.deepEqual(health.tiers,["opas","opes"]);
 }finally{child.kill();mock.close()}
});
test("training dataset is valid original dialogue",()=>{
 const fs=require("node:fs");
 const rows=fs.readFileSync("training/poppy_examples.jsonl","utf8").trim().split("\n").map(JSON.parse);
 assert.ok(rows.length>=10);
 assert.ok(rows.every(x=>x.user&&x.assistant));
});
