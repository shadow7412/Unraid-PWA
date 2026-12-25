import assert from "node:assert/strict";
import { describe, it } from "node:test";
import http from "node:http";
import { hasWriteScopes,validateDockerLogs,fetchOverviewCore,fetchOverviewDetails,isSchemaCompatibilityError } from "./unraidClient.js";

describe("hasWriteScopes", () => {
  it("accepts explicit write-like scopes", () => {
    assert.equal(hasWriteScopes(["docker:update_any"]), true);
    assert.equal(hasWriteScopes(["admin"]), true);
  });

  it("defaults to true when scopes are uncertain", () => {
    assert.equal(hasWriteScopes([]), true);
    assert.equal(hasWriteScopes(["read:monitoring"]), true);
  });

  it("returns false for clearly read-only scope sets", () => {
    assert.equal(hasWriteScopes(["read:docker", "read:vms", "read:array"]), false);
  });
});


describe("container logs",()=>{
  it("accepts the exact immutable target and preserves native message text",()=>{
    const id="docker:"+"a".repeat(64);
    assert.deepEqual(validateDockerLogs(id,{containerId:id,lines:[{timestamp:"2026-01-01T00:00:00Z",message:"<literal>"}],cursor:"ignored"}),{containerId:id,lines:[{timestamp:"2026-01-01T00:00:00Z",message:"<literal>"}]});
  });
  it("rejects cross-target responses and malformed content",()=>{
    assert.throws(()=>validateDockerLogs("wanted",{containerId:"other",lines:[]}));
    assert.throws(()=>validateDockerLogs("wanted",{containerId:"wanted",lines:[{message:42}]}));
  });
});


async function withNativeFixture(handler:(query:string)=>{status?:number;body:unknown}|Promise<{status?:number;body:unknown}>,run:(profile:import("./secretStore.js").StoredServer)=>Promise<void>){
  const server=http.createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const query=JSON.parse(Buffer.concat(chunks).toString()).query as string;
      const reply=await handler(query);res.statusCode=reply.status??200;
      res.setHeader("content-type","application/json");res.end(JSON.stringify(reply.body));
    }catch{res.statusCode=500;res.end();}
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const port=(server.address() as import("node:net").AddressInfo).port;
  try{await run({id:"fixture",name:"Fixture",baseUrl:"http://127.0.0.1:"+port,apiKey:"fixture",trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000"});}
  finally{await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));}
}
describe("native dashboard request budget",()=>{
  it("core is one independent request; unavailable optional telemetry is not reported as real zeros",async()=>{
    const queries:string[]=[];
    await withNativeFixture(query=>{queries.push(query);return {body:{data:{vars:{name:"Fixture"},metrics:{cpu:{percentTotal:0},memory:{percentTotal:20}}}}};},async profile=>{
      const core=await fetchOverviewCore(profile);
      assert.equal(core.serverName,"Fixture");assert.equal(core.cpuPercent,0);assert.equal(core.availability?.cpu,true);
      assert.equal(core.availability?.notifications,false);assert.equal(core.availability?.power,false);
    });
    assert.equal(queries.length,1);assert.match(queries[0],/query OverviewCore /);
  });
  it("transport/server failures never trigger compatibility fallback requests",async()=>{
    const queries:string[]=[];
    await withNativeFixture(query=>{queries.push(query);return {status:503,body:{errors:[{message:"unavailable"}]}};},async profile=>{
      await assert.rejects(fetchOverviewCore(profile));
      await assert.rejects(fetchOverviewDetails(profile));
    });
    assert.equal(queries.length,2);assert.match(queries[0],/query OverviewCore /);assert.match(queries[1],/query NativeDashboard /);
    assert.equal(isSchemaCompatibilityError(new Error("Unable to reach Unraid GraphQL endpoint: Request timeout")),false);
  });
  it("schema compatibility still retries only the needed alternate query",async()=>{
    const queries:string[]=[];
    await withNativeFixture(query=>{queries.push(query);return {body:queries.length===1?{errors:[{message:'Cannot query field "cpus" on type "CpuMetrics".'}]}:{data:{vars:{name:"Compatible"}}}};},async profile=>{
      const core=await fetchOverviewCore(profile);
      assert.equal(core.serverName,"Compatible");assert.equal(core.availability?.cpu,false);
    });
    assert.equal(queries.length,2);assert.match(queries[1],/query OverviewCoreCompatible /);
  });
  it("optional reads are sequential and use counts rather than full inventories",async()=>{
    const queries:string[]=[];let active=0,max=0;
    await withNativeFixture(async query=>{
      queries.push(query);active++;max=Math.max(max,active);
      await new Promise(r=>setTimeout(r,5));active--;
      if(query.includes("DashboardDockerCount"))return {body:{data:{docker:{containers:[{id:"a",state:"running"},{id:"b",state:"exited"},{id:"c",state:"unknown"}]}}}};
      if(query.includes("DashboardVmCount"))return {body:{data:{vms:{domains:[]}}}};
      return {body:{data:{}}};
    },async profile=>{const detail=await fetchOverviewDetails(profile);assert.deepEqual(detail.dockerSummary,{running:1,stopped:1});assert.deepEqual(detail.vmSummary,{running:0,stopped:0,paused:0,other:0});});
    assert.equal(max,1);assert.equal(queries.some(q=>q.includes("organizer")),false);
  });
});
