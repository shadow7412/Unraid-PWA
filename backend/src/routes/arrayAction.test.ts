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
it("confirmed array POST binds profile, rechecks fresh state and does not replay ambiguous mutations",async()=>{
  const cwd=process.cwd(),dir=await mkdtemp(path.join(tmpdir(),"array-action-fixture-")),oldEnv={...process.env};
  const calls:string[]=[],mutations:string[]=[];
  let state="STOPPED",failure:"none"|"schema"|"transport"="none",gate:Promise<void>|null=null,arrived:()=>void=()=>undefined;
  const native=http.createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks).toString()),op=body.query.match(/(?:query|mutation) (\w+)/)?.[1]??"unknown";
    calls.push(op);
    if(op==="ArrayActionState"){
      arrived();if(gate)await gate;res.end(JSON.stringify({data:{array:{state}}}));return;
    }
    if(op==="ArraySetState"){
      mutations.push(body.variables.desiredState);
      if(failure==="schema"){res.end(JSON.stringify({errors:[{message:'Cannot query field "setState" on type "ArrayMutations"'}]}));return;}
      if(failure==="transport"){res.statusCode=503;res.end("unavailable");return;}
      state=body.variables.desiredState==="START"?"STARTED":"STOPPED";
      res.end(JSON.stringify({data:{array:{setState:{id:"fixture"}}}}));return;
    }
    if(op==="ArrayAction"){mutations.push("legacy:"+body.variables.action);res.end(JSON.stringify({data:{arrayAction:{__typename:"Fixture"}}}));return;}
    res.statusCode=500;res.end();
  });
  let bff:http.Server|undefined;
  try{
    process.chdir(dir);process.env.UNRAID_BFF_ENCRYPTION_KEY="synthetic-array-action";
    const port=await listen(native);
    const {saveServer,setActiveServer}=await import("../services/secretStore.js"),{apiRouter}=await import("./api.js");
    const common={baseUrl:"http://127.0.0.1:"+port,trustSelfSigned:false,createdAt:"",accentColor:"#000000",apiKey:"synthetic"};
    const a=await saveServer({...common,name:"Fixture A",scopes:["array:update_any"]});
    const b=await saveServer({...common,name:"Fixture B",scopes:["read:array"]});
    await setActiveServer(a.id);
    const app=express();app.use(cookieParser());app.use(express.json());app.use("/api",apiRouter);
    bff=http.createServer(app);const origin="http://127.0.0.1:"+await listen(bff);
    const post=(action:string,id?:string,csrf=true)=>fetch(origin+"/api/array/"+action,{method:"POST",headers:{cookie:"unpwa_csrf=fixture",...(csrf?{"x-csrf-token":"fixture"}:{}),...(id?{"x-unraid-server-id":id}:{})}});
    assert.equal((await post("start",a.id,false)).status,403);
    assert.equal((await post("start",b.id)).status,409);assert.deepEqual(calls,[]);
    state="RECON_DISK";assert.equal((await post("start",a.id)).status,409);assert.deepEqual(mutations,[]);
    state="STOPPED";assert.equal((await post("stop",a.id)).status,409);assert.deepEqual(mutations,[]);
    assert.equal((await post("start",a.id)).status,200);assert.equal(state,"STARTED");assert.deepEqual(mutations,["START"]);
    assert.equal((await post("stop",a.id)).status,200);assert.equal(state,"STOPPED");assert.deepEqual(mutations,["START","STOP"]);
    failure="transport";assert.equal((await post("start",a.id)).status,500);assert.deepEqual(mutations,["START","STOP","START"]);
    failure="schema";assert.equal((await post("start",a.id)).status,200);assert.deepEqual(mutations,["START","STOP","START","START","legacy:start"]);
    failure="none";
    let release!:()=>void;gate=new Promise<void>(r=>release=r);
    const started=new Promise<void>(r=>arrived=r);
    const pending=post("start",a.id);await started;
    assert.equal((await post("start",a.id)).status,409);
    await setActiveServer(b.id);release();
    assert.equal((await pending).status,409);assert.equal(mutations.length,5);
    assert.equal((await post("start",b.id)).status,403);assert.equal(mutations.length,5);
  }finally{
    if(bff)await close(bff);await close(native);process.chdir(cwd);
    for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];
    Object.assign(process.env,oldEnv);await rm(dir,{recursive:true,force:true});
  }
});
