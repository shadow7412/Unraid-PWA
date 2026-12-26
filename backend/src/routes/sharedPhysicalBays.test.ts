import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {it} from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,"127.0.0.1",()=>resolve((server.address() as import("node:net").AddressInfo).port)));
const close=(server:http.Server)=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});
it("shared bays use existing owner session, CSRF and compare-and-swap across browsers; no SSH configuration required",async t=>{
  const cwd=process.cwd(),oldEnv={...process.env},dir=await mkdtemp(path.join(tmpdir(),"shared-physical-bays-"));
  let bff:http.Server|undefined;
  try{
    process.chdir(dir);process.env.UNRAID_BFF_ENCRYPTION_KEY="synthetic-physical-bays";
    process.env.UNRAID_BFF_TERMINAL_ORIGIN="https://fixture-pwa.example.test";
    process.env.UNRAID_BFF_TRUST_PROXY="true";
    const {saveServer,setActiveServer}=await import("../services/secretStore.js");
    const {apiRouter}=await import("./api.js");
    const common={baseUrl:"http://example.invalid",trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000",apiKey:"synthetic"};
    const a=await saveServer({...common,name:"Fixture A"}),b=await saveServer({...common,name:"Fixture B"});
    await setActiveServer(a.id);
    const app=express();app.use(cookieParser());app.use(express.json());app.use("/api",apiRouter);
    bff=http.createServer(app);const httpOrigin="http://127.0.0.1:"+await listen(bff);
    const realFetch=globalThis.fetch;let ownerChecks=0,guestChecks=0;
    t.mock.method(globalThis,"fetch",async(input:RequestInfo|URL,options?:RequestInit)=>{
      const url=new URL(String(input));if(url.origin!==process.env.UNRAID_BFF_TERMINAL_ORIGIN)return realFetch(input,options);
      assert.equal(url.pathname,"/terminal-api/status");assert.equal(options?.redirect,"manual");
      assert.equal(new Headers(options?.headers).get("origin"),process.env.UNRAID_BFF_TERMINAL_ORIGIN);
      const cookie=new Headers(options?.headers).get("cookie")??"";
      if(cookie.includes("session=owner")){ownerChecks++;return new Response(JSON.stringify({host:false,container:false}),{status:200});}
      guestChecks++;return new Response(null,{status:403});
    });
    const call=(suffix:string,id:string,cookie:string,body?:unknown,csrf=true,host="fixture-pwa.example.test")=>realFetch(httpOrigin+"/api/array/bays"+suffix,{
      method:body===undefined?"GET":"PUT",headers:{"x-unraid-server-id":id,"x-forwarded-host":host,cookie,...(csrf?{"x-csrf-token":"fixture"}:{}),...(body===undefined?{}:{"content-type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const owner="session=owner; unpwa_csrf=fixture",guest="session=guest; unpwa_csrf=fixture";
    const draft={revision:null,layout:{columns:2,bays:[{id:"00000000-0000-4000-8000-000000000001",label:"Bay 1",serial:"SERIAL-A"}]}};
    assert.equal((await (await call("/access",a.id,owner)).json()).canEdit,true);
    assert.equal((await (await call("/access",a.id,guest)).json()).canEdit,false);
    assert.equal((await call("",a.id,guest,draft)).status,403);
    assert.equal((await call("",a.id,owner,draft,false)).status,403);
    const checksBeforeWrongHost=ownerChecks;
    assert.equal((await call("",a.id,owner,draft,true,"foreign.example.test")).status,403);
    assert.equal(ownerChecks,checksBeforeWrongHost);
    assert.equal((await (await call("",a.id,guest)).json()).revision,null);
    const first=await call("",a.id,owner,draft);assert.equal(first.status,200);
    const state=await first.json();
    assert.deepEqual((await (await call("",a.id,guest)).json()),state);
    const simultaneous=await Promise.all([
      call("",a.id,owner,{...draft,revision:state.revision,layout:{...draft.layout,columns:3}}),
      call("",a.id,owner,{...draft,revision:state.revision,layout:{...draft.layout,columns:4}}),
    ]);
    assert.deepEqual(simultaneous.map(r=>r.status).sort(),[200,409]);
    const latest=await (await call("",a.id,guest)).json();assert.notEqual(latest.revision,state.revision);
    await setActiveServer(b.id);
    assert.equal((await call("",a.id,owner)).status,409);assert.equal((await call("",a.id,owner,draft)).status,409);
    assert.equal((await (await call("",b.id,guest)).json()).revision,null);
    assert.ok(ownerChecks>=4);assert.ok(guestChecks>=2);
  }finally{
    if(bff)await close(bff);process.chdir(cwd);
    for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];
    Object.assign(process.env,oldEnv);await rm(dir,{recursive:true,force:true});
  }
});
