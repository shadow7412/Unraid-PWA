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
it("Docker deletion requires exact full ID, named state and server; only native force removal without image, never replayed",async()=>{
  const cwd=process.cwd(),dir=await mkdtemp(path.join(tmpdir(),"docker-delete-fixture-")),oldEnv={...process.env};
  const id="fixture:"+"a".repeat(64),replacement="fixture:"+"b".repeat(64);
  let rows=[{id,names:["/Synthetic container"],state:"RUNNING"}],mutationResult:unknown=true,fail=false;
  let gate:Promise<void>|null=null,arrived:()=>void=()=>undefined;
  const ops:string[]=[],mutations:Array<{query:string;variables:unknown}>=[];
  const native=http.createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks).toString()),op=body.query.match(/(?:query|mutation) (\w+)/)?.[1]??"unknown";
    ops.push(op);
    if(op==="DockerDeleteIdentity"){arrived();if(gate)await gate;res.end(JSON.stringify({data:{docker:{containers:rows}}}));return;}
    if(op==="DockerDelete"){
      mutations.push(body);
      if(fail){res.statusCode=503;res.end("fixture failure");return;}
      if(mutationResult===true)rows=[];
      res.end(JSON.stringify({data:{docker:{removeContainer:mutationResult}}}));return;
    }
    res.statusCode=500;res.end();
  });
  let bff:http.Server|undefined;
  try{
    process.chdir(dir);process.env.UNRAID_BFF_ENCRYPTION_KEY="synthetic-docker-delete";
    const port=await listen(native);
    const {saveServer,setActiveServer,updateServer}=await import("../services/secretStore.js"),{apiRouter}=await import("./api.js");
    const common={baseUrl:"http://127.0.0.1:"+port,trustSelfSigned:false,createdAt:"",accentColor:"#000000",apiKey:"synthetic"};
    const a=await saveServer({...common,name:"Fixture A",scopes:["docker:update_any","docker:delete_any"]});
    const b=await saveServer({...common,name:"Fixture B",scopes:["docker:update_any"]});
    await setActiveServer(a.id);
    const app=express();app.use(cookieParser());app.use(express.json());app.use("/api",apiRouter);
    bff=http.createServer(app);const origin="http://127.0.0.1:"+await listen(bff);
    const post=(target=id,serverId:string|undefined=a.id,name="Synthetic container",state="RUNNING",csrf=true)=>fetch(origin+"/api/docker/"+encodeURIComponent(target)+"/delete",{
      method:"POST",headers:{"content-type":"application/json",cookie:"unpwa_csrf=fixture",...(csrf?{"x-csrf-token":"fixture"}:{}),...(serverId?{"x-unraid-server-id":serverId}:{})},
      body:JSON.stringify({name,state}),
    });
    assert.equal((await post(id,a.id,"Synthetic container","RUNNING",false)).status,403);
    assert.equal((await post(id,"")).status,400);
    assert.equal((await post("a".repeat(12))).status,400);
    assert.equal((await post(id,b.id)).status,409);assert.deepEqual(ops,[]);
    assert.equal((await post(id,a.id,"Wrong name")).status,409);
    assert.equal((await post(id,a.id,"Synthetic container","EXITED")).status,409);
    assert.equal((await post(replacement)).status,409);assert.equal(mutations.length,0);
    await setActiveServer(b.id);assert.equal((await post(id,b.id)).status,403);await setActiveServer(a.id);
    mutationResult=false;assert.equal((await post()).status,500);assert.equal(mutations.length,1);
    fail=true;assert.equal((await post()).status,500);assert.equal(mutations.length,2);
    fail=false;mutationResult=true;
    let release!:()=>void;gate=new Promise<void>(r=>release=r);
    const started=new Promise<void>(r=>arrived=r);
    const pending=post();await started;
    assert.equal((await post()).status,409);
    await setActiveServer(b.id);release();assert.equal((await pending).status,409);
    assert.equal(mutations.length,2);await setActiveServer(a.id);
    // Key rotation on the same saved profile during the identity read also
    // invalidates the confirmed operation.
    let release2!:()=>void;gate=new Promise<void>(r=>release2=r);
    const started2=new Promise<void>(r=>arrived=r);
    const pending2=post();await started2;
    await updateServer(a.id,{apiKey:"rotated"});release2();assert.equal((await pending2).status,409);
    assert.equal(mutations.length,2);gate=null;
    assert.equal((await post()).status,200);assert.equal(mutations.length,3);
    for(const mutation of mutations){
      assert.equal(mutation.query,"mutation DockerDelete($id: PrefixedID!) { docker { removeContainer(id: $id, withImage: false) } }");
      assert.deepEqual(mutation.variables,{id});
    }
    assert.equal((await post()).status,409);assert.equal(mutations.length,3);
  }finally{
    if(bff)await close(bff);await close(native);process.chdir(cwd);
    for(const key of Object.keys(process.env))if(!(key in oldEnv))delete process.env[key];
    Object.assign(process.env,oldEnv);await rm(dir,{recursive:true,force:true});
  }
});
