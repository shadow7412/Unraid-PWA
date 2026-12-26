import assert from "node:assert/strict";
import http from "node:http";
import { describe,it } from "node:test";
import { readProgressiveOverview,invalidateProgressiveNotifications,forgetProgressiveOverview } from "./progressiveOverview.js";
import type { StoredServer } from "./secretStore.js";
import { gqlRequest } from "./unraidClient.js";

type Reply={status?:number;body:unknown};
const data=(value:unknown):Reply=>({body:{data:value}});
const operation=(query:string)=>query.match(/(?:query|mutation) (\w+)/)?.[1]??"unknown";
const deferred=()=>{let done!:()=>void;const promise=new Promise<void>(resolve=>{done=resolve;});return{promise,done};};
async function until(check:()=>boolean){
  // Bound synthetic tests so a regression cannot hang the test job indefinitely.
  const end=Date.now()+5_000;
  while(!check()){if(Date.now()>end)throw new Error("Fixture timed out");await new Promise(r=>setTimeout(r,5));}
}
function response(name:string):Reply{
  switch(name){
    case "DashboardIdentityCore":return data({vars:{name:"Fixture",version:"7.4.1",regTy:"Plus"}});
    case "DashboardTotals":case "DashboardTotalsCompatible":return data({metrics:{cpu:{percentTotal:12},memory:{percentTotal:34,used:34,total:100}}});
    case "DashboardStorage":return data({array:{state:"STARTED",capacity:{kilobytes:{used:200,total:400}},parityCheckStatus:{status:"Completed",errors:0}}});
    case "DashboardLogicalCpus":return data({metrics:{cpu:{cpus:[{percentTotal:10},null]}}});
    case "DashboardHardware":return data({info:{cpu:{brand:"Fixture CPU",cores:16},os:{hostname:"Fixture"}}});
    case "DashboardNotifications":case "DashboardNotificationsCompatible":return data({notifications:{overview:{unread:{total:1}},warningsAndAlerts:[{id:"n",title:"Test"}]}});
    case "DashboardAccessUrls":return data({network:{accessUrls:[]}});
    case "DashboardPower":return data({upsDevices:[{id:"ups",name:"Fixture UPS",battery:{chargeLevel:0}}]});
    case "DashboardDockerCount":return data({docker:{containers:[{id:"c",state:"running"}]}});
    case "DashboardVmCount":return data({vms:{domains:[]}});
    case "DashboardUser":return data({me:{name:"fixture"}});
    default:return data({});
  }
}
async function fixture(run:(profile:StoredServer,calls:string[],maximum:()=>number)=>Promise<void>,reply:(name:string)=>Reply|Promise<Reply> = response){
  let active=0,max=0;const calls:string[]=[];
  const server=http.createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const name=operation(JSON.parse(Buffer.concat(chunks).toString()).query);
      calls.push(name);active++;max=Math.max(max,active);
      const result=await reply(name);res.statusCode=result.status??200;res.setHeader("content-type","application/json");res.end(JSON.stringify(result.body));
    }catch{res.statusCode=500;res.end();}finally{active--;}
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address() as import("node:net").AddressInfo;
  const profile:StoredServer={id:"progressive-fixture",name:"Fixture",baseUrl:"http://127.0.0.1:"+address.port,apiKey:"fixture",trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000"};
  try{await run(profile,calls,()=>max);}
  finally{forgetProgressiveOverview(profile.id);await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}

describe("progressive native snapshots",()=>{
  it("returns immediately, paints identity before gated totals, and coalesces browser snapshots",async()=>{
    const gate=deferred();let blocked=false;
    await fixture(async(profile,calls,maximum)=>{
      const read=()=>readProgressiveOverview(profile,30_000);
      try{
        assert.equal(read().overview,null);
        assert.equal(read().refreshing,true);
        await until(()=>blocked);
        const partial=read();
        assert.equal(partial.overview?.serverName,"Fixture");
        assert.equal(partial.overview?.cpuPercent,null);
        assert.equal(partial.sections.identity.state,"ready");
        assert.equal(partial.sections.totals.state,"loading");
        for(let i=0;i<10;i++)assert.equal(read().overview?.serverName,"Fixture");
        assert.deepEqual(calls,["DashboardIdentityCore","DashboardTotals"]);
        assert.equal(maximum(),1);
      }finally{gate.done();}
      await until(()=>!read().refreshing);
      const complete=read();
      assert.equal(complete.overview?.cpuPercent,12);
      assert.equal(complete.overview?.memoryPercent,34);
      assert.equal(complete.overview?.ups.devices[0].batteryLevel,0);
      assert.equal(complete.overview?.ups.devices[0].inputVoltage,null);
      assert.equal(complete.overview?.unreadNotifications.warning,null);
      assert.equal(maximum(),1);
      assert.equal(calls.filter(x=>x==="DashboardTotals").length,1);
      assert.equal(calls.includes("DashboardLogicalCpus"),false);
      assert.equal(read().overview?.serverName,"Fixture");
      assert.equal(read().refreshing,false);
      assert.equal(readProgressiveOverview(profile,30_000,true).refreshing,true);
      await until(()=>!readProgressiveOverview(profile,30_000,true).refreshing);
      assert.equal(read().overview?.dashboard.cpu.logicalLoads.length,2);
      assert.equal(calls.filter(x=>x==="DashboardLogicalCpus").length,1);
    },async name=>{if(name==="DashboardTotals"){blocked=true;await gate.promise;}return response(name);});
  });
  it("memoizes an accepted compatibility variant and distinguishes stale from newly verified data",async()=>{
    const failing=deferred();let attempts=0,gateActive=false;
    await fixture(async(profile,calls)=>{
      const read=()=>readProgressiveOverview(profile,30_000);
      read();await until(()=>!read().refreshing);
      assert.equal(read().overview?.notifications[0].id,"n");
      invalidateProgressiveNotifications(profile.id);
      const stale=read();assert.equal(stale.sections.notifications.state,"stale");
      try{await until(()=>gateActive);assert.equal(read().sections.notifications.state,"stale");assert.equal(calls.filter(x=>x==="DashboardNotifications").length,1);}
      finally{failing.done();}
      await until(()=>!read().refreshing);
      assert.equal(read().sections.notifications.state,"ready");
      assert.equal(calls.filter(x=>x==="DashboardNotificationsCompatible").length,2);
    },async name=>{
      if(name==="DashboardNotifications")return {body:{errors:[{message:'Cannot query field "warningsAndAlerts" on type "Notifications".'}]}};
      if(name==="DashboardNotificationsCompatible"&&++attempts===2){gateActive=true;await failing.promise;}
      return response(name);
    });
  });
  it("keeps partial values visible when transport fails, does not start a new batch during cooldown, and separates changed credentials",async()=>{
    await fixture(async(profile,calls)=>{
      const read=()=>readProgressiveOverview(profile,2_000);
      read();await until(()=>!read().refreshing);
      const partial=read();assert.equal(partial.overview?.serverName,"Fixture");assert.equal(partial.overview?.cpuPercent,null);
      assert.equal(partial.sections.totals.state,"unavailable");assert.equal(partial.sections.storage.state,"unavailable");
      assert.deepEqual(calls,["DashboardIdentityCore","DashboardTotals"]);
      for(let i=0;i<10;i++)read();
      assert.equal(calls.length,2);
      const changed=readProgressiveOverview({...profile,apiKey:"other"},2_000);
      assert.equal(changed.overview,null);
      await until(()=>!readProgressiveOverview({...profile,apiKey:"other"},2_000).refreshing);
    },name=>name==="DashboardTotals"?{status:503,body:{errors:[{message:"busy"}]}}:response(name));
  });
  it("recovers a failed totals resolver after backoff without losing cached identity",async(t)=>{
    const actual=Date.now();let now=actual,attempts=0;
    t.mock.method(Date,"now",()=>now);
    await fixture(async(profile,calls)=>{
      const read=()=>readProgressiveOverview(profile,2_000);
      // Use real time for the fixture wait bound while virtualizing refresh time.
      const finish=async()=>{for(let i=0;i<500;i++){if(!read().refreshing)return;await new Promise(r=>setTimeout(r,5));}throw new Error("Fixture timed out");};
      read();await finish();
      assert.equal(read().overview?.serverName,"Fixture");
      assert.equal(read().overview?.cpuPercent,null);
      now+=4_001;read();await finish();
      assert.equal(read().overview?.arrayState,"STARTED");
      assert.equal(read().overview?.cpuPercent,null);
      now+=2_001;read();await finish();
      assert.equal(read().overview?.cpuPercent,12);
      assert.equal(read().sections.totals.state,"ready");
      assert.equal(calls.filter(name=>name==="DashboardTotals").length,2);
      assert.equal(calls.filter(name=>name==="DashboardIdentityCore").length,1);
    },name=>name==="DashboardTotals"&&++attempts===1?{status:503,body:{errors:[{message:"busy"}]}}:response(name));
  });
  it("samples static hardware once per profile, retries failed static metadata, and keeps runtime sensors and interface shape independent",async(t)=>{
    let now=Date.now(),hardwareAttempts=0,totals=0;
    t.mock.method(Date,"now",()=>now);
    await fixture(async(profile,calls)=>{
      let selected=profile;
      const read=()=>readProgressiveOverview(selected,2_000,true);
      const finish=async()=>{for(let i=0;i<500;i++){if(!read().refreshing)return;await new Promise(r=>setTimeout(r,5));}throw new Error("Fixture timed out");};
      read();await finish();
      assert.equal(read().sections.hardware.state,"unavailable");
      now+=301_000;read();await finish();
      const first=read();assert.equal(first.overview?.cpuModel,"Fixture CPU");
      assert.equal(first.overview?.dashboard.interfaces?.[0].name,"eth0");
      assert.deepEqual(first.overview?.dashboard.gpu,[]);
      assert.equal(first.overview?.dashboard.cpu.packageTempC,45);
      assert.equal(calls.filter(x=>x==="DashboardHardware").length,2);
      assert.equal(calls.filter(x=>x==="DashboardBoard").length,1);
      const staticAt=first.sections.hardware.updatedAt,dynamicAt=first.sections.totals.updatedAt;
      now+=661_000;read();await finish();
      const later=read();
      assert.equal(later.sections.hardware.state,"ready");assert.equal(later.sections.hardware.updatedAt,staticAt);
      assert.ok(later.sections.totals.updatedAt!>dynamicAt!);
      assert.equal(calls.filter(x=>x==="DashboardHardware").length,2);
      for(const op of ["DashboardBoard","DashboardCase","DashboardGpu"])assert.equal(calls.filter(x=>x===op).length,1);
      assert.equal(calls.filter(x=>x==="DashboardInterfacesCompatible").length,3);
      assert.equal(calls.filter(x=>x==="DashboardInterfaces").length,0);
      assert.equal(calls.filter(x=>x==="DashboardUptime").length,3);
      assert.equal(calls.filter(x=>x==="DashboardCpuPackage").length,3);
      selected={...profile,apiKey:"rotated"};read();await finish();
      assert.equal(calls.filter(x=>x==="DashboardHardware").length,3);
      assert.equal(calls.filter(x=>x==="DashboardBoard").length,2);
    },name=>{
      if(name==="DashboardHardware"&&++hardwareAttempts===1)return {status:503,body:{errors:[{message:"busy"}]}};
      if(name==="DashboardTotals")return data({metrics:{cpu:{percentTotal:++totals},memory:{percentTotal:40}}});
      if(name==="DashboardBoard")return data({info:{baseboard:{version:"Fixture"}}});
      if(name==="DashboardCase")return data({info:{display:{case:null}}});
      if(name==="DashboardGpu")return data({info:{devices:{gpu:[]}}});
      if(name==="DashboardInterfacesCompatible")return data({info:{devices:{network:[{iface:"eth0",virtual:false,speed:"1000"}]}}});
      if(name==="DashboardCpuPackage")return data({info:{cpu:{packages:{temp:[45]}}}});
      if(name==="DashboardUptime")return data({info:{os:{uptime:12345}}});
      return response(name);
    });
  });
  it("serializes concurrent non-dashboard native requests and does not duplicate identical reads",async()=>{
    const gate=deferred();let blocked=false;
    await fixture(async(profile,calls,maximum)=>{
      const one=gqlRequest("query TestOne { __typename }",{},profile);
      await until(()=>blocked);
      const duplicate=gqlRequest("query TestOne { __typename }",{},profile);
      const other=gqlRequest("query TestTwo { __typename }",{},profile);
      assert.deepEqual(calls,["TestOne"]);gate.done();
      await Promise.all([one,duplicate,other]);
      assert.deepEqual(calls,["TestOne","TestTwo"]);assert.equal(maximum(),1);
    },async name=>{if(name==="TestOne"){blocked=true;await gate.promise;}return data({__typename:"Query"});});
  });
  it("keeps reads after a queued mutation separate from the pre-write result",async()=>{
    const gate=deferred();let blocked=false,reads=0;
    await fixture(async(profile,calls,maximum)=>{
      const before=gqlRequest("query ReadBeforeAfter { __typename }",{},profile);
      await until(()=>blocked);
      const write=gqlRequest("mutation WriteOnce { __typename }",{},profile);
      const after=gqlRequest("query ReadBeforeAfter { __typename }",{},profile);
      gate.done();await Promise.all([before,write,after]);
      assert.deepEqual(calls,["ReadBeforeAfter","WriteOnce","ReadBeforeAfter"]);
      assert.equal(maximum(),1);
    },async name=>{if(name==="ReadBeforeAfter"&&++reads===1){blocked=true;await gate.promise;}return data({__typename:"Query"});});
  });
  it("accepts missing/null fields without inventing counts or crashing mapping",async()=>{
    await fixture(async profile=>{
      const read=()=>readProgressiveOverview(profile,30_000);
      read();await until(()=>!read().refreshing);
      const overview=read().overview!;
      assert.equal(overview.cpuPercent,null);
      assert.equal(overview.cpuCores,null);
      assert.equal(overview.arrayUsagePercent,null);
      assert.equal(overview.parity.errors,null);
      assert.equal(overview.dockerSummary,null);
      assert.equal(overview.unreadNotifications.total,null);
      assert.deepEqual(overview.notifications,[]);
    },name=>name==="DashboardIdentityCore"?response(name):name==="DashboardTotals"?data({metrics:{cpu:null,memory:null}}):name==="DashboardStorage"?data({array:{state:null,parityCheckStatus:null}}):data({}));
  });
});
