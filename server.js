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
function usage(state,isOwner=false){return isOwner?{plan:"Owner · Unlimited Chats",percentage:0,resetAt:null,limitReached:false,providerLimitsMayApply:true}:{plan:"Free Plan",percentage:Math.min(100,Math.round(state.used/LIMIT*100)),resetAt:state.resetAt,limitReached:state.used>=LIMIT,providerLimitsMayApply:true};}
const CALL_WINDOW_MS=3*60*60*1000,CALL_ALLOWANCE_MS=60*60*1000;
const callSessions=new Map();
function callKey(req,res){const user=accountFor(req);if(user?.sub)return "user:"+user.sub;const state=getSession(req,res);return "session:"+[...sessions.entries()].find(([,v])=>v===state)?.[0]}
function callStatus(key,action="status"){
 const now=Date.now();let c=callSessions.get(key);
 if(!c){c={start:now,used:0,active:false,last:now};callSessions.set(key,c)}
 if(now-c.start>=CALL_WINDOW_MS){c.start=now;c.used=0;c.active=false;c.last=now}
 if(c.active){c.used=Math.min(CALL_ALLOWANCE_MS,c.used+Math.max(0,Math.min(now-c.last,30000)));c.last=now}
 if(c.used>=CALL_ALLOWANCE_MS)c.active=false;
 if(action==="start"&&c.used<CALL_ALLOWANCE_MS){c.active=true;c.last=now}
 if(action==="end")c.active=false;
 return {active:c.active,usedMs:Math.round(c.used),remainingMs:Math.max(0,Math.round(CALL_ALLOWANCE_MS-c.used)),percentage:Math.min(100,Math.floor(c.used/CALL_ALLOWANCE_MS*100)),resetAt:c.start+CALL_WINDOW_MS,limitReached:c.used>=CALL_ALLOWANCE_MS,windowMs:CALL_WINDOW_MS,allowanceMs:CALL_ALLOWANCE_MS};
}
function estimate(text){return Math.max(1,Math.ceil(Buffer.byteLength(String(text),"utf8")/4));}
setInterval(()=>{for(const [id,s] of sessions)if(s.resetAt&&Date.now()>s.resetAt+WINDOW)sessions.delete(id);},3600000).unref();

