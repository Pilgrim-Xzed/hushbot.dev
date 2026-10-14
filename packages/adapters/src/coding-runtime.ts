import type { CodingRunner, Repos } from "@hush/core";
import { createE2bCodingRuntime } from "./e2b-coding-runtime.js";
import { createOpenCodeCodingRunner } from "./opencode-coding-runner.js";
import { createFakeCodingRunner } from "./fake-coding-runner.js";
import { signCodingModelAccess } from "./coding-model-access.js";
export interface ResolvedCodingRuntime {
  runner:CodingRunner|null;
  inference:{controlSecret:string;gatewayKey:string;model:string}|null;
  secrets:string[];
}
const required=(env:NodeJS.ProcessEnv,name:string)=>{const value=env[name]?.trim();if(!value)throw new Error(`Coding runtime requires ${name}`);return value;};
/** Optional composition. No machine or model request is made during startup. */
export function resolveCodingRuntime(env:NodeJS.ProcessEnv,deps:{repos:Repos;now:()=>Date}):ResolvedCodingRuntime {
  const mode=env.HUSH_CODING_RUNTIME?.trim()??"";
  if(!mode||mode==="none")return {runner:null,inference:null,secrets:[]};
  if(mode==="fake")return {runner:createFakeCodingRunner(),inference:null,secrets:[]};
  if(mode!=="opencode")throw new Error("HUSH_CODING_RUNTIME must be opencode, fake or empty");
  const apiKey=required(env,"E2B_API_KEY");
  const template=required(env,"HUSH_CODING_E2B_TEMPLATE");
  const controlSecret=required(env,"HUSH_CODING_CONTROL_SECRET");
  const gatewayKey=required(env,"AI_GATEWAY_API_KEY");
  if(controlSecret.length<32)throw new Error("HUSH_CODING_CONTROL_SECRET must be at least 32 characters");
  const model=required(env,"HUSH_CODING_MODEL");
  if(!/^[a-zA-Z0-9][\w.-]*\/[a-zA-Z0-9][\w.:-]*$/.test(model)||model.length>200)throw new Error("HUSH_CODING_MODEL must be a Gateway model id");
  let publicUrl:URL;
  try{publicUrl=new URL(required(env,"HUSH_CODING_PUBLIC_URL"));}catch{throw new Error("HUSH_CODING_PUBLIC_URL must be a public HTTPS API origin");}
  if(publicUrl.protocol!=="https:"||publicUrl.username||publicUrl.password||publicUrl.pathname!=="/"||publicUrl.search||publicUrl.hash)throw new Error("HUSH_CODING_PUBLIC_URL must be a public HTTPS API origin");
  const runtime=createE2bCodingRuntime({apiKey,template,controlSecret,
    ...(env.E2B_DOMAIN?.trim()?{domain:env.E2B_DOMAIN.trim()}:{}),
    networkAllowOut:[publicUrl.hostname,...(env.HUSH_CODING_NETWORK_ALLOW??"").split(",").map((v)=>v.trim()).filter(Boolean)],
    async modelAccess(taskId){
      const row=await deps.repos.coding.findById(taskId);
      if(!row||!row.config||row.cancelRequestedAt||!row.deadlineAt||new Date(row.deadlineAt)<=deps.now()||!["starting","running","waiting"].includes(row.data.state))throw new Error("Coding model access is unavailable");
      return {baseUrl:`${publicUrl.origin}/coding/inference/${taskId}/v1`,model,
        token:signCodingModelAccess(controlSecret,{taskId,botId:row.data.botId,expiresAt:Math.min(new Date(row.deadlineAt).getTime(),deps.now().getTime()+65*60_000)})};
    },
  });
  return {runner:createOpenCodeCodingRunner({runtime}),inference:{controlSecret,gatewayKey,model},secrets:[apiKey,controlSecret,gatewayKey]};
}
