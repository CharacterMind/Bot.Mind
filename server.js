"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY = 16 * 1024;
const htmlPath = path.join(__dirname, "index.html");
const LIMIT=10000, WINDOW=5*60*60*1000, sessions=new Map();
function getSession(req,res){
 const match=(req.headers.cookie||"").match(/(?:^|;\s*)bm_session=([a-f0-9]{32})/);
 let id=match&&match[1];
 if(!id||!sessions.has(id)){
 id=crypto.randomBytes(16).toString("hex");
 sessions.set(id,{used:0,resetAt:null});
 res.setHeader("Set-Cookie","bm_session="+id+"; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000"+(req.headers["x-forwarded-proto"]==="https"?"; Secure":""));
 }
 const state=sessions.get(id);
 if(state.resetAt&&Date.now()>=state.resetAt){state.used=0;state.resetAt=null;}
 return state;
}
function usage(state){return {plan:"Free Plan",percentage:Math.min(100,Math.round(state.used/LIMIT*100)),resetAt:state.resetAt,limitReached:state.used>=LIMIT};}
function estimate(text){return Math.max(1,Math.ceil(Buffer.byteLength(String(text),"utf8")/4));}
setInterval(()=>{for(const [id,s] of sessions)if(s.resetAt&&Date.now()>s.resetAt+WINDOW)sessions.delete(id);},3600000).unref();

function json(res, status, value) {
  res.writeHead(status, {"Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
  res.end(JSON.stringify(value));
}
const AI_BASE_URL=process.env.AI_BASE_URL||"";
const AI_MODEL=process.env.AI_MODEL||"Qwen/Qwen2.5-0.5B-Instruct";
const AI_API_KEY=process.env.AI_API_KEY||"";
function persona(character){
 const name=String(character.name||"Character").slice(0,80);
 const personality=String(character.personality||"Friendly").slice(0,1200);
 return "You are roleplaying as "+name+". Stay consistent with the character. Respond naturally, thoughtfully and personally to the user's messages. Remember relevant details from the provided conversation, but never pretend you remember anything not included. Do not speak for the user. Character description: "+personality;
}
async function streamChat(req,res,data,state){
 if(!AI_API_KEY)return json(res,503,{error:"Real AI is not configured yet. The owner must add AI_API_KEY in Render's environment settings. No scripted replies are used."});
 if(state.used>=LIMIT)return json(res,429,{error:"Session limit reached. Please wait for your reset.",usage:usage(state)});
 const character=data.character&&typeof data.character==="object"?data.character:{};
 const past=Array.isArray(data.history)?data.history.slice(-20):[];
 const messages=[{role:"system",content:persona(character)},...past.filter(x=>x&&(x.from==="me"||x.from==="bot")&&typeof x.text==="string").map(x=>({role:x.from==="me"?"user":"assistant",content:x.text.slice(0,3000)}))];
 if(messages[messages.length-1]?.role!=="user"||messages[messages.length-1]?.content!==data.message)messages.push({role:"user",content:data.message});
 const endpoint=AI_BASE_URL.replace(/\/$/,"")+"/chat/completions";
 let upstream;
 try{
  upstream=await fetch(endpoint,{method:"POST",headers:{...(AI_API_KEY?{"Authorization":"Bearer "+AI_API_KEY}:{}),"Content-Type":"application/json"},body:JSON.stringify({model:AI_MODEL,messages,stream:true,stream_options:{include_usage:true},temperature:0.8,max_tokens:700}),signal:AbortSignal.timeout(90000)});
 }catch{return json(res,502,{error:"Could not connect to the AI provider."})}
 if(!upstream.ok){const detail=(await upstream.text()).slice(0,300);return json(res,502,{error:"AI provider error ("+upstream.status+"): "+detail})}
 res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-cache, no-transform","Connection":"keep-alive","X-Accel-Buffering":"no"});
 const emit=(kind,payload)=>res.write("event: "+kind+"\\ndata: "+JSON.stringify(payload)+"\\n\\n");
 let output="",actualUsage=null,buffer="";
 try{
  for await(const chunk of upstream.body){
   buffer+=new TextDecoder().decode(chunk,{stream:true});
   let pos;
   while((pos=buffer.indexOf("\\n"))!==-1){
    const line=buffer.slice(0,pos).trim();buffer=buffer.slice(pos+1);
    if(!line.startsWith("data:"))continue;
    const raw=line.slice(5).trim();if(raw==="[DONE]")continue;
    let event;try{event=JSON.parse(raw)}catch{continue}
    const delta=event.choices?.[0]?.delta?.content;
    if(typeof delta==="string"&&delta){output+=delta;emit("delta",{text:delta})}
    if(event.usage&&Number.isFinite(event.usage.total_tokens))actualUsage=event.usage;
   }
  }
  if(!output)throw new Error("AI returned no text");
  if(actualUsage){
   if(!state.resetAt)state.resetAt=Date.now()+WINDOW;
   state.used=Math.min(LIMIT,state.used+actualUsage.total_tokens);
  }
  emit("done",{reply:output,completionTokens:actualUsage?.completion_tokens??null,promptTokens:actualUsage?.prompt_tokens??null,usage:usage(state),exact:!!actualUsage});
 }catch(err){emit("error",{error:"Generation interrupted. Please retry."})}
 res.end();
}
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (req.method === "GET" && pathname === "/api/usage") return json(res,200,usage(getSession(req,res)));
  if (req.method === "GET" && pathname === "/api/health") return json(res, 200, {ok:true, app:"Bot.Mind", engine:AI_BASE_URL?"self-hosted-ai":"not-configured"});
  if (req.method === "POST" && pathname === "/api/chat-stream") {
   if(!(req.headers["content-type"]||"").startsWith("application/json"))return json(res,415,{error:"Send JSON"});
   let body="";req.on("data",c=>{body+=c;if(body.length>MAX_BODY)req.destroy()});
   req.on("end",()=>{
    let data;try{data=JSON.parse(body)}catch{return json(res,400,{error:"Invalid JSON"})}
    if(typeof data.message!=="string"||!data.message.trim()||data.message.length>2000)return json(res,400,{error:"Message must contain 1–2000 characters"});
    streamChat(req,res,data,getSession(req,res)).catch(()=>{if(!res.headersSent)json(res,500,{error:"AI request failed"});else res.end()});
   });return;
  }
  if (req.method === "GET" && pathname === "/images/poppy.png") {
    const imagePath=path.join(__dirname,"images","poppy.png");
    return fs.readFile(imagePath,(err,data)=>{
      if(err)return json(res,404,{error:"Poppy portrait has not been uploaded yet"});
      res.writeHead(200,{"Content-Type":"image/png","Cache-Control":"public, max-age=3600","X-Content-Type-Options":"nosniff"});
      res.end(data);
    });
  }
  if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    return fs.readFile(htmlPath, (err, data) => {
      if (err) return json(res, 500, {error:"Unable to load website"});
      res.writeHead(200, {"Content-Type":"text/html; charset=utf-8", "X-Content-Type-Options":"nosniff"});
      res.end(data);
    });
  }
  return json(res, 404, {error:"Not found"});
});
server.listen(PORT, "0.0.0.0", () => console.log("Bot.Mind running on port " + PORT));
