import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,writeFile,chmod,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {it} from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,"127.0.0.1",()=>resolve((server.address() as import("node:net").AddressInfo).port)));
const close=(server:http.Server)=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});
const wait=()=>new Promise(r=>setTimeout(r,5));
async function until(check:()=>boolean|Promise<boolean>){const end=performance.now()+5000;while(!await check()){if(performance.now()>end)throw Error("fixture timed out");await wait();}}
it("progressive Docker paints real inventory and exact mounted folders before native grouping; icons never fan out GraphQL or send key off origin",async t=>{
  const cwd=process.cwd(),dir=await mkdtemp(path.join(tmpdir(),"unraid-docker-progressive-"));
  const oldEnv={...process.env};
  let unblock!:()=>void;const gate=new Promise<void>(r=>unblock=r);
  let organizerBlocked=false,inventoryFails=false;
  const ops:string[]=[],iconPaths:string[]=[];
  let now=Date.now();t.mock.method(Date,"now",()=>now);
  const rows=[{id:"a",names:["/alpha"],image:"fixture/alpha:latest",state:"RUNNING",labels:{"net.unraid.docker.icon":"https://example.invalid/alpha.png"}},
    {id:"b",names:["/media-one"],image:"fixture/media",state:"EXITED"},{id:"c",names:["/unmatched"],image:"fixture/c",state:"RUNNING"}];
  const native=http.createServer(async(req,res)=>{
    if(req.method==="GET"){
      iconPaths.push(req.url??"");
      assert.equal(req.headers["x-api-key"],"fixture-A");
      if(req.url==="/plugins/dynamix.docker.manager/images/alpha-icon.png"){res.setHeader("Content-Type","image/png");res.end(Buffer.from([137,80,78,71]));}
      else{res.statusCode=404;res.end();}
      return;
    }
    const chunks=[];for await(const c of req)chunks.push(c);
    const query=JSON.parse(Buffer.concat(chunks).toString()).query as string;
    const op=query.match(/query (\w+)/)?.[1]??"unknown";ops.push(op);
    const key=req.headers["x-api-key"];
    if(op==="Docker"){
      if(inventoryFails){res.statusCode=503;res.end(JSON.stringify({errors:[{message:"fixture downstream failed"}]}));return;}
      if(query.includes("webUiUrl")){res.end(JSON.stringify({errors:[{message:'Cannot query field "webUiUrl" on type "DockerContainer"'}]}));return;}
      res.end(JSON.stringify({data:{docker:{containers:key==="fixture-A"?rows:[{...rows[0],names:["/foreign"]}]}}}));return;
    }
    if(op==="DockerUpdateStatuses"){
      res.end(JSON.stringify({data:{docker:{containerUpdateStatuses:key==="fixture-A"?[
        {name:"alpha",updateStatus:"UPDATE_AVAILABLE"},{name:"media-one",updateStatus:"REBUILD_READY"},{name:"unmatched",updateStatus:"UNKNOWN"}]:
        [{name:"foreign",updateStatus:"UP_TO_DATE"}]}}}));return;
    }
    if(op==="DockerOrganizer"){
      if(key==="fixture-A"){organizerBlocked=true;await gate;}
      const views=key==="fixture-B"?[{id:"default",rootId:"root",flatEntries:[{id:"g",type:"folder",name:"Native only",parentId:"root"},{id:"e",type:"container",parentId:"g",meta:{id:"a"}}]}]:[];
      res.end(JSON.stringify({data:{docker:{organizer:{views}}}}));return;
    }
    res.statusCode=500;res.end();
  });
  let bff:http.Server|undefined;
  try{
    process.chdir(dir);process.env.UNRAID_BFF_ENCRYPTION_KEY="synthetic-encryption-key-docker";
    const port=await listen(native);
    const {saveServer,setActiveServer}=await import("../services/secretStore.js");
    const {apiRouter}=await import("./api.js");
    const common={baseUrl:"http://127.0.0.1:"+port,trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000"};
    const a=await saveServer({...common,name:"Fixture A",apiKey:"fixture-A"});
    const b=await saveServer({...common,name:"Fixture B",apiKey:"fixture-B"});
    const file=path.join(dir,"docker.json");
    await writeFile(file,JSON.stringify({
      first:{name:"Fixture Manual",icon:"https://example.invalid/folder-icon.png",regex:"",containers:["alpha"],settings:{},actions:{}},
      second:{name:"Fixture Regex",icon:"https://example.invalid/regex-icon.png",regex:"^media-",containers:[],settings:{},actions:{}}
    }));await chmod(file,0o444);
    process.env.UNRAID_BFF_FOLDER_VIEW_FILE=file;process.env.UNRAID_BFF_FOLDER_VIEW_SERVER_ID=a.id;
    const app=express();app.use(cookieParser());app.use(express.json());app.use("/api",apiRouter);
    bff=http.createServer(app);const origin="http://127.0.0.1:"+await listen(bff);
    async function snapshot(id:string){
      const response=await fetch(origin+"/api/docker",{headers:{"x-unraid-server-id":id,"x-unraid-docker-progressive":"1","x-unraid-docker-interval":"2000"},signal:AbortSignal.timeout(1000)});
      assert.equal(response.headers.get("cache-control"),"no-store");assert.equal(response.status,200);
      return response.json();
    }
    assert.equal((await snapshot(a.id)).docker,null);
    await until(()=>organizerBlocked);
    const partial=await snapshot(a.id);
    assert.equal(partial.docker.containers.length,3);assert.equal(partial.refreshing,true);
    assert.equal(partial.docker.organizerSource,"legacy");
    assert.deepEqual(partial.docker.organizer.map((f:{type:string;name?:string;containerId?:string})=>f.name??f.containerId),["Fixture Manual","Fixture Regex","c"]);
    assert.equal(partial.docker.organizer[1].children[0].containerId,"b");
    const initialOps=ops.slice();
    await Promise.all(Array.from({length:10},()=>snapshot(a.id)));
    assert.deepEqual(ops,initialOps);
    // Both requests reuse icon metadata and the same binary fetch; a third
    // party URL is never fetched by the BFF with the upstream API key.
    const icon=()=>fetch(origin+"/api/docker/a/icon?serverId="+a.id,{signal:AbortSignal.timeout(1000)});
    const icons=await Promise.all([icon(),icon()]);
    for(const res of icons){assert.equal(res.status,200);assert.equal(res.headers.get("cache-control"),"private, no-store");await res.arrayBuffer();}
    assert.deepEqual(iconPaths,["/plugins/dynamix.docker.manager/images/alpha-icon.png"]);
    assert.deepEqual(ops,initialOps);
    unblock();await until(async()=>!(await snapshot(a.id)).refreshing);
    await until(async()=>(await snapshot(a.id)).docker.containers[0].updateStatus==="UPDATE_AVAILABLE");
    assert.equal((await snapshot(a.id)).docker.containers[1].updateStatus,"REBUILD_READY");
    assert.equal((await snapshot(a.id)).docker.containers[2].updateStatus,undefined);
    assert.equal(ops.filter(x=>x==="DockerUpdateStatuses").length,1);
    const before=ops.filter(x=>x==="Docker").length;
    now+=2500;await snapshot(a.id);
    await until(async()=>!(await snapshot(a.id)).refreshing);
    assert.equal(ops.filter(x=>x==="Docker").length,before+1);
    assert.equal(ops.filter(x=>x==="DockerOrganizer").length,1);
    inventoryFails=true;now+=2500;await snapshot(a.id);
    await until(async()=>!(await snapshot(a.id)).refreshing);
    const failed=await snapshot(a.id);assert.equal(failed.stale,true);assert.equal(failed.docker.containers.length,3);assert.equal(failed.docker.containers[0].updateStatus,undefined);
    inventoryFails=false;
    await setActiveServer(b.id);assert.equal((await snapshot(b.id)).docker,null);
    await until(async()=>!(await snapshot(b.id)).refreshing);
    const fresh=await snapshot(b.id);assert.equal(fresh.docker.organizerSource,"native");assert.equal(fresh.docker.containers[0].name,"foreign");
    assert.equal((await icon()).status,404);
    // No owner-derived groups flow into the shared per-profile snapshot. The
    // real route forwards the caller cookie only to the fixed broker origin,
    // then overlays the result for that exact session.
    delete process.env.UNRAID_BFF_FOLDER_VIEW_FILE;
    process.env.UNRAID_BFF_TERMINAL_ORIGIN="https://fixture-pwa.example.test";
    process.env.UNRAID_BFF_TRUST_PROXY="true";
    const realFetch=globalThis.fetch;
    let brokerReads=0,guestReads=0;
    t.mock.method(globalThis,"fetch",async(input:RequestInfo|URL,options?:RequestInit)=>{
      const url=new URL(String(input));
      if(url.origin!==process.env.UNRAID_BFF_TERMINAL_ORIGIN)return realFetch(input,options);
      assert.equal(url.pathname,"/terminal-api/folder-view");
      assert.equal(url.searchParams.get("server"),a.id);
      const cookie=new Headers(options?.headers).get("cookie");
      if(cookie!=="session=owner"){guestReads++;return new Response(null,{status:403});}
      brokerReads++;
      return new Response(JSON.stringify({serverId:a.id,folders:{owner:{name:"Owner folder",containers:["alpha"],icon:"https://example.invalid/owner.png",regex:""}}}),{status:200});
    });
    await setActiveServer(a.id);now+=35_000;
    const ownerSnapshot=async(cookie:string)=>{
      const r=await realFetch(origin+"/api/docker",{headers:{"x-unraid-server-id":a.id,"x-unraid-docker-progressive":"1","x-unraid-docker-interval":"2000","x-forwarded-host":"fixture-pwa.example.test",cookie}});
      return r.json();
    };
    await ownerSnapshot("session=owner");
    await until(async()=>{const r=await ownerSnapshot("session=owner");return r.docker?.organizer?.some((g:{name?:string})=>g.name==="Owner folder")&&!r.refreshing;});
    const guest=await ownerSnapshot("session=guest");
    assert.equal(guest.docker.organizerSource,"flat");
    await until(async()=>!(await ownerSnapshot("session=guest")).refreshing);
    assert.equal((await ownerSnapshot("session=guest")).docker.organizerSource,"flat");
    assert.equal(brokerReads,1);assert.equal(guestReads,1);
    const authoritative=await realFetch(origin+"/api/docker",{headers:{"x-forwarded-host":"fixture-pwa.example.test",cookie:"session=owner","x-unraid-server-id":a.id}});
    assert.equal(authoritative.status,200);
    assert.equal((await authoritative.json()).organizer[0].name,"Owner folder");
    assert.equal(brokerReads,2); // authoritative folder action must re-read
    assert.equal(ops.some(x=>x==="DockerIconMeta"),false);
  }finally{
    unblock();
    if(bff)await close(bff);await close(native);
    process.chdir(cwd);process.env=oldEnv;await chmod(path.join(dir,"docker.json"),0o600).catch(()=>undefined);await rm(dir,{recursive:true,force:true});
  }
});
