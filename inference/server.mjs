import http from 'node:http';
import {pipeline,env} from '@huggingface/transformers';
env.allowLocalModels=false;
// Render Free has a small RAM allowance: restrict ONNX CPU parallelism.
if(env.backends?.onnx?.wasm){env.backends.onnx.wasm.numThreads=1;env.backends.onnx.wasm.proxy=false;}
process.env.OMP_NUM_THREADS='1';
process.env.ORT_NUM_THREADS='1';
const PORT=Number(process.env.PORT)||3000;
const MODEL=process.env.CPU_MODEL||'onnx-community/SmolLM2-135M-Instruct-ONNX';
let engine=null,loading=null,busy=false;
const MAX_GENERATION_TOKENS=72;
async function model(){
 if(engine)return engine;
 if(!loading)loading=pipeline('text-generation',MODEL,{device:'cpu',dtype:'q4'}).then(x=>engine=x).catch(e=>{loading=null;throw e});
 return loading;
}
function json(res,code,obj){res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj))}
function extract(result){const t=result?.[0]?.generated_text;return typeof t==='string'?t:Array.isArray(t)?[...t].reverse().find(x=>x.role==='assistant')?.content||'':''}
const server=http.createServer(async(req,res)=>{
 if(req.url==='/health')return json(res,200,{ok:true,model:MODEL,loaded:!!engine,loading:!!loading});
 if(req.method!=='POST'||req.url!=='/chat/completions')return json(res,404,{error:'Not found'});
 let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>20000)return json(res,413,{error:'Request too large'})}
 let data;try{data=JSON.parse(raw)}catch{return json(res,400,{error:'Invalid JSON'})}
 const messages=Array.isArray(data.messages)?data.messages.filter(m=>['system','user','assistant'].includes(m.role)&&typeof m.content==='string').slice(-12).map(m=>({role:m.role,content:m.content.slice(0,1600)})):[];
 if(!messages.length)return json(res,400,{error:'No messages'});
 if(busy)return json(res,503,{error:'CPU inference is busy; retry shortly'});
 busy=true;
 try{
  const generator=await model();
  const result=await generator(messages,{max_new_tokens:Math.min(MAX_GENERATION_TOKENS,Math.max(16,Number(data.max_tokens)||64)),do_sample:false});
  const answer=extract(result);
  if(!answer)return json(res,502,{error:'Empty model response'});
  if(!data.stream)return json(res,200,{choices:[{message:{role:'assistant',content:answer}}],model:MODEL});
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
  const chunk={choices:[{index:0,delta:{content:answer},finish_reason:null}]};
  res.write('data: '+JSON.stringify(chunk)+'\n\n');
  res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\n');
  res.end('data: [DONE]\n\n');
 }catch(err){console.error('Inference failed',err);if(!res.headersSent)json(res,503,{error:'CPU model unavailable; retry later'});else res.end()}finally{busy=false}
});
server.listen(PORT,'0.0.0.0',()=>console.log('Bot.Mind CPU inference on '+PORT));
