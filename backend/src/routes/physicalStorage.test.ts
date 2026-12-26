import assert from "node:assert/strict";
import http from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {it} from "node:test";
import express from "express";
const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,"127.0.0.1",()=>resolve((server.address() as import("node:net").AddressInfo).port)));
const close=(server:http.Server)=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});
it("physical inventory is explicit, coalesced, independent of array data, and scoped to the unchanged saved profile",async()=>{
  const cwd=process.cwd(),dir=await mkdtemp(path.join(tmpdir(),"unraid-physical-storage-"));
  const oldKey=process.env.UNRAID_BFF_ENCRYPTION_KEY;
  let release!:()=>void,arrived!:()=>void;
  const gate=new Promise<void>(r=>release=r),started=new Promise<void>(r=>arrived=r);
  const ops:string[]=[];
  const native=http.createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const query=JSON.parse(Buffer.concat(chunks).toString()).query as string;
    const op=query.match(/query (\w+)/)?.[1]??"unknown";ops.push(op);
    if(op==="PhysicalDiskInventory"){
      arrived();await gate;
      res.end(JSON.stringify({data:{disks:[{serialNum:req.headers["x-api-key"]==="fixture-A"?"SERIAL-A":"SERIAL-B",device:"/dev/sda",name:"Fixture disk",temperature:33,size:1024,smartStatus:"PASSED"}]}}));return;
    }
    if(op==="Array"){
      res.end(JSON.stringify({errors:[{message:'Cannot query field "status" on type "ArrayDisk"'}]}));return;
    }
    if(op==="ArrayLegacy"){
      res.end(JSON.stringify({data:{array:{state:"STARTED",disks:[{id:"disk1",name:"disk1",device:"sda",fsUsed:100,fsFree:200,size:300,numErrors:0}]}}}));return;
    }
    res.statusCode=500;res.end();
  });
  let bff:http.Server|undefined;
  try{
    process.chdir(dir);process.env.UNRAID_BFF_ENCRYPTION_KEY="synthetic-physical-storage-test";
    const nativePort=await listen(native);
    const {saveServer,setActiveServer}=await import("../services/secretStore.js");
    const {apiRouter}=await import("./api.js");
    const common={baseUrl:"http://127.0.0.1:"+nativePort,trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000"};
    const a=await saveServer({...common,name:"Fixture A",apiKey:"fixture-A"});
    const b=await saveServer({...common,name:"Fixture B",apiKey:"fixture-B"});
    await setActiveServer(a.id);
    const app=express();app.use(express.json());app.use("/api",apiRouter);
    bff=http.createServer(app);const origin="http://127.0.0.1:"+await listen(bff);
    const get=(path:string,id:string)=>fetch(origin+path,{headers:{"x-unraid-server-id":id},signal:AbortSignal.timeout(4000)});
    assert.equal((await get("/api/array/physical","wrong")).status,502);assert.deepEqual(ops,[]);
    const pending=get("/api/array/physical",a.id);await started;
    const simultaneous=get("/api/array/physical",a.id);
    const array=await get("/api/array",a.id);assert.equal(array.status,200);
    assert.equal((await array.json()).state,"STARTED");
    assert.deepEqual(ops,["PhysicalDiskInventory","Array","ArrayLegacy"]);
    assert.equal((await get("/api/array",a.id)).status,200);assert.deepEqual(ops,["PhysicalDiskInventory","Array","ArrayLegacy","ArrayLegacy"]);
    await setActiveServer(b.id);release();
    assert.equal((await pending).status,502);assert.equal((await simultaneous).status,502);
    const result=await get("/api/array/physical",b.id);assert.equal(result.status,200);
    const body=await result.json();assert.equal(body.serverId,b.id);assert.equal(body.devices[0].serial,"SERIAL-B");
    assert.equal(ops.filter(op=>op==="PhysicalDiskInventory").length,2);
  }finally{
    release();if(bff)await close(bff);await close(native);
    process.chdir(cwd);if(oldKey===undefined)delete process.env.UNRAID_BFF_ENCRYPTION_KEY;else process.env.UNRAID_BFF_ENCRYPTION_KEY=oldKey;
    await rm(dir,{recursive:true,force:true});
  }
});
