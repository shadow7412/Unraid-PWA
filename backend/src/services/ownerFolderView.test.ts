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
