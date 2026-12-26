import type {Server,IncomingMessage} from "node:http";
import {createHash,randomUUID} from "node:crypto";
import {WebSocket,WebSocketServer} from "ws";
import type {Request,Response} from "express";
import {loadServer,type StoredServer} from "./secretStore.js";
import {nativeProfileFingerprint,readProgressiveDocker,needsOwnerFolders,projectOwnerDockerSnapshot,fetchArray,fetchShares,fetchVms} from "./unraidClient.js";
import {readProgressiveOverview,normalizeOverviewInterval} from "./progressiveOverview.js";
import {ownerFolderCookie,readOwnerFolderView} from "./ownerFolderView.js";
import {telemetryPatch} from "./telemetryPatch.js";
import {notifyTelemetryChange,onTelemetryChange} from "./telemetryEvents.js";

const SESSION_LEASE=60_000; // two existing 30s authenticated status cycles
const TICKET_LIFETIME=30_000; // only the upgrade, not another user login
const VIEWS=["overview","docker","array","shares","vms"] as const;
type View=typeof VIEWS[number];
type Interest={view:View;interval:number;cores:boolean};
type Ticket={serverId:string;fingerprint:string;csrf:string;sessionHash:string;ownerFolderKey?:string;interest:Interest;expires:number};
type Subscriber=Ticket&{ws:WebSocket;sessionId:string;leaseUntil:number;lastValue:unknown;sent:boolean};
type Group={server:StoredServer;fingerprint:string;clients:Set<Subscriber>;timer:NodeJS.Timeout|null;running:boolean;dirty:boolean};
type Direct=Exclude<View,"overview"|"docker">;
type DirectEntry={data:unknown;updatedAt:number|null;pending:Promise<unknown>|null;failed:boolean;retryAt:number};
const directProfiles=new Map<string,{fingerprint:string;views:Map<Direct,DirectEntry>}>();
function directEntry(server:StoredServer,view:Direct){
  const fingerprint=nativeProfileFingerprint(server);
  let cached=directProfiles.get(server.id);
  if(!cached||cached.fingerprint!==fingerprint){
    cached={fingerprint,views:new Map()};directProfiles.set(server.id,cached);
  }
  const state=cached.views.get(view)??{data:null,updatedAt:null,pending:null,failed:false,retryAt:0};
  cached.views.set(view,state);return state;
}
function startDirect(server:StoredServer,view:Direct,state:DirectEntry,interval:number){
  if(state.pending)return state.pending;
  const read=view==="array"?fetchArray:view==="shares"?fetchShares:fetchVms;
  const pending=read(server);
  state.pending=pending;
  void pending.then(data=>{
    state.data=data;state.updatedAt=Date.now();state.failed=false;state.retryAt=0;
  },()=>{state.failed=true;state.retryAt=Date.now()+Math.max(interval,15_000);}).finally(()=>{
    if(state.pending===pending)state.pending=null;
    notifyTelemetryChange(server.id);
  });
  return pending;
}
export function readSharedView(server:StoredServer,view:Direct,interval:number){
  const state=directEntry(server,view),now=Date.now();
  if(view==="shares")interval=Math.max(interval,30_000); // same cadence as other slower inventory/detail metadata
  if(!state.pending&&now>=state.retryAt&&(state.updatedAt===null||now-state.updatedAt>=interval))void startDirect(server,view,state,interval).catch(()=>undefined);
  return {data:state.data,updatedAt:state.updatedAt,refreshing:state.pending!==null,
    stale:state.failed||(state.updatedAt!==null&&now-state.updatedAt>interval+15_000)};
}
// Compatibility HTTP clients still use the same in-flight native reads.
export async function fetchSharedView(view:Direct){
  const server=await loadServer();if(!server)throw Error("Server not configured");
  return startDirect(server,view,directEntry(server,view),5_000);
}
function parseInterest(value:unknown):Interest|null{
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const input=value as Record<string,unknown>;
  if(typeof input.view!=="string"||!(VIEWS as readonly string[]).includes(input.view)||typeof input.cores!=="boolean")return null;
  return {view:input.view as View,interval:normalizeOverviewInterval(input.intervalMs),cores:input.view==="overview"&&input.cores};
}
function header(req:IncomingMessage,key:string){const value=req.headers[key];return typeof value==="string"?value:"";}
function csrfCookie(req:IncomingMessage){return header(req,"cookie").split(";").map(x=>x.trim()).find(x=>x.startsWith("unpwa_csrf="))?.slice("unpwa_csrf=".length)??"";}
function allowedOrigin(req:IncomingMessage){
  const origin=header(req,"origin");if(!origin)return false;
  try{
    const url=new URL(origin);
    if(url.href!==url.origin+"/"||!["http:","https:"].includes(url.protocol))return false;
    const configured=(process.env.UNRAID_BFF_ORIGIN??"").split(",").map(x=>x.trim()).filter(x=>x&&x!=="*");
    if(configured.includes(url.origin))return true;
    const trust=["true","loopback","linklocal","uniquelocal"].includes((process.env.UNRAID_BFF_TRUST_PROXY??"false").toLowerCase());
    const host=(trust?header(req,"x-forwarded-host")||header(req,"host"):header(req,"host")).split(",")[0].trim();
    return url.host.toLowerCase()===host.toLowerCase();
  }catch{return false;}
}
const sessionHash=(req:IncomingMessage)=>createHash("sha256").update(header(req,"cookie")).digest("hex");
const sameCsrf=(req:IncomingMessage)=>{const cookie=csrfCookie(req);return cookie&&cookie===header(req,"x-csrf-token")?cookie:null;};
const tickets=new Map<string,Ticket>();
const subscribers=new Map<string,Subscriber>();
const groups=new Map<string,Group>();

