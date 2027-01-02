import assert from "node:assert/strict";
import {it} from "node:test";
import {fetchOwnerFolderView,readOwnerFolderView} from "./ownerFolderView.js";
import type {StoredServer} from "./secretStore.js";
const profile:StoredServer={id:"fixture",name:"Fixture",baseUrl:"http://native.example.test",apiKey:"fixture",trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000"};
const env={UNRAID_BFF_TERMINAL_ORIGIN:"https://pwa.example.test"};
const folders={a:{name:"Fixture folder",containers:["alpha"],regex:"",icon:"https://example.invalid/icon.png"}};
it("uses only configured HTTPS origin, fixed path, exact profile and original session; never follows redirects",async()=>{
  let calls=0;
  const fetcher:typeof fetch=async(input,opts)=>{
    calls++;assert.equal(String(input),"https://pwa.example.test/terminal-api/folder-view?server=fixture");
    assert.equal(opts?.redirect,"manual");assert.deepEqual(opts?.headers,{cookie:"session=owner",origin:"https://pwa.example.test","cache-control":"no-store"});
    return new Response(JSON.stringify({serverId:"fixture",folders}),{status:200});
  };
  assert.deepEqual(await fetchOwnerFolderView(profile,"session=owner",env,fetcher),folders);
  assert.equal(await fetchOwnerFolderView(profile,"session=owner",{UNRAID_BFF_TERMINAL_ORIGIN:"http://pwa.example.test"},fetcher),null);
  assert.equal(await fetchOwnerFolderView(profile,"session=owner",{UNRAID_BFF_TERMINAL_ORIGIN:"https://pwa.example.test/wrong"},fetcher),null);
  assert.equal(await fetchOwnerFolderView(profile,undefined,env,fetcher),null);
  assert.equal(calls,1);
  for(const r of [new Response(null,{status:302,headers:{location:"https://attacker.example.test"}}),new Response(null,{status:403}),new Response(JSON.stringify({serverId:"other",folders}),{status:200})]){
    assert.equal(await fetchOwnerFolderView(profile,"session=owner",env,async()=>r),null);
  }
});
it("owner folder cache is coalesced, demand-only, and isolated by session/profile/key",async()=>{
  let requests=0,resolve!:()=>void;const gate=new Promise<void>(r=>resolve=r);
  const fetcher:typeof fetch=async(_input,opts)=>{
    requests++;await gate;
    const cookie=(opts?.headers as Record<string,string>).cookie;
    return cookie==="session=owner"?new Response(JSON.stringify({serverId:"fixture",folders}),{status:200}):new Response(null,{status:403});
  };
  for(let i=0;i<8;i++){const {value,refreshing}=readOwnerFolderView(profile,"session=owner",env,fetcher);assert.deepEqual({value,refreshing},{value:null,refreshing:true});}
  assert.equal(requests,1);resolve();await new Promise(r=>setTimeout(r,10));
  const {value,refreshing}=readOwnerFolderView(profile,"session=owner",env,fetcher);assert.deepEqual({value,refreshing},{value:folders,refreshing:false});
  assert.equal(readOwnerFolderView(profile,"session=guest",env,fetcher).refreshing,true);
  assert.equal(readOwnerFolderView({...profile,apiKey:"changed"},"session=owner",env,fetcher).refreshing,true);
  assert.equal(readOwnerFolderView({...profile,id:"other"},"session=owner",env,fetcher).refreshing,true);
  assert.equal(requests,4);await new Promise(r=>setTimeout(r,10));
  const guest=readOwnerFolderView(profile,"session=guest",env,fetcher);assert.equal(guest.value,null);assert.equal(guest.refreshing,false);
});

it("verified folder save updates only authorized exact-profile websocket entries, never pending guest or foreign profile",async()=>{
  const {ownerFolderMembership,cachedOwnerFolderView}=await import("./ownerFolderView.js");
  const p={...profile,id:"membership-test"};
  let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  const reader:typeof fetch=async(_input,opts)=>{
    const cookie=(opts?.headers as Record<string,string>).cookie;
    if(cookie==="session=pending"){await gate;return new Response(null,{status:403});}
    return new Response(JSON.stringify({serverId:p.id,folders}),{status:200});
  };
  const a=readOwnerFolderView(p,"session=a",env,reader).key;
  const b=readOwnerFolderView(p,"session=b",env,reader).key;
  const guest=readOwnerFolderView(p,"session=pending",env,reader).key;
  await new Promise(r=>setTimeout(r,10));
  const updated={a:{...folders.a,containers:[]}};
  const input={action:"folder-save",id:"a".repeat(64),revision:"b".repeat(64),folderId:null};
  const writer:typeof fetch=async(url,opts)=>{
    assert.equal(String(url),"https://pwa.example.test/terminal-api/docker-template?server=membership-test");
    assert.equal(opts?.redirect,"manual");assert.equal(JSON.parse(String(opts?.body)).action,"folder-save");
    return new Response(JSON.stringify({ok:true,result:{revision:"c".repeat(64),folderId:null,folders:[{id:"a",name:"Fixture folder"}],noFolderAllowed:true,folderMetadata:updated}}));
  };
  const result=await ownerFolderMembership(p,"session=a",input,env,writer);
  assert.equal(result.status,200);assert.ok(!JSON.stringify(result.body).includes("folderMetadata"));
  assert.deepEqual(cachedOwnerFolderView(p,a).value,updated);assert.deepEqual(cachedOwnerFolderView(p,b).value,updated);
  assert.equal(cachedOwnerFolderView(p,guest).value,null);
  assert.equal(cachedOwnerFolderView({...p,apiKey:"changed"},a).value,null);
  release();await new Promise(r=>setTimeout(r,10));assert.equal(cachedOwnerFolderView(p,guest).value,null);
  const denied=await ownerFolderMembership(p,"session=a",input,env,async()=>new Response(null,{status:302,headers:{location:"https://evil.test"}}));
  assert.equal(denied.status,403);assert.deepEqual(cachedOwnerFolderView(p,a).value,updated);
});

it("confirmed new folder distributes actual metadata to authorized profile without another native read",async()=>{
 const {ownerFolderMembership,cachedOwnerFolderView}=await import("./ownerFolderView.js");
 const p={...profile,id:"create-test"},cookie="session=create-owner";
 const key=readOwnerFolderView(p,cookie,env,async()=>new Response(JSON.stringify({serverId:p.id,folders:{}}),{status:200})).key;
 await new Promise(r=>setTimeout(r,10));
 const created={newid:{name:"New folder",containers:["alpha"],regex:"",icon:""}};
 const result=await ownerFolderMembership(p,cookie,{action:"folder-create",id:"a".repeat(64),revision:"b".repeat(64),name:"New folder"},env,async(_url,opts)=>{
   assert.equal(JSON.parse(String(opts?.body)).action,"folder-create");
   return new Response(JSON.stringify({ok:true,result:{revision:"c".repeat(64),folderId:"newid",folders:[{id:"newid",name:"New folder"}],noFolderAllowed:true,folderMetadata:created}}));
 });
 assert.equal(result.status,200);assert.deepEqual(cachedOwnerFolderView(p,key).value,created);
 assert.ok(!JSON.stringify(result.body).includes("folderMetadata"));
});