function json(res, status, value) {
  res.writeHead(status, {"Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
  res.end(JSON.stringify(value));
}
const AI_BASE_URL=process.env.AI_BASE_URL||"";
const AI_MODELS={opas:process.env.OPAS_MODEL||"botmind-opas",opes:process.env.OPES_MODEL||"botmind-opes"};
const AI_API_KEY=process.env.AI_API_KEY||"";
const DEFAULT_TIER="opas";
const GOOGLE_CLIENT_ID=process.env.GOOGLE_CLIENT_ID||"";
const OWNER_EMAIL="support.botmind@gmail.com";
// Stateless, HMAC-authenticated cookie survives Render restarts and deploys.
const AUTH_SECRET=process.env.BM_AUTH_SECRET||"";
const AUTH_MAX_AGE=7*24*60*60*1000;
const revokedTokens=new Map();
function parseCookie(req,name){
 const escaped=name.replace(/[.*+?^$\{\}()|[\]\\]/g,"\\$&");
 const m=(req.headers.cookie||"").match(new RegExp("(?:^|;\\s*)"+escaped+"=([^;]+)"));
 return m?m[1]:null;
}
function signSession(user){
 if(!AUTH_SECRET)throw Error("BM_AUTH_SECRET must be configured");
 const payload=Buffer.from(JSON.stringify({user,expires:Date.now()+AUTH_MAX_AGE})).toString("base64url");
 const sig=crypto.createHmac("sha256",AUTH_SECRET).update(payload).digest("base64url");
 return payload+"."+sig;
}
function verifySession(token){
 if(!AUTH_SECRET||!token||token.length>4096)return null;
 const parts=token.split(".");
 if(parts.length!==2)return null;
 const [payload,sig]=parts;
 const expected=crypto.createHmac("sha256",AUTH_SECRET).update(payload).digest();
 let actual;try{actual=Buffer.from(sig,"base64url")}catch{return null}
 if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return null;
 try{
  const data=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"));
  if(!data.user||!data.user.id||!Number.isFinite(data.expires)||data.expires<=Date.now())return null;
  if(revokedTokens.has(sig))return null;
  return data.user;
 }catch{return null}
}
function accountFor(req){return verifySession(parseCookie(req,"bm_auth"))}
setInterval(()=>{for(const [sig,expiry] of revokedTokens)if(expiry<Date.now())revokedTokens.delete(sig)},3600000).unref();
function readJsonBody(req,res,done){
 let raw="";req.on("data",c=>{raw+=c;if(Buffer.byteLength(raw)>8192)req.destroy()});
 req.on("end",()=>{try{done(JSON.parse(raw))}catch{json(res,400,{error:"Invalid JSON"})}});
}

function persona(character){
 const name=String(character.name||"Character").slice(0,80);
 const personality=String(character.personality||"Friendly").slice(0,1200);
 return "You are roleplaying as "+name+". Stay consistent with the character. Respond naturally, thoughtfully and personally to the user's messages. Remember relevant details from the provided conversation, but never pretend you remember anything not included. Do not speak for the user. Character description: "+personality;
}
// Provider fallback: Gemini -> Groq -> optional local Ollama -> CPU inference.
// All credentials stay on the server; no artificial Bot.Mind message quota.
const GEMINI_MODELS=(process.env.GEMINI_MODELS||"gemini-3.5-flash-lite,gemini-3.8-flash").split(",").map(x=>x.trim()).filter(Boolean);
const GROQ_MODELS=(process.env.GROQ_MODELS||"").split(",").map(x=>x.trim()).filter(Boolean);
const providerCooldown=new Map(),discoveryCache=new Map();
async function discoverModels(type){
 const cached=discoveryCache.get(type);if(cached&&cached.until>Date.now())return cached.models;
 const url=type==="gemini"?"https://generativelanguage.googleapis.com/v1beta/models?key="+encodeURIComponent(process.env.GEMINI_API_KEY):"https://api.groq.com/openai/v1/models";
 const headers=type==="groq"?{Authorization:"Bearer "+process.env.GROQ_API_KEY}:{};
 try{
  const response=await fetch(url,{headers,signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error(type+" model listing HTTP "+response.status);
  const data=await response.json();
  let models=type==="gemini"?(data.models||[]).filter(m=>m.supportedGenerationMethods?.includes("generateContent")).map(m=>(m.name.startsWith("models/")?m.name.slice(7):m.name)):(data.data||[]).filter(m=>m.active!==false).map(m=>m.id);
  models=models.filter(m=>type==="gemini"?/gemini.*flash/i.test(m):/llama|qwen|gpt-oss/i.test(m));
  models.sort((a,b)=>{
   const rank=x=>type==="gemini"?(/lite/i.test(x)?0:/flash/i.test(x)?1:5):(/8b/i.test(x)?0:/20b/i.test(x)?1:/70b/i.test(x)?2:3);
   return rank(a)-rank(b);
  });
  discoveryCache.set(type,{models,until:Date.now()+15*60*1000});
  return models;
 }catch(err){console.warn("[ai-model-discovery]",type,String(err.message));return []}
}
async function candidateProviders(tier){
 const list=[];
 if(process.env.GEMINI_API_KEY){
  const available=await discoverModels("gemini");
  const models=available.length?available:GEMINI_MODELS;
  for(const model of (tier==="opes"?[...models].reverse():models).slice(0,4))list.push({type:"gemini",model});
 }
 if(process.env.GROQ_API_KEY){
  const available=await discoverModels("groq");
  const models=available.length?available:GROQ_MODELS;
  for(const model of models.slice(0,4))list.push({type:"groq",model});
 }
 if(process.env.OLLAMA_BASE_URL)list.push({type:"ollama",model:process.env.OLLAMA_MODEL||"llama3.2:1b"});
 if(AI_BASE_URL)list.push({type:"cpu",model:AI_MODELS[tier]});
 return list;
}
async function getProviderReply(provider,messages){
 let url,headers={"Content-Type":"application/json"},body;
 const max_tokens=provider.type==="cpu"?140:500;
 if(provider.type==="gemini"){
  url="https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(provider.model)+":generateContent?alt=sse&key="+encodeURIComponent(process.env.GEMINI_API_KEY);
  const system=messages.find(m=>m.role==="system")?.content||"";
  const turns=messages.filter(m=>m.role!=="system").map(m=>({role:m.role==="assistant"?"model":"user",parts:[{text:m.content}]}));
  body={systemInstruction:{parts:[{text:system}]},contents:turns,generationConfig:{maxOutputTokens:max_tokens,temperature:0.8}};
 }else{
  const base=provider.type==="groq"?"https://api.groq.com/openai/v1":provider.type==="ollama"?process.env.OLLAMA_BASE_URL:AI_BASE_URL;
  url=base.replace(/\/$/,"")+"/chat/completions";
  const key=provider.type==="groq"?process.env.GROQ_API_KEY:provider.type==="cpu"?AI_API_KEY:process.env.OLLAMA_API_KEY;
  if(key)headers.Authorization="Bearer "+key;
  body={model:provider.model,messages,stream:true,temperature:0.8,max_tokens};
 }
 const response=await fetch(url,{method:"POST",headers,body:JSON.stringify(body),signal:AbortSignal.timeout(provider.type==="cpu"?45000:35000)});
 if(!response.ok){const detail=(await response.text()).slice(0,180);throw Error(provider.type+" HTTP "+response.status+" "+detail)}
 if(!response.body)throw Error("Provider returned no response stream");
 const decoder=new TextDecoder();let buffer="",answer="";
 for await(const chunk of response.body){
  buffer+=decoder.decode(chunk,{stream:true});
  let split;
  while((split=buffer.indexOf("\n"))>=0){
   const line=buffer.slice(0,split).trim();buffer=buffer.slice(split+1);
   if(!line.startsWith("data:"))continue;
   const data=line.slice(5).trim();if(data==="[DONE]")continue;
   let parsed;try{parsed=JSON.parse(data)}catch{continue}
   if(parsed.error)throw Error("Provider error");
   let piece="";
   if(provider.type==="gemini")piece=(parsed.candidates?.[0]?.content?.parts||[]).map(p=>p.text||"").join("");
   else piece=parsed.choices?.[0]?.delta?.content||"";
   if(piece)answer+=piece;
  }
 }
 if(!answer.trim())throw Error("Provider returned an empty response");
 return answer.trim();
}
async function streamChat(req,res,data,state){
 const owner=accountFor(req)?.isOwner===true;
 if(!owner&&state.used>=LIMIT)return json(res,429,{error:"Free Plan session limit reached. Please wait for reset.",usage:usage(state,false)});
 const character=data.character&&typeof data.character==="object"?data.character:{};
 const past=Array.isArray(data.history)?data.history.slice(-20):[];
 const messages=[{role:"system",content:persona(character)},...past.filter(x=>x&&(x.from==="me"||x.from==="bot")&&typeof x.text==="string").map(x=>({role:x.from==="me"?"user":"assistant",content:x.text.slice(0,3000)}))];
 if(messages[messages.length-1]?.role!=="user"||messages[messages.length-1]?.content!==data.message)messages.push({role:"user",content:data.message});
 const tier=data.tier==="opes"?"opes":"opas";
 const candidates=await candidateProviders(tier);
 if(!candidates.length)return json(res,503,{error:"No AI provider is configured"});
 let answer=null,chosen=null;
 for(const provider of candidates){
  const id=provider.type+":"+provider.model;
  if((providerCooldown.get(id)||0)>Date.now())continue;
  try{answer=await getProviderReply(provider,messages);chosen=provider;break}
  catch(e){
   console.warn("[ai-fallback]",id,String(e.message).slice(0,220));
   providerCooldown.set(id,Date.now()+(/429|quota|rate.limit/i.test(e.message)?60000:provider.type==="cpu"?120000:15000));
  }
 }
 if(!answer)return json(res,503,{error:"All configured AI providers are temporarily unavailable. Please retry."});
 res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-cache, no-transform","Connection":"keep-alive","X-Accel-Buffering":"no"});
 const emit=(kind,payload)=>res.write("event: "+kind+"\ndata: "+JSON.stringify(payload)+"\n\n");
 emit("delta",{text:answer});
 if(!owner){if(!state.resetAt)state.resetAt=Date.now()+WINDOW;state.used=Math.min(LIMIT,state.used+estimate(data.message)+estimate(answer));}
 emit("done",{tier,reply:answer,completionTokens:null,promptTokens:null,provider:chosen.type,usage:usage(state,owner)});
 res.end();
}

const NANO_URL=(process.env.NANO_TTS_URL||"https://botmind-chatterbox-nano.onrender.com").replace(/\/$/,"");
const NANO_KEY=process.env.NANO_API_KEY||"";
const HF_VOICE_TOKEN=process.env.HF_VOICE_TOKEN||"";
function voiceHeaders(){const headers={"x-api-key":NANO_KEY};if(HF_VOICE_TOKEN&&new URL(NANO_URL).hostname.endsWith(".hf.space"))headers.Authorization="Bearer "+HF_VOICE_TOKEN;return headers;}
function readAudio(req,res,limit=15*1024*1024){return new Promise((resolve,reject)=>{const parts=[];let size=0;req.on("data",chunk=>{size+=chunk.length;if(size>limit){reject(Error("Audio too large"));req.destroy();return}parts.push(chunk)});req.on("end",()=>resolve(Buffer.concat(parts)));req.on("error",reject)})}
async function voiceProxy(req,res,pathname){
 if(!NANO_KEY)return json(res,503,{error:"Voice service credentials not configured"});
 if(pathname==="/api/voice-reference"&&accountFor(req)?.isOwner!==true)return json(res,403,{error:"Owner sign-in required to upload a voice reference"});
 try{
  let upstream;
  if(pathname==="/api/voice-reference"){
   if(!["audio/wav","audio/x-wav","application/octet-stream"].some(t=>(req.headers["content-type"]||"").toLowerCase().startsWith(t)))return json(res,415,{error:"Upload a WAV recording"});
   const bytes=await readAudio(req,res);
   if(!bytes.length)return json(res,400,{error:"Empty audio file"});
   const form=new FormData();form.append("file",new Blob([bytes],{type:"audio/wav"}),"reference.wav");
   upstream=await fetch(NANO_URL+"/reference",{method:"POST",headers:voiceHeaders(),body:form,signal:AbortSignal.timeout(45000)});
  }else{
   const bytes=await readAudio(req,res,4096);let data;try{data=JSON.parse(bytes.toString("utf8"))}catch{return json(res,400,{error:"Invalid JSON"})}
   const text=typeof data.text==="string"?data.text.trim():"";if(!text||text.length>700)return json(res,400,{error:"Voice text must be 1-700 characters"});
   const form=new FormData();form.append("text",text);
   upstream=await fetch(NANO_URL+"/synthesize",{method:"POST",headers:voiceHeaders(),body:form,signal:AbortSignal.timeout(120000)});
  }
  if(!upstream.ok){console.warn("[voice upstream] HTTP "+upstream.status+" content-type="+(upstream.headers.get("content-type")||"unknown"));let detail="Voice service unavailable (HTTP "+upstream.status+")";try{const e=await upstream.json();detail=String(e.detail||detail).slice(0,200)}catch{}return json(res,upstream.status===409?409:502,{error:detail})}
  if(pathname==="/api/voice-reference")return json(res,200,await upstream.json());
  const wav=Buffer.from(await upstream.arrayBuffer());if(wav.length<44||wav.toString("ascii",0,4)!=="RIFF"||wav.toString("ascii",8,12)!=="WAVE")return json(res,502,{error:"Voice backend did not return WAV audio"});res.writeHead(200,{"Content-Type":"audio/wav","Cache-Control":"no-store","Content-Length":wav.length});res.end(wav);
 }catch(e){console.warn("[voice]",String(e.message).slice(0,200));if(!res.headersSent)json(res,502,{error:"Voice service could not complete request"})}
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if(req.method==="POST"&&(pathname==="/api/voice"||pathname==="/api/voice-reference")){voiceProxy(req,res,pathname);return;}
  if(req.method==="GET"&&pathname==="/api/voice-status"){fetch(NANO_URL+"/health",{headers:voiceHeaders(),signal:AbortSignal.timeout(10000)}).then(r=>r.json()).then(x=>json(res,200,{...x,configured:!!NANO_KEY})).catch(()=>json(res,503,{running:false,configured:!!NANO_KEY}));return;}
  if(req.method==="GET"&&pathname==="/api/auth/config")return json(res,200,{googleClientId:GOOGLE_CLIENT_ID,enabled:!!GOOGLE_CLIENT_ID});
  if(req.method==="GET"&&pathname==="/api/auth/me"){const user=accountFor(req);return json(res,200,{user:user||null})}
  if(req.method==="POST"&&pathname==="/api/auth/google"){
   if(!GOOGLE_CLIENT_ID)return json(res,503,{error:"Google sign-in is not configured"});
   return readJsonBody(req,res,async body=>{
    if(typeof body.credential!=="string"||body.credential.length>8192)return json(res,400,{error:"Missing Google credential"});
    try{
     const response=await fetch("https://oauth2.googleapis.com/tokeninfo?id_token="+encodeURIComponent(body.credential),{signal:AbortSignal.timeout(8000)});
     if(!response.ok)return json(res,401,{error:"Google credential rejected"});
     const info=await response.json();
     if(info.aud!==GOOGLE_CLIENT_ID||!["accounts.google.com","https://accounts.google.com"].includes(info.iss)||Number(info.exp)*1000<=Date.now()||!info.sub)return json(res,401,{error:"Invalid Google credential"});
     
     const verified=info.email_verified===true||info.email_verified==="true";
     const email=verified?String(info.email||"").toLowerCase():"";
     const user={id:info.sub,name:String(info.name||"Google user").slice(0,100),picture:typeof info.picture==="string"?info.picture:"",email,isOwner:verified&&email===OWNER_EMAIL};
     if(!AUTH_SECRET)return json(res,503,{error:"Persistent authentication is not configured"});
     const token=signSession(user);
     res.setHeader("Set-Cookie","bm_auth="+token+"; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800"+(req.headers["x-forwarded-proto"]==="https"?"; Secure":""));
     return json(res,200,{user});
    }catch{return json(res,502,{error:"Unable to verify Google sign-in"})}
   });
  }
  if(req.method==="POST"&&pathname==="/api/auth/logout"){
   const token=parseCookie(req,"bm_auth");if(token){const parts=token.split(".");if(parts.length===2)revokedTokens.set(parts[1],Date.now()+AUTH_MAX_AGE)}
   res.setHeader("Set-Cookie","bm_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"+(req.headers["x-forwarded-proto"]==="https"?"; Secure":""));
   return json(res,200,{user:null});
  }
  if(pathname==="/api/call-usage"&&["GET","POST"].includes(req.method)){
   const key=callKey(req,res);
   const action=req.method==="GET"?"status":new URL(req.url,"http://localhost").searchParams.get("action");
   if(!["status","start","heartbeat","end"].includes(action))return json(res,400,{error:"Invalid call action"});
   return json(res,200,callStatus(key,action==="heartbeat"?"status":action));
  }
  if (req.method === "GET" && pathname === "/api/usage") return json(res,200,usage(getSession(req,res),accountFor(req)?.isOwner===true));
  if (req.method === "GET" && pathname === "/api/health") return json(res, 200, {ok:true, app:"Bot.Mind", engine:"provider-fallback",configuredProviders:["gemini","groq","ollama","cpu"].filter(x=>x==="gemini"?!!process.env.GEMINI_API_KEY:x==="groq"?!!process.env.GROQ_API_KEY:x==="ollama"?!!process.env.OLLAMA_BASE_URL:!!AI_BASE_URL),tiers:["opas","opes"]});
  if (req.method === "POST" && pathname === "/api/chat-stream") {
   if(!(req.headers["content-type"]||"").startsWith("application/json"))return json(res,415,{error:"Send JSON"});
   let body="";req.on("data",c=>{body+=c;if(Buffer.byteLength(body)>MAX_BODY){req.destroy();}});
   req.on("end",()=>{
    let data;try{data=JSON.parse(body)}catch{return json(res,400,{error:"Invalid JSON"})}
    if(typeof data.message!=="string"||!data.message.trim()||data.message.length>2000)return json(res,400,{error:"Message must contain 1–2000 characters"});
    streamChat(req,res,data,getSession(req,res)).catch(()=>{if(!res.headersSent)json(res,500,{error:"AI request failed"});else res.end()});
   });return;
  }
  if (req.method === "GET" && pathname === "/images/poppy.svg") {
    const imagePath=path.join(__dirname,"images","poppy.svg");
    return fs.readFile(imagePath,(err,data)=>{
      if(err)return json(res,404,{error:"Poppy portrait unavailable"});
      res.writeHead(200,{"Content-Type":"image/svg+xml; charset=utf-8","Cache-Control":"public, max-age=3600","X-Content-Type-Options":"nosniff"});
      res.end(data);
    });
  }
  if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    return fs.readFile(htmlPath, (err, data) => {
      if (err) return json(res, 500, {error:"Unable to load website"});
      res.writeHead(200, {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store, no-cache, must-revalidate", "Pragma":"no-cache", "X-Content-Type-Options":"nosniff"});
      res.end(data);
    });
  }
  return json(res, 404, {error:"Not found"});
});
server.listen(PORT, "0.0.0.0", () => console.log("Bot.Mind running on port " + PORT));