/** Existing Authelia-protected same-origin REST request issues a single-use
 * short-lived upgrade ticket. This is not another account or authentication
 * provider. It binds a WebSocket to the already selected, authorized profile. */
export async function telemetryTicket(req:Request,res:Response){
  const csrf=sameCsrf(req),interest=parseInterest(req.body);
  if(!csrf||!allowedOrigin(req)||!interest){res.status(403).json({error:"Telemetry subscription denied"});return;}
  const server=await loadServer();
  if(!server||req.body.serverId!==server.id){res.status(409).json({error:"Active server changed"});return;}
  const now=Date.now();for(const [id,t] of tickets)if(t.expires<=now)tickets.delete(id);
  const ownerFolderKey=interest.view==="docker"&&needsOwnerFolders(server)?readOwnerFolderView(server,ownerFolderCookie(req)).key:undefined;
  const token=randomUUID();tickets.set(token,{serverId:server.id,fingerprint:nativeProfileFingerprint(server),csrf,sessionHash:sessionHash(req),ownerFolderKey,interest,expires:now+TICKET_LIFETIME});
  res.setHeader("Cache-Control","no-store");res.json({ticket:token});
}
/** Renewal travels on the existing authenticated status request. No extra
 * polling or transparent renewal for disconnected clients. */
