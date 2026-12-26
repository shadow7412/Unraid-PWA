import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import express from "express";
import cookieParser from "cookie-parser";

const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return{promise,resolve};};
const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,"127.0.0.1",()=>resolve((server.address() as import("node:net").AddressInfo).port)));
const close=(server:http.Server)=>new Promise<void>(resolve=>server.close(()=>resolve()));
async function until(check:()=>boolean|Promise<boolean>){
  // A real wall clock keeps the synthetic test bounded when the cache clock is advanced.
  const deadline=performance.now()+5_000;
  while(!await check()){if(performance.now()>deadline)throw Error("fixture timed out");await pause(5);}
}

it("legacy and modern overview routes share one bounded refresh, preserve shape and isolate cache after expiry/profile changes",async t=>{
  const cwd=process.cwd(),temp=await mkdtemp(path.join(tmpdir(),"unraid-compatibility-"));
  const oldKey=process.env.UNRAID_BFF_ENCRYPTION_KEY;
  const hardware=deferred(),rotatedIdentity=deferred(),staleIdentity=deferred();
  let holdStaleIdentity=false;
  let hardwareStarted=false,rotatedStarted=false,active=0,max=0,now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const calls:Array<{op:string;profile:string}>=[];
  const native=http.createServer(async(req,res)=>{
    let counted=false;
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const query=JSON.parse(Buffer.concat(chunks).toString()).query as string;
      const op=query.match(/(?:query|mutation) (\w+)/)?.[1]??"unknown";
      const profile=String(req.headers["x-api-key"]??"");
      calls.push({op,profile});active++;counted=true;max=Math.max(max,active);
      let data:unknown={};
      switch(op){
        case "DashboardIdentityCore":
          if(profile==="fixture-rotated"){rotatedStarted=true;await rotatedIdentity.promise;}
          if(profile==="fixture-A"&&holdStaleIdentity)await staleIdentity.promise;
          data={vars:{name:profile==="fixture-A"?"Server A":profile==="fixture-rotated"?"Rotated A":"Server B",version:"7.4.1",regTy:"Plus"}};break;
        case "DashboardTotals":data={metrics:{cpu:{percentTotal:27},memory:{percentTotal:31,used:31,total:100}}};break;
        case "DashboardStorage":data={array:{state:"STARTED",capacity:{kilobytes:{used:40,total:100}},parityCheckStatus:{status:"Completed",errors:0}}};break;
        case "DashboardHardware":
          if(profile==="fixture-A"){hardwareStarted=true;await hardware.promise;res.statusCode=503;res.end(JSON.stringify({errors:[{message:"fixture native resolver unavailable"}]}));return;}
          data={info:{cpu:{brand:"Fixture CPU",cores:16},os:{hostname:"Fixture"}}};break;
        case "DashboardAccessUrls":data={network:{accessUrls:[]}};break;
        case "DashboardNotifications":data={notifications:{overview:{unread:{total:1}},warningsAndAlerts:[{id:"notice-"+profile,title:"Fixture notice",importance:"warning"}]}};break;
        case "DashboardPower":data={upsDevices:[]};break;
        case "DashboardDockerCount":data={docker:{containers:[]}};break;
        case "DashboardVmCount":data={vms:{domains:[]}};break;
        case "DashboardUser":data={me:{name:"fixture"}};break;
        case "ArchiveNotification":data={archiveNotification:{id:"notice-fixture-B"}};break;
        default:throw Error("Unexpected native operation "+op);
      }
      res.setHeader("content-type","application/json");res.end(JSON.stringify({data}));
    }catch{res.statusCode=500;res.end();}finally{if(counted)active--;}
  });
  let bff:http.Server|undefined;
  try{
    process.chdir(temp);process.env.UNRAID_BFF_ENCRYPTION_KEY="synthetic-test-encryption-key";
    const nativePort=await listen(native);
    // Import after chdir: the real profile store writes only into the fixture directory.
    const {saveServer,setActiveServer}=await import("../services/secretStore.js");
    const {apiRouter}=await import("./api.js");
    const common={baseUrl:"http://127.0.0.1:"+nativePort,trustSelfSigned:false,scopes:[],createdAt:""};
    const a=await saveServer({...common,name:"A",apiKey:"fixture-A"});
    const b=await saveServer({...common,name:"B",apiKey:"fixture-B"});
    const app=express();app.use(cookieParser());app.use(express.json());app.use("/api",apiRouter);
    bff=http.createServer(app);const port=await listen(bff);
    const root="http://127.0.0.1:"+port+"/api";
    async function get(part:string,serverId?:string){
      const params=new URLSearchParams({intervalMs:"30000"});
      if(part)params.set("part",part);
      const response=await fetch(root+"/overview?"+params,{headers:serverId?{"x-unraid-server-id":serverId}:{},signal:AbortSignal.timeout(1500)});
      return {status:response.status,body:await response.json(),cache:response.headers.get("cache-control")};
    }
    const modern=(id:string)=>get("progressive",id);
    async function archive(id:string,serverId?:string){
      const response=await fetch(root+"/notifications/"+encodeURIComponent(id)+"/archive",{method:"POST",headers:{cookie:"unpwa_csrf=synthetic-csrf","x-csrf-token":"synthetic-csrf",...(serverId?{"x-unraid-server-id":serverId}:{})},signal:AbortSignal.timeout(1500)});
      return {status:response.status,body:await response.json()};
    }
    const mismatch=await get("core",b.id);assert.equal(mismatch.status,409);assert.equal(calls.length,0);
    const first=await modern(a.id);assert.equal(first.status,200);assert.equal(first.body.overview,null);assert.equal(first.body.refreshing,true);
    await until(()=>hardwareStarted);
    // While the slow optional resolver is still gated, multiple old clients
    // and the new snapshot must return immediately without launching native work.
    const before=calls.length;
    const mixed=await Promise.all([get("core",a.id),get("details",a.id),get("",a.id),modern(a.id),get("core"),get("details")]);
    for(const result of mixed){assert.equal(result.status,200);assert.equal(result.cache,"no-store");}
    const [core,details,full,newer]=mixed.map(r=>r.body);
    assert.equal(core.serverName,"Server A");assert.equal(core.cpuPercent,27);assert.equal(core.cpuCores,null);
    assert.equal(core.parity.status,"Completed");assert.equal(core.sections.hardware.state,"loading");
    assert.equal(details.availability.cpu,undefined);assert.equal(details.unreadNotifications.total,1);
    assert.equal(details.dashboard.cpu.logicalLoads.length,0);
    assert.equal(full.serverName,"Server A");assert.equal(newer.overview.cpuPercent,27);
    assert.equal(newer.refreshing,true);assert.equal(calls.length,before);assert.equal(max,1);
    assert.equal(calls.filter(q=>q.op==="DashboardHardware").length,1);
    assert.equal(new Set(calls.map(q=>q.op)).size,calls.length);
    assert.equal(calls.some(q=>["NativeDashboard","OverviewCore","OverviewCoreCompatible","OverviewCoreFallback"].includes(q.op)),false);
    assert.equal(calls.some(q=>q.op==="DashboardLogicalCpus"),false);
    const badArchive=await archive("not-real",a.id);assert.equal(badArchive.status,409);
    hardware.resolve();
    await until(async()=>!(await modern(a.id)).body.refreshing);
    // Optional hardware failure no longer blocks healthy dynamic refreshes.
    // Gate the next real identity response to test stale authorization before it arrives.
    holdStaleIdentity=true;now+=31_000;
    const [oldStale,newStale]=await Promise.all([get("",a.id),modern(a.id)]);
    assert.equal(oldStale.status,200);assert.equal(oldStale.body.serverName,"Server A");
    assert.equal(oldStale.body.sections.identity.state,"stale");assert.equal(typeof oldStale.body.sections.identity.updatedAt,"number");
    assert.equal(oldStale.body.cpuPercent,null);assert.equal(oldStale.body.arrayUsagePercent,null);assert.equal(oldStale.body.arrayUsed,null);
    assert.equal(oldStale.body.unreadNotifications.total,null);assert.deepEqual(oldStale.body.notifications,[]);
    assert.equal(oldStale.body.availability.notifications,false);
    assert.equal(newStale.body.overview.cpuPercent,27);assert.equal(newStale.body.sections.totals.state,"stale");
    assert.equal((await archive("notice-fixture-A",a.id)).status,409);
    assert.equal(calls.some(q=>q.op==="ArchiveNotification"),false);
    assert.equal(calls.filter(q=>q.op==="DashboardHardware").length,1);

    staleIdentity.resolve();
    // Changing the key on the *same ID* discards the entire saved profile's cache.
    await saveServer({...common,id:a.id,name:"A",apiKey:"fixture-rotated"});
    const rotated=await modern(a.id);assert.equal(rotated.body.overview,null);
    await until(()=>rotatedStarted);
    const oldClient=await get("core",a.id);
    assert.equal(oldClient.status,503);assert.equal(oldClient.body.sections.identity.updatedAt,null);
    assert.ok(!JSON.stringify(oldClient.body).includes("Server A"));
    rotatedIdentity.resolve();
    await until(async()=>!(await modern(a.id)).body.refreshing);
    assert.equal((await get("core",a.id)).body.serverName,"Rotated A");
    // Switching to another profile must never reveal the first profile.
    assert.equal(await setActiveServer(b.id),true);
    assert.equal((await modern(a.id)).status,409);
    assert.equal((await modern(b.id)).body.overview,null);
    await until(async()=>!(await modern(b.id)).body.refreshing);
    assert.equal((await get("",b.id)).body.serverName,"Server B");
    assert.ok(!JSON.stringify((await get("",b.id)).body).includes("fixture-A"));
    // Current notification may be archived; immediately repeated unbound old
    // client action cannot act on the now-invalidated snapshot.
    assert.equal((await archive("notice-fixture-B",b.id)).status,200);
    assert.equal((await archive("notice-fixture-B")).status,409);
    assert.equal(calls.filter(q=>q.op==="ArchiveNotification").length,1);
  }finally{
    hardware.resolve();rotatedIdentity.resolve();staleIdentity.resolve();
    if(bff)await close(bff);
    await close(native);
    process.chdir(cwd);
    if(oldKey===undefined)delete process.env.UNRAID_BFF_ENCRYPTION_KEY;else process.env.UNRAID_BFF_ENCRYPTION_KEY=oldKey;
    await rm(temp,{recursive:true,force:true});
  }
});
