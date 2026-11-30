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
async function streamChat(req,res,data,state){
 if(!AI_BASE_URL)return json(res,503,{error:"Our AI model server is not connected yet. Configure AI_BASE_URL to use Opas or Opes. Scripted replies are disabled."});
 if(state.used>=LIMIT)return json(res,429,{error:"Session limit reached. Please wait for your reset.",usage:usage(state)});
 const character=data.character&&typeof data.character==="object"?data.character:{};
 const past=Array.isArray(data.history)?data.history.slice(-20):[];
 const messages=[{role:"system",content:persona(character)},...past.filter(x=>x&&(x.from==="me"||x.from==="bot")&&typeof x.text==="string").map(x=>({role:x.from==="me"?"user":"assistant",content:x.text.slice(0,3000)}))];
 if(messages[messages.length-1]?.role!=="user"||messages[messages.length-1]?.content!==data.message)messages.push({role:"user",content:data.message});
 const endpoint=AI_BASE_URL.replace(/\/$/,"")+"/chat/completions";
 const tier=data.tier==="opes"?"opes":DEFAULT_TIER;
 let upstream;
 try{
  upstream=await fetch(endpoint,{method:"POST",headers:{...(AI_API_KEY?{"Authorization":"Bearer "+AI_API_KEY}:{}),"Content-Type":"application/json"},body:JSON.stringify({model:AI_MODELS[tier],messages,stream:true,stream_options:{include_usage:true},temperature:0.8,max_tokens:700}),signal:AbortSignal.timeout(90000)});
 }catch{return json(res,502,{error:"Could not connect to the AI provider."})}
 if(!upstream.ok){const detail=(await upstream.text()).slice(0,300);return json(res,502,{error:"AI provider error ("+upstream.status+"): "+detail})}
 res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-cache, no-transform","Connection":"keep-alive","X-Accel-Buffering":"no"});
 const emit=(kind,payload)=>res.write("event: "+kind+"\ndata: "+JSON.stringify(payload)+"\n\n");
 let output="",actualUsage=null,buffer="";
 const decoder=new TextDecoder();
 try{
  for await(const chunk of upstream.body){
   buffer+=decoder.decode(chunk,{stream:true});
   let pos;
   while((pos=buffer.indexOf("\n"))!==-1){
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
  emit("done",{tier,reply:output,completionTokens:actualUsage?.completion_tokens??null,promptTokens:actualUsage?.prompt_tokens??null,usage:usage(state),exact:!!actualUsage});
 }catch(err){emit("error",{error:"Generation interrupted. Please retry."})}
 res.end();
}
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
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
  if (req.method === "GET" && pathname === "/api/usage") return json(res,200,usage(getSession(req,res)));
  if (req.method === "GET" && pathname === "/api/health") return json(res, 200, {ok:true, app:"Bot.Mind", engine:AI_BASE_URL?"self-hosted-ai":"not-configured",tiers:["opas","opes"]});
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