export function renewTelemetryLease(req:Request,server:StoredServer){
  const id=header(req,"x-unraid-telemetry-session");if(!id)return;
  const connection=subscribers.get(id),csrf=sameCsrf(req);
  if(!connection||!csrf||connection.csrf!==csrf||connection.leaseUntil<=Date.now()||
      nativeProfileFingerprint(server)!==connection.fingerprint)return;
  connection.leaseUntil=Date.now()+SESSION_LEASE;
  if(connection.interest.view==="docker"){
    // Existing authorized status request refreshes optional owner metadata at
    // its independent cadence, with no raw cookie retained by the socket.
    connection.ownerFolderKey=needsOwnerFolders(server)?readOwnerFolderView(server,ownerFolderCookie(req)).key:undefined;
    const group=groups.get(server.id);if(group)void pump(group);
  }
}
function snapshot(server:StoredServer,view:View,interval:number,cores:boolean){
  switch(view){
    case "overview":return readProgressiveOverview(server,interval,cores,false);
    case "docker":return readProgressiveDocker(server,interval);
    default:return readSharedView(server,view,interval);
  }
}
function drop(client:Subscriber){
  subscribers.delete(client.sessionId);
  const group=groups.get(client.serverId);if(!group)return;
  group.clients.delete(client);
  if(!group.clients.size){if(group.timer)clearTimeout(group.timer);groups.delete(client.serverId);}
}
function closeClient(client:Subscriber,reason:string){drop(client);client.ws.close(1008,reason);}
async function pump(group:Group){
  if(!group.clients.size)return;
  if(group.running){group.dirty=true;return;}
  if(group.timer){clearTimeout(group.timer);group.timer=null;}
  group.running=true;
  try{
    const server=await loadServer();
    if(!server||nativeProfileFingerprint(server)!==group.fingerprint){
      for(const client of [...group.clients])closeClient(client,"Server authorization changed");return;
    }
    const now=Date.now();
    for(const client of [...group.clients])if(client.leaseUntil<=now)closeClient(client,"Telemetry authorization expired");
    if(!group.clients.size)return;
    const interests=new Map<View,{interval:number;cores:boolean}>();
    for(const client of group.clients){
      const value=client.interest,prior=interests.get(value.view);
      interests.set(value.view,{interval:Math.min(prior?.interval??value.interval,value.interval),cores:!!prior?.cores||value.cores});
    }
    // One read per interested view/profile; all browser subscribers receive the
    // same snapshot. Completion events wake this group, no per-browser polling.
    const messages=new Map<View,unknown>();
    for(const [view,i] of interests)messages.set(view,snapshot(server,view,i.interval,i.cores));
    for(const client of group.clients){
      if(client.ws.readyState!==WebSocket.OPEN||client.ws.bufferedAmount>0)continue;
      const baseValue=messages.get(client.interest.view);
      const value=client.interest.view==="docker"?projectOwnerDockerSnapshot(server,baseValue as ReturnType<typeof readProgressiveDocker>,client.ownerFolderKey):baseValue;
      const base={serverId:server.id,view:client.interest.view};
      const patch=client.sent?telemetryPatch(client.lastValue,value):null;
      if(patch?.length===0)continue;
      const serialized=JSON.stringify(patch?{...base,type:"delta",patch}:{...base,type:"snapshot",value});
      client.lastValue=value;client.sent=true;client.ws.send(serialized,error=>{if(error){drop(client);client.ws.terminate();}});
    }
  }catch{
    for(const client of [...group.clients])closeClient(client,"Telemetry unavailable");
  }finally{
    group.running=false;
    if(group.clients.size&&groups.get(group.server.id)===group){
      if(group.dirty){group.dirty=false;queueMicrotask(()=>void pump(group));}
      else{
        const now=Date.now();const next=Math.min(...[...group.clients].map(c=>Math.min(c.interest.interval,Math.max(1,c.leaseUntil-now))));
        group.timer=setTimeout(()=>void pump(group),next);
      }
    }
  }
}
export function installTelemetrySocket(server:Server){
  const wss=new WebSocketServer({noServer:true,perMessageDeflate:false,
    // Only protocol-level ping/pong is needed after the upgrade. The server
    // accepts no application command frames; 125 bytes is the WebSocket
    // transport control-frame maximum, not an application payload quota.
    maxPayload:125,handleProtocols:protocols=>protocols.has("unraid.telemetry.v1")?"unraid.telemetry.v1":false});
  const off=onTelemetryChange(id=>{const group=groups.get(id);if(group)void pump(group);});
  const reject=(socket:import("node:stream").Duplex,status:string)=>socket.end("HTTP/1.1 "+status+"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  const upgrade=async(req:IncomingMessage,socket:import("node:stream").Duplex,head:Buffer)=>{
    try{
    if(req.url!=="/api/telemetry/ws"){reject(socket,"404 Not Found");return;}
    socket.on("error",()=>socket.destroy());
    const offered=header(req,"sec-websocket-protocol").split(",").map(x=>x.trim());
    const token=offered.find(x=>x.startsWith("ticket."))?.slice(7)??"";
    const ticket=tickets.get(token);
    if(!ticket||ticket.expires<=Date.now()||!allowedOrigin(req)||csrfCookie(req)!==ticket.csrf||sessionHash(req)!==ticket.sessionHash||
        offered.length!==2||!offered.includes("unraid.telemetry.v1")){reject(socket,"403 Forbidden");return;}
    // Consume before asynchronous profile check; tickets cannot be replayed.
    tickets.delete(token);
    const current=await loadServer();
    if(!current||nativeProfileFingerprint(current)!==ticket.fingerprint||socket.destroyed){reject(socket,"403 Forbidden");return;}
    wss.handleUpgrade(req,socket,head,ws=>{
      const client:Subscriber={...ticket,ws,sessionId:randomUUID(),leaseUntil:Date.now()+SESSION_LEASE,lastValue:null,sent:false};
      subscribers.set(client.sessionId,client);
      let group=groups.get(current.id);
      if(group&&group.fingerprint!==ticket.fingerprint){for(const old of [...group.clients])closeClient(old,"Server authorization changed");group=undefined;}
      if(!group){group={server:current,fingerprint:ticket.fingerprint,clients:new Set(),timer:null,running:false,dirty:false};groups.set(current.id,group);}
      group.clients.add(client);
      ws.on("close",()=>drop(client));ws.on("error",()=>drop(client));
      ws.on("message",()=>closeClient(client,"Read-only telemetry"));
      ws.send(JSON.stringify({type:"session",id:client.sessionId}),()=>void pump(group));
    });
    }catch{reject(socket,"403 Forbidden");}
  };
  server.on("upgrade",upgrade);
  let stopped=false;
  const stop=()=>{
    if(stopped)return;stopped=true;
    off();server.off("upgrade",upgrade);
    for(const client of [...subscribers.values()]){drop(client);client.ws.terminate();}
    wss.close();
  };
  server.on("close",stop);
  return stop;
}
