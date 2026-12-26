import {notifyTelemetryChange} from "./telemetryEvents.js";
import {createHash} from "node:crypto";
import type {Request} from "express";
import type {StoredServer} from "./secretStore.js";

const REFRESH=30_000; // folder metadata changes much less often than container status
const AUTH_CACHE_LIFETIME=2*REFRESH; // expire inactive auth-bound cache on next demand
type Entry={profile:string;value:unknown;pending:Promise<unknown>|null;attempted:number|null;used:number};
const entries=new Map<string,Entry>();

function origin(env:NodeJS.ProcessEnv){
  try{
    const url=new URL(env.UNRAID_BFF_TERMINAL_ORIGIN??"");
    return url.protocol==="https:"&&url.href===url.origin+"/"?url.origin:null;
  }catch{return null;}
}
// Forward a session only when the incoming request really addressed the
// configured PWA host. A mistyped/foreign operator origin cannot receive it.
export function ownerFolderCookie(req:Request,env:NodeJS.ProcessEnv=process.env):string|undefined{
  const configured=origin(env);if(!configured)return undefined;
  const trusted=["true","loopback","linklocal","uniquelocal"].includes((env.UNRAID_BFF_TRUST_PROXY??"false").toLowerCase());
  const host=(trusted?req.get("x-forwarded-host")??req.get("host"):req.get("host"))?.split(",")[0]?.trim().toLowerCase();
  // The public HTTPS hostname is preserved by the private reverse proxy; the
  // upstream connection itself may be ordinary HTTP.
  if(host!==new URL(configured).host.toLowerCase())return undefined;
  return req.get("cookie");
}
/** The existing broker status endpoint verifies its owner assertion and
 * Authelia session before returning 200. The status booleans merely describe
 * SSH setup; owner authorization is independent of whether SSH is enabled. */
export async function verifyOwnerAccess(server:StoredServer,cookie:string|undefined,
  env:NodeJS.ProcessEnv=process.env,fetcher:typeof fetch=fetch):Promise<boolean>{
  const base=origin(env);if(!base||!cookie)return false;
  const url=new URL("/terminal-api/status",base);url.searchParams.set("server",server.id);
  try{
    const response=await fetcher(url,{method:"GET",redirect:"manual",signal:AbortSignal.timeout(7000),
      headers:{cookie,origin:base,"cache-control":"no-store"}});
    if(response.status!==200){await response.body?.cancel();return false;}
    const value=await response.json() as {host?:unknown;container?:unknown};
    return typeof value.host==="boolean"&&typeof value.container==="boolean";
  }catch{return false;}
}
function profileKey(server:StoredServer){return createHash("sha256").update(JSON.stringify([server.id,server.baseUrl,server.apiKey,server.trustSelfSigned,server.scopes])).digest("hex");}
function cacheKey(server:StoredServer,cookie:string,base:string){
  // Never retain the original session cookie or API key in cache keys.
  return createHash("sha256").update(JSON.stringify([server.id,server.baseUrl,server.apiKey,server.trustSelfSigned,server.scopes,base,cookie])).digest("hex");
}

/** The already authenticated browser's cookie is sent only to the operator-
 * configured exact same public PWA origin, never to a client-supplied host or
 * redirected location. Authelia and the existing owner-only broker independently
 * authorize the fixed profile/file read. No BFF SSH key or second credential. */
export async function fetchOwnerFolderView(server:StoredServer,cookie:string|undefined,
  env:NodeJS.ProcessEnv=process.env,fetcher:typeof fetch=fetch):Promise<unknown>{
  const base=origin(env);if(!base||!cookie)return null;
  const url=new URL("/terminal-api/folder-view",base);url.searchParams.set("server",server.id);
  try{
    // Existing SSH ready timeout (15s) + existing Authelia check (5s).
    const response=await fetcher(url,{method:"GET",redirect:"manual",signal:AbortSignal.timeout(20_000),
      headers:{cookie,origin:base,"cache-control":"no-store"}});
    if(response.status!==200){await response.body?.cancel();return null;}
    const raw=await response.json() as {serverId?:unknown;folders?:unknown};
    if(raw.serverId!==server.id||!raw.folders||typeof raw.folders!=="object"||Array.isArray(raw.folders))return null;
    return raw.folders;
  }catch{return null;}
}

