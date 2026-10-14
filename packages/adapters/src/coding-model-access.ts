import { createHmac, timingSafeEqual } from "node:crypto";
import { Id } from "@hush/contracts";
import * as z from "zod";
const Grant = z.object({ taskId:Id, botId:Id, expiresAt:z.number().int().positive() }).strict();
export type CodingModelGrant = z.infer<typeof Grant>;
/** Opaque run-scoped credential. Only a keyed digest and identifiers are reconstructed. */
export function signCodingModelAccess(secret:string, grant:CodingModelGrant):string {
  if(secret.length<32)throw new Error("Coding control secret must be at least 32 characters");
  const payload=Buffer.from(JSON.stringify(Grant.parse(grant))).toString("base64url");
  return `${payload}.${createHmac("sha256",secret).update(`coding-model:${payload}`).digest("base64url")}`;
}
export function verifyCodingModelAccess(secret:string,token:string,now:number):CodingModelGrant|null {
  if(secret.length<32 || token.length>1000)return null;
  const [payload,signature,...rest]=token.split(".");
  if(!payload||!signature||rest.length||!/^[-\w]+$/.test(payload)||!/^[-\w]+$/.test(signature))return null;
  const expected=createHmac("sha256",secret).update(`coding-model:${payload}`).digest();
  const actual=Buffer.from(signature,"base64url");
  if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return null;
  try {const value=Grant.parse(JSON.parse(Buffer.from(payload,"base64url").toString("utf8")));return value.expiresAt>now&&value.expiresAt<=now+65*60_000?value:null;}catch{return null;}
}
