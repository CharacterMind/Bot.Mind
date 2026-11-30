"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY = 16 * 1024;
const htmlPath = path.join(__dirname, "index.html");

function json(res, status, value) {
  res.writeHead(status, {"Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
  res.end(JSON.stringify(value));
}
function reply(message, character, history) {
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
      return json(res, 200, {reply:reply(data.message, character, history), engine:"demo"});
    });
    req.on("error", () => { if (!res.headersSent && !res.destroyed) json(res, 400, {error:"Request failed"}); });
    return;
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