/** Demand-only, auth/profile-scoped cache; no idle timer. No owner's grouping
 * can flow into another browser session or a changed server. */
export function readOwnerFolderView(server:StoredServer,cookie:string|undefined,
  env:NodeJS.ProcessEnv=process.env,fetcher:typeof fetch=fetch){
  const base=origin(env);
  if(!base||!cookie)return {value:null,refreshing:false,key:undefined};
  const now=Date.now(),key=cacheKey(server,cookie,base);
  for(const [id,entry] of entries)if(!entry.pending&&now-entry.used>AUTH_CACHE_LIFETIME)entries.delete(id);
  const entry=entries.get(key)??{profile:profileKey(server),value:null,pending:null,attempted:null,used:now};
  entries.set(key,entry);entry.used=now;
  if(!entry.pending&&(entry.attempted===null||now-entry.attempted>=REFRESH)){
    entry.attempted=now;
    const pending=fetchOwnerFolderView(server,cookie,env,fetcher);
    entry.pending=pending;
    void pending.then(value=>{if(entry.pending===pending)entry.value=value;}).finally(()=>{if(entry.pending===pending)entry.pending=null;notifyTelemetryChange(server.id);});
  }
  return {value:entry.value,refreshing:entry.pending!==null,key};
}


// WebSocket subscriptions use an opaque, server-generated cache reference,
// never a browser-provided cookie/key or a cached owner's layout for guests.
export function cachedOwnerFolderView(server:StoredServer,key:string|undefined){
  const entry=key?entries.get(key):undefined;
  if(!entry||entry.profile!==profileKey(server))return {value:null,refreshing:false};
  entry.used=Date.now();
  return {value:entry.value,refreshing:entry.pending!==null};
}

/** Narrow owner-authenticated operation, using the same fixed public origin
 * and profile as the existing FolderView read. Never forward a redirect. */
export async function ownerFolderMembership(server:StoredServer,cookie:string|undefined,input:unknown,
  env:NodeJS.ProcessEnv=process.env,fetcher:typeof fetch=fetch):Promise<{status:number;body:unknown}> {
  const base=origin(env);
  if(!base||!cookie)return {status:403,body:{ok:false,error:"Folder membership unavailable"}};
  const url=new URL("/terminal-api/docker-template",base);url.searchParams.set("server",server.id);
  try{
    const response=await fetcher(url,{method:"POST",redirect:"manual",signal:AbortSignal.timeout(35_000),
      headers:{cookie,origin:base,"content-type":"application/json","x-terminal-template":"1"},body:JSON.stringify(input)});
    if(response.status!==200&&response.status!==409){
      await response.body?.cancel();return {status:403,body:{ok:false,error:"Folder membership unavailable"}};
    }
    const raw=await response.json();
    if(raw?.ok!==true)return {status:409,body:{ok:false,error:typeof raw?.error==="string"?raw.error:"Folder membership unavailable"}};
    const {folderMetadata,...result}=raw.result??{};
    const action=(input as {action?:unknown})?.action;
    if(!Array.isArray(result.folders)||typeof result.revision!=="string"||
      (["folder-save","folder-create"].includes(String(action))&&(!folderMetadata||typeof folderMetadata!=="object"||Array.isArray(folderMetadata))))
      return {status:502,body:{ok:false,error:"Invalid folder response"}};
    if(action==="folder-save"||action==="folder-create"){
      // Update only known, previously authorized entries for this exact
      // profile; a pending guest/failed read must not acquire owner metadata.
      const key=cacheKey(server,cookie,base),profile=profileKey(server),now=Date.now();
      const current=entries.get(key)??{profile,value:null,pending:null,attempted:null,used:now};
      entries.set(key,current);
      for(const [entryKey,entry] of entries){
        if(entry.profile!==profile||(entryKey!==key&&(!entry.value||now-entry.used>AUTH_CACHE_LIFETIME)))continue;
        entry.value=folderMetadata;entry.pending=null;entry.attempted=now;
        if(entryKey===key)entry.used=now;
      }
      notifyTelemetryChange(server.id);
    }
    return {status:200,body:{ok:true,result}};
  }catch{return {status:502,body:{ok:false,error:"Folder membership unavailable; reload to check current state"}};}
}
