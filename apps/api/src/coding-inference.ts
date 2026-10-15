import { GATEWAY_ZERO_DATA_RETENTION, verifyCodingModelAccess } from "@hush/adapters";
import type { Repos } from "@hush/core";
import { Hono } from "hono";
import * as z from "zod";
const REQUEST_BYTES=1_000_000;
const Body=z.object({
  model:z.string().min(1).max(200),messages:z.array(z.unknown()).min(1).max(300),
  tools:z.array(z.unknown()).max(50).optional(),tool_choice:z.unknown().optional(),
  stream:z.boolean().optional(),temperature:z.number().min(0).max(2).optional(),
  max_tokens:z.number().int().positive().optional(),max_completion_tokens:z.number().int().positive().optional(),
  parallel_tool_calls:z.boolean().optional(),
});
export interface CodingInferenceOptions {controlSecret:string;gatewayKey:string;model:string;fetch?:typeof fetch}
/** Native agent ingress: never uses browser cookies or forwards provider credentials to the sandbox. Every request it forwards asks the gateway for zero data retention, like the runtime's own. */
export function createCodingInferenceRouter(deps:{repos:Repos;now:()=>Date;options:CodingInferenceOptions|null}) {
  const app=new Hono();
  app.post("/:taskId/v1/chat/completions",async(c)=>{
    const options=deps.options;
    if(!options)return c.json({error:"unavailable"},503);
    const auth=c.req.header("authorization")??"";
    const grant=auth.startsWith("Bearer ")?verifyCodingModelAccess(options.controlSecret,auth.slice(7),deps.now().getTime()):null;
    if(!grant||grant.taskId!==c.req.param("taskId"))return c.json({error:"unauthorized"},401);
    const row=await deps.repos.coding.task(grant.botId,grant.taskId);
    const config=await deps.repos.coding.config(grant.botId);
    const bot=await deps.repos.bots.findById(grant.botId);
    if(!row||!bot||bot.userId!==row.userId||!row.config||row.cancelRequestedAt||!row.deadlineAt||new Date(row.deadlineAt)<=deps.now()||
      !["starting","running","waiting"].includes(row.data.state)||config?.userId!==row.userId||config.data.version!==row.config.version||
      (await deps.repos.marketingAutopilot.find(grant.botId))?.workPausedAt)return c.json({error:"revoked"},403);
    const connection=await deps.repos.connections.findById(grant.botId,row.config.connectionId);
    if(!connection||connection.userId!==row.userId||connection.revokedAt||!["connected","expired"].includes(connection.status))return c.json({error:"revoked"},403);
    let raw:unknown;
    try {
      const reader=c.req.raw.body?.getReader();if(!reader)return c.json({error:"invalid_request"},400);
      let size=0;const chunks:Uint8Array[]=[];
      try {for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>REQUEST_BYTES){await reader.cancel();return c.json({error:"request_too_large"},413);}chunks.push(chunk.value);}}finally{reader.releaseLock();}
      raw=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }catch{return c.json({error:"invalid_request"},400);}
    const parsed=Body.safeParse(raw);
    if(!parsed.success||parsed.data.model!==options.model)return c.json({error:"invalid_request"},400);
    if(!await deps.repos.coding.reserveInference(grant.botId,grant.taskId,row.config.maxSteps+8))return c.json({error:"budget_exhausted"},429);
    const {max_tokens,max_completion_tokens,...request}=parsed.data;
    const controller=new AbortController();
    const abort=()=>controller.abort();c.req.raw.signal.addEventListener("abort",abort,{once:true});
    const timeout=setTimeout(abort,120_000);timeout.unref();
    let upstream:Response;
    try {upstream=await (options.fetch??fetch)("https://ai-gateway.vercel.sh/v1/chat/completions",{
      method:"POST",headers:{Authorization:`Bearer ${options.gatewayKey}`,"Content-Type":"application/json"},
      body:JSON.stringify({...request,max_tokens:Math.min(max_tokens??max_completion_tokens??8192,8192),providerOptions:GATEWAY_ZERO_DATA_RETENTION}),signal:controller.signal,redirect:"error",
    });}catch{clearTimeout(timeout);c.req.raw.signal.removeEventListener("abort",abort);return c.json({error:"model_unavailable"},502);}
    if(!upstream.ok||!upstream.body){clearTimeout(timeout);c.req.raw.signal.removeEventListener("abort",abort);await upstream.body?.cancel();return c.json({error:"model_unavailable"},502);}
    const reader=upstream.body.getReader();let bytes=0;
    const cleanup=()=>{clearTimeout(timeout);c.req.raw.signal.removeEventListener("abort",abort);};
    const body=new ReadableStream<Uint8Array>({
      async pull(out){try{const item=await reader.read();if(item.done){cleanup();out.close();return;}bytes+=item.value.byteLength;if(bytes>4_000_000){abort();cleanup();await reader.cancel();out.error(new Error("Model response limit reached"));return;}out.enqueue(item.value);}catch{cleanup();out.error(new Error("Model stream ended"));}},
      async cancel(){abort();cleanup();await reader.cancel();},
    });
    return new Response(body,{headers:{"Content-Type":parsed.data.stream?"text/event-stream":"application/json","Cache-Control":"no-store"}});
  });
  return app;
}
