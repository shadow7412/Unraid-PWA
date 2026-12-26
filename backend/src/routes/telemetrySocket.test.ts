import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {it} from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import {WebSocket} from "ws";
const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,"127.0.0.1",()=>resolve((server.address() as import("node:net").AddressInfo).port)));
const close=(server:http.Server)=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});
const wait=(ms=5)=>new Promise(r=>setTimeout(r,ms));
async function until(check:()=>boolean|Promise<boolean>){const end=performance.now()+5000;while(!await check()){if(performance.now()>end)throw Error("fixture timed out");await wait();}}
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return{promise,resolve};};
it("authenticated shared WebSocket scheduler sends immediate real snapshots, isolated optional hardware cannot block fast views, and last disconnect stops refresh",async t=>{
 const cwd=process.cwd(),dir=await mkdtemp(path.join(tmpdir(),"unraid-socket-")),oldEnv={...process.env};
 const hardware=deferred();let hardwareStarted=false,active=0,max=0,now=Date.now();t.mock.method(Date,"now",()=>now);
 const ops:string[]=[];
 const native=http.createServer(async(req,res)=>{
   const chunks=[];for await(const c of req)chunks.push(c);
   const query=JSON.parse(Buffer.concat(chunks).toString()).query as string;
   const op=query.match(/query (\w+)/)?.[1]??"unknown";ops.push(op);active++;max=Math.max(max,active);
   let data:unknown={};
   try{
     switch(op){
       case "DashboardIdentityCore":data={vars:{name:"Fixture",version:"7.4.1"}};break;
       case "DashboardTotals":data={metrics:{cpu:{percentTotal:ops.filter(x=>x===op).length},memory:{percentTotal:23}}};break;
       case "DashboardStorage":data={array:{state:"STARTED",capacity:{kilobytes:{used:40,total:100}}}};break;
       case "DashboardNotifications":data={notifications:{overview:{unread:{total:0}},warningsAndAlerts:[]}};break;
       case "DashboardPower":data={upsDevices:[]};break;
       case "DashboardDockerCount":data={docker:{containers:[]}};break;
       case "DashboardVmCount":data={vms:{domains:[]}};break;
       case "DashboardAccessUrls":data={network:{accessUrls:[]}};break;
       case "DashboardUser":data={me:{name:"fixture"}};break;
       case "DashboardHardware":
         hardwareStarted=true;await hardware.promise;
         res.statusCode=503;res.end(JSON.stringify({errors:[{message:"fixture optional resolver unavailable"}]}));return;
       case "DashboardBoard":data={info:{baseboard:{version:"Fixture version",memSlots:4}}};break;
       case "DashboardCase":data={info:{display:{case:null}}};break;
       case "DashboardInterfacesCompatible":data={info:{devices:{network:[]}}};break;
       case "DashboardUptime":data={info:{os:{uptime:100}}};break;
       case "DashboardGpu":data={info:{devices:{gpu:[]}}};break;
       case "DashboardCpuPackage":data={info:{cpu:{packages:{totalPower:45}}}};break;
       case "Docker":data={docker:{containers:[{id:"a",names:["/fixture"],image:"fixture/app",state:"RUNNING"}]}};break;
       case "DockerOrganizer":data={docker:{organizer:{views:[]}}};break;
       case "Vms":data={vms:{domains:[]}};break;
       default:res.statusCode=500;res.end();return;
     }
     res.end(JSON.stringify({data}));
   }finally{active--;}
 });
 let bff:http.Server|undefined,stop:undefined|(()=>void);const sockets:WebSocket[]=[];
 try{
   process.chdir(dir);process.env.UNRAID_BFF_ENCRYPTION_KEY="synthetic-telemetry-test-key";
   const nativePort=await listen(native);
   const {saveServer,setActiveServer}=await import("../services/secretStore.js");
   const {apiRouter}=await import("./api.js");
   const {installTelemetrySocket}=await import("../services/telemetrySocket.js");
   const common={baseUrl:"http://127.0.0.1:"+nativePort,trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000"};
   const a=await saveServer({...common,name:"A",apiKey:"fixture-a"});
   const b=await saveServer({...common,name:"B",apiKey:"fixture-b"});
   const app=express();app.use(cookieParser());app.use(express.json());app.use("/api",apiRouter);
   bff=http.createServer(app);stop=installTelemetrySocket(bff);const port=await listen(bff);
   const origin="http://127.0.0.1:"+port,cookie="unpwa_csrf=fixture-csrf; authelia_session=synthetic";
   process.env.UNRAID_BFF_ORIGIN=origin;process.env.UNRAID_BFF_TRUST_PROXY="true";
   process.env.UNRAID_BFF_TERMINAL_ORIGIN="https://fixture-pwa.example.test";
   let ownerReads=0,guestReads=0;
   const realFetch=globalThis.fetch;
   t.mock.method(globalThis,"fetch",async(input:RequestInfo|URL,opts?:RequestInit)=>{
     const url=new URL(String(input));
     if(url.origin!==process.env.UNRAID_BFF_TERMINAL_ORIGIN)return realFetch(input,opts);
     assert.equal(url.pathname,"/terminal-api/folder-view");assert.equal(url.searchParams.get("server"),a.id);
     const cookie=new Headers(opts?.headers).get("cookie");
     if(cookie?.includes("authelia_session=synthetic")){
       ownerReads++;return new Response(JSON.stringify({serverId:a.id,folders:{group:{name:"Owner group",containers:["fixture"],regex:""}}}),{status:200});
     }
     guestReads++;return new Response(null,{status:403});
   });
   const headers={origin,cookie,"x-forwarded-host":"fixture-pwa.example.test","x-csrf-token":"fixture-csrf","content-type":"application/json"};
   const ticket=(view:string,id=a.id,h:Record<string,string>=headers)=>fetch(origin+"/api/telemetry/ticket",{method:"POST",headers:h,body:JSON.stringify({serverId:id,view,cores:false,intervalMs:2000})});
   assert.equal((await ticket("overview",a.id,{...headers,origin:"https://attacker.example.test"})).status,403);
   assert.equal((await ticket("overview",a.id,{...headers,"x-csrf-token":"wrong"})).status,403);
   assert.equal((await ticket("overview",b.id)).status,409);
   assert.equal((await ticket("terminal")).status,403);
   assert.equal(ops.length,0);
   const rejectedToken=(await (await ticket("overview")).json()).ticket;
   for(const badHeaders of [{origin:"https://attacker.example.test",cookie},{origin,cookie:"unpwa_csrf=fixture-csrf; authelia_session=other"}]){
     const rejected=new WebSocket("ws://127.0.0.1:"+port+"/api/telemetry/ws",["unraid.telemetry.v1","ticket."+rejectedToken],{headers:badHeaders});
     assert.equal(await new Promise<number>((resolve,reject)=>{rejected.on("unexpected-response",(_req,res)=>{res.resume();resolve(res.statusCode??0);});rejected.on("error",reject);rejected.on("open",()=>reject(Error("unauthorized upgrade opened")));}),403);
   }
   assert.equal(ops.length,0);
   async function client(view:string,h=headers){
     const r=await ticket(view,a.id,h);assert.equal(r.status,200);const {ticket:token}=await r.json();
     const ws=new WebSocket("ws://127.0.0.1:"+port+"/api/telemetry/ws",["unraid.telemetry.v1","ticket."+token],{headers:{origin,cookie:h.cookie,"x-forwarded-host":h["x-forwarded-host"]}});
     sockets.push(ws);ws.on("error",()=>undefined);const messages:any[]=[];let latest:any;
     ws.on("message",raw=>{
       const message=JSON.parse(raw.toString());messages.push(message);
       if(message.type==="snapshot")latest=message.value;
       if(message.type==="delta")for(const change of message.patch){
         if(!change.path.length){latest=change.value;continue;}
         let cursor=latest;for(const part of change.path.slice(0,-1))cursor=cursor[part];
         const key=change.path.at(-1);if(change.remove)delete cursor[key];else cursor[key]=change.value;
       }
     });
     await until(()=>messages.some(m=>m.type==="snapshot"));
     return {ws,messages,token,session:messages.find(m=>m.type==="session").id,
       latest:()=>latest};
   }
   const first=await client("overview");
   await until(()=>hardwareStarted&&first.latest()?.overview?.cpuPercent===1);
   assert.equal(first.latest().sections.hardware.state,"loading");
   const second=await client("overview");
   assert.equal(second.latest().overview.cpuPercent,1);
   assert.equal(ops.filter(x=>x==="DashboardTotals").length,1);
   // A different view and new dynamic sample progress while optional resolver
   // remains gated. Exactly one upstream optional and one dynamic lane.
   now+=2100;
   const docker=await client("docker");
   await until(()=>docker.latest()?.docker?.containers[0]?.name==="fixture"&&first.latest()?.overview?.cpuPercent===2&&second.latest()?.overview?.cpuPercent===2);
   assert.equal(ops.filter(x=>x==="DashboardHardware").length,1);
   assert.equal(ops.filter(x=>x==="DashboardTotals").length,2);
   assert.equal(ops.filter(x=>x==="Docker").length,1);
   assert.equal(max,2);
   await until(()=>docker.latest()?.docker?.organizer?.[0]?.name==="Owner group");
   const guest=await client("docker",{...headers,cookie:"unpwa_csrf=fixture-csrf; authelia_session=guest"});
   await until(()=>guest.latest()?.docker?.organizerSource==="flat");
   assert.equal(guest.latest().docker.containers[0].name,"fixture");
   assert.equal(ownerReads,1);assert.equal(guestReads,1);
   assert.equal(ops.filter(x=>x==="Docker").length,1);
   // Slow native organizer on the optional lane does not hold subsequent
   // inventory or CPU refreshes behind it.
   now+=2100;
   await until(()=>ops.filter(x=>x==="Docker").length>=2&&first.latest()?.overview?.cpuPercent>=3);
   hardware.resolve();
   await until(()=>first.latest()?.sections.package.state==="ready");
   assert.equal(first.latest().sections.hardware.state,"unavailable");
   assert.equal(first.latest().overview.dashboard.cpu.packagePowerW,45);
   assert.equal(first.latest().overview.dashboard.board.version,"Fixture version");
   assert.ok(first.latest().overview.cpuPercent>=3);
   // The ticket is consumed, not an indefinitely reusable credential.
   const replay=new WebSocket("ws://127.0.0.1:"+port+"/api/telemetry/ws",["unraid.telemetry.v1","ticket."+first.token],{headers:{origin,cookie}});
   assert.equal(await new Promise<number>((resolve,reject)=>{replay.on("unexpected-response",(_req,res)=>{res.resume();resolve(res.statusCode??0);});replay.on("error",reject);replay.on("open",()=>reject(Error("replayed ticket opened")));}),403);
   // Close all interested clients; there is no idle native refresh timer.
   for(const c of [first,second,docker,guest])c.ws.close();
   await until(()=>sockets.every(ws=>ws.readyState===WebSocket.CLOSED));
   const before=ops.length;now+=35_000;await wait(2200);assert.equal(ops.length,before);
   const returning=await client("overview");
   await until(()=>returning.latest()?.overview?.cpuPercent>=4);
   const unrenewed=await client("overview");
   // Existing authenticated HTTP status request renews a specific session.
   now+=30_000;
   const renewal=await fetch(origin+"/api/servers/status",{headers:{...headers,"x-unraid-telemetry-session":returning.session}});
   assert.equal(renewal.status,200);
   now+=31_000;
   const trigger=await client("overview");
   assert.equal(returning.ws.readyState,WebSocket.OPEN);
   await until(()=>unrenewed.ws.readyState===WebSocket.CLOSED);
   await setActiveServer(b.id);now+=2100;
   const freshResponse=await ticket("overview",b.id);assert.equal(freshResponse.status,200);
   const token=(await freshResponse.json()).ticket;
   const fresh=new WebSocket("ws://127.0.0.1:"+port+"/api/telemetry/ws",["unraid.telemetry.v1","ticket."+token],{headers:{origin,cookie}});sockets.push(fresh);fresh.on("error",()=>undefined);await until(()=>fresh.readyState===WebSocket.OPEN);
   await until(()=>returning.ws.readyState===WebSocket.CLOSED&&trigger.ws.readyState===WebSocket.CLOSED);
 }finally{
   hardware.resolve();for(const ws of sockets)ws.terminate();stop?.();
   if(bff)await close(bff);await close(native);process.chdir(cwd);
   process.env=oldEnv;
   await rm(dir,{recursive:true,force:true});
 }
});
