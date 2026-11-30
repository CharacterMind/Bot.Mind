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
function reply(message, character, history) {
  if (character.name === "Poppy Playtime") {
    const lower = message.toLowerCase();
    const pick = (choices) => choices[[...message].reduce((n,c)=>n+c.charCodeAt(0),0)%choices.length];
    if (/^(hi|hello|hey|yo)[!. ]*$/i.test(message.trim())) return pick(["Oh! Hello... I'm glad you found me. Are you all right?","Hello there. It's nice to have someone to talk to again."]);
    if (/kissy|missy/i.test(lower)) return "Kissy Missy is very dear to me. She's been through so much... I just want her to be safe. Have you seen her?";
    if (/prototype|1006|ollie/i.test(lower)) return "The Prototype... Please, be careful when you speak about him. He's clever, and I don't know how much he can hear. We have to stop him.";
    if (/mommy long legs|mommy/i.test(lower)) return "Mommy... What happened to her was terrible. There are things in this factory I wish I could change.";
    if (/hour of joy|factory|playtime co/i.test(lower)) return "This place holds so many awful memories. I wish I could tell you everything at once... but it's complicated. What have you found?";
    if (/trust|lying|lie|secret/i.test(lower)) return "I know I've kept things from you. I'm sorry. I was afraid that if you knew everything, you might leave... and I still need your help.";
    if (/leave|escape|go home/i.test(lower)) return "I understand why you want to leave. Truly, I do. But there are still people here who need help. Could you stay just a little longer?";
    if (/scared|afraid|sad|hurt|lonely/i.test(lower)) return "Oh... I'm sorry. You don't have to pretend you're brave with me. We can take things one step at a time.";
    if (/who are you|your name/i.test(lower)) return "I'm Poppy. I suppose you've heard of me... the little doll from Playtime Co. But there's rather more to my story than that.";
    if (/\?$/.test(message.trim())) return pick(["Hmm... I wish I had an easy answer for you. What do you think?","I may know something about that... but tell me what you've seen first.","That's a good question. I think we should be careful before we decide."]);
    return pick(["Oh... I see. Please, go on. I'm listening.","That sounds important. Can you tell me a little more?","I understand. I just hope we can put things right... somehow.","Hmm. There's so much we still don't know about this place."]);
  }
  const name = String(character.name || "Character").slice(0, 80);
  const personality = String(character.personality || "Friendly").slice(0, 500);
  const text = message.trim();
  const lower = text.toLowerCase();
  const recent = Array.isArray(history) ? history.filter(x => x && x.from === "me").slice(-3) : [];
  const intro = personality ? "As " + name + ", " : "";
  if (/^(hi|hey|hello|yo|good morning|good evening)[!. ]*$/i.test(text))
    return "Hey! I'm " + name + ". What would you like to talk about?";
  if (/\b(your name|who are you)\b/i.test(text))
    return "I'm " + name + ". " + (personality ? "My personality is: " + personality + "." : "Nice to meet you!");
  if (/\b(thank you|thanks|thx)\b/i.test(text))
    return "You're welcome! Want to keep chatting?";
  if (/\b(sad|upset|lonely|stressed|anxious)\b/i.test(text))
    return "That sounds difficult. I'm here to chat. Want to tell me what's going on?";
  if (/\?$/.test(text))
    return "That's an interesting question. What do you think? I'd like to hear more.";
  if (/\b(story|roleplay|adventure)\b/i.test(lower))
    return "Let's make a story together! Where should our adventure begin?";
  if (recent.length > 1 && recent[recent.length - 1].text === text)
    return "I heard you! Could you tell me a little more?";
  const prompts = [
    "Tell me more about that!",
    "That sounds interesting. What happened next?",
    "I'm listening. How do you feel about it?",
    "What would you like to do next?",
    "I'd love to hear more. Can you explain?"
  ];
  const index = [...text].reduce((n, c) => n + c.charCodeAt(0), 0) % prompts.length;
  return intro + prompts[index];
}
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (req.method === "GET" && pathname === "/api/usage") return json(res,200,usage(getSession(req,res)));
  if (req.method === "GET" && pathname === "/api/health") return json(res, 200, {ok:true, app:"Bot.Mind", engine:"demo"});
  if (req.method === "POST" && pathname === "/api/chat") {
    if (!(req.headers["content-type"] || "").toLowerCase().startsWith("application/json"))
      return json(res, 415, {error:"Send JSON"});
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY) { tooLarge = true; req.destroy(); }
    });
    req.on("end", () => {
      if (tooLarge) return;
      let data;
      try { data = JSON.parse(body); } catch { return json(res, 400, {error:"Invalid JSON"}); }
      if (!data || typeof data.message !== "string" || !data.message.trim() || data.message.length > 2000)
        return json(res, 400, {error:"Message must contain 1–2000 characters"});
      const character = data.character && typeof data.character === "object" && !Array.isArray(data.character) ? data.character : {};
      if (typeof character.name !== "string" || typeof character.personality !== "string")
        return json(res, 400, {error:"Invalid character"});
      const history = Array.isArray(data.history) ? data.history.slice(-12) : [];
      const state=getSession(req,res);
      if(state.used>=LIMIT)return json(res,429,{error:"Session limit reached. Please wait for your reset.",usage:usage(state)});
      const answer=reply(data.message,character,history);
      const cost=estimate(data.message)+estimate(answer);
      if(state.used+cost>LIMIT){state.used=LIMIT;return json(res,429,{error:"Session limit reached. Please wait for your reset.",usage:usage(state)});}
      if(!state.resetAt)state.resetAt=Date.now()+WINDOW;
      state.used+=cost;
      return json(res,200,{reply:answer,engine:"demo",usage:usage(state)});
    });
    req.on("error", () => { if (!res.headersSent && !res.destroyed) json(res, 400, {error:"Request failed"}); });
    return;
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
