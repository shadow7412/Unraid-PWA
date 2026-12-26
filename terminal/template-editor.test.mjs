import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createTerminalServer} from "./server.mjs";
import {handleTemplateEditor,requestSchema} from "./template-editor.mjs";
import {templateRevision} from "./templatePatch.js";
const id="a".repeat(64),rev="b".repeat(64);
const privateXml='<Container><Name>example</Name><Repository>example:v1</Repository><Network>bridge</Network><Config Name="Token" Target="API_TOKEN" Type="Variable" Mask="true">very-private-fixture</Config><Config Name="Port" Target="8080" Type="Port" Mode="tcp">8090</Config><Config Name="Path" Target="/config" Type="Path" Mode="rw">/mnt/user/example</Config><Unknown>preserve</Unknown></Container>';
function load(template=privateXml){
 const labels=template?{"net.unraid.docker.managed":"dockerman"}:{};
 return {revision:rev,templateRevision:template===null?null:templateRevision(template),template,
   old:{Id:id,Name:"/example",Config:{Image:"example:v1",Labels:labels,Env:["API_TOKEN=very-private-fixture"]},
     HostConfig:{NetworkMode:"bridge",PortBindings:{"8080/tcp":[{HostIp:"",HostPort:"8090"}]},Binds:["/mnt/user/example:/config:rw"]},
     Mounts:[{Type:"bind",Source:"/mnt/user/example",Destination:"/config",RW:true}],
     NetworkSettings:{Networks:{bridge:{}}}},image:{}};
}
test("broker projects only redacted data, stages existing XML changes and adopts only at Save",async()=>{
 const calls=[];
 let privateLoad=load();
 const host=async(_profile,_client,req)=>{calls.push(req);return {ok:true,result:req.action==="load"?privateLoad:{status:"saved",containerId:"c".repeat(64)}}};
 const result=await handleTemplateEditor({id,action:"load"},{},()=>{},host);
 assert.equal(result.ok,true);assert.equal(result.result.action,"edit");assert.equal(result.result.view.rows[0].value,null);
 assert.ok(!JSON.stringify(result).includes("very-private-fixture"));assert.ok(!JSON.stringify(result).includes("Unknown"));
 assert.equal(calls.length,1);
 await handleTemplateEditor({id,action:"save",revision:rev,templateRevision:privateLoad.templateRevision,changes:[{kind:"set",type:"Port",target:"8080",value:"8091",mode:"tcp"}]},{},()=>{},host);
 const saved=calls.at(-1);
 assert.equal(saved.action,"save");assert.equal(saved.xml,privateXml.replace(">8090<",">8091<"));assert.equal(saved.adopt,false);
 privateLoad=load(null);
 const adopt=await handleTemplateEditor({id,action:"load"},{},()=>{},host);
 assert.equal(adopt.result.action,"adopt");assert.deepEqual(adopt.result.warnings,[]);
 assert.ok(!JSON.stringify(adopt).includes("very-private-fixture"));
 await handleTemplateEditor({id,action:"save",revision:rev,templateRevision:null,changes:[]},{},()=>{},host);
 assert.equal(calls.at(-1).adopt,true);assert.ok(calls.at(-1).xml.includes("very-private-fixture"));
});
test("broker denies arbitrary commands, paths, stale revisions, management labels, false adoption and revoked save",async()=>{
 for(const input of [
  {id,action:"load",command:"ls"},{id:"abc",action:"load"},{id,action:"directories",value:"/mnt/user/../etc"},
  {id,action:"save",revision:rev,templateRevision:null,changes:[{kind:"repository",value:"--help"}]},
  {id,action:"save",revision:rev,templateRevision:null,changes:[{kind:"set",type:"Label",target:"net.unraid.docker.managed",value:"dockerman"}]},
  {id,action:"save",revision:rev,templateRevision:null,changes:[{kind:"add",type:"Path",target:"/data",value:"/mnt/user:/etc",name:"bad",mode:"rw"}]},
 ])assert.throws(()=>requestSchema(input));
 let calls=0;const host=async(_p,_c,req)=>{calls++;assert.equal(req.action,"load");return {ok:true,result:load()}};
 await assert.rejects(()=>handleTemplateEditor({id,action:"save",revision:"c".repeat(64),templateRevision:templateRevision(privateXml),changes:[]},{},()=>{},host),/changed/);
 await assert.rejects(()=>handleTemplateEditor({id,action:"save",revision:rev,templateRevision:templateRevision(privateXml),changes:[{kind:"set",type:"Port",target:"8080",value:"8091",mode:"tcp"}]},{},()=>{},host,()=>false),/authorization changed/);
 assert.equal(calls,2);
});
test("unrepresentable adoption produces a blocked draft; Compose is refused",async()=>{
 const privateLoad=load(null);privateLoad.old.HostConfig.SomeFutureOption=true;
 let calls=0;const host=async()=>{calls++;return {ok:true,result:privateLoad}};
 assert.match((await handleTemplateEditor({id,action:"load"},{},()=>{},host)).result.warnings.join(),/SomeFutureOption/);
 await assert.rejects(()=>handleTemplateEditor({id,action:"save",revision:rev,templateRevision:null,changes:[]},{},()=>{},host),/Resolve unsupported/);
 privateLoad.old.Config.Labels["com.docker.compose.project"]="stack";
 assert.equal((await handleTemplateEditor({id,action:"load"},{},()=>{},host)).ok,false);
 assert.equal(calls,3);
});
test("same-origin exact owner, host opt-in and profile binding required at HTTP route",async t=>{
 const cfg={origin:"https://x.test",owner:"owner",proxySecret:"fixture",authUrl:"https://a.test/api/authz/auth-request"};
 let enabled=true,authorized=true,revision="ssh-1",calls=0;
 const profile={serverId:"fixture",ssh:{},allowHost:true};
 const server=createTerminalServer(cfg,{store:{profile:id=>id==="fixture"?{...profile,revision,allowHost:enabled}:null},
   authorize:async()=>authorized,invokeTemplateHost:async()=>{calls++;return {ok:true,result:load()}}});
 server.listen(0,"127.0.0.1");await once(server,"listening");t.after(()=>server.close());
 const url="http://127.0.0.1:"+server.address().port+"/terminal-api/docker-template?server=fixture";
 const headers={origin:cfg.origin,cookie:"session=fixture","x-terminal-user":"owner","x-terminal-proxy-key":"fixture","x-terminal-client-ip":"127.0.0.1","content-type":"application/json","x-terminal-template":"1"};
 const send=(h=headers,route=url)=>fetch(route,{method:"POST",headers:h,body:JSON.stringify({id,action:"load"})});
 for(const h of [{...headers,origin:"https://evil.test"},{...headers,origin:""},{...headers,"x-terminal-user":"guest"},{...headers,"x-terminal-template":""},{...headers,"x-terminal-proxy-key":"guess"}])assert.equal((await send(h)).status,403);
 assert.equal((await send(headers,url+"&path=/etc/passwd")).status,400);
 assert.equal((await send(headers,url.replace("fixture","other"))).status,403);
 enabled=false;assert.equal((await send()).status,403);enabled=true;
 authorized=false;assert.equal((await send()).status,403);authorized=true;
 assert.equal(calls,0);
 const response=await send();assert.equal(response.status,200);assert.equal(calls,1);
 assert.ok(!JSON.stringify(await response.json()).includes("very-private-fixture"));
});

test("fixed SSH command receives typed JSON on stdin; user strings are never shell arguments",async()=>{
  const {EventEmitter}=await import("node:events");
  const {runHostEditor}=await import("./template-editor.mjs");
  const commandLog=[],inputLog=[];
  class Stream extends EventEmitter{
    close(){}
    end(data){inputLog.push(JSON.parse(data.toString()));queueMicrotask(()=>{this.emit("data",Buffer.from(JSON.stringify({ok:true,result:["/mnt/user/archive"]})));this.emit("close",0)});}
  }
  class SSH extends EventEmitter{
    connect(){queueMicrotask(()=>this.emit("ready"))}
    exec(command,cb){commandLog.push(command);cb(null,new Stream())}
    end(){}
  }
  const input={action:"directories",id,value:"/mnt/user/'; echo unsafe; '"};
  const reply=await runHostEditor({ssh:{}},()=>new SSH(),input);
  assert.equal(reply.ok,true);assert.deepEqual(inputLog,[input]);
  assert.match(commandLog[0],/^python3 -c /);assert.ok(!commandLog[0].includes(input.value));assert.ok(!commandLog[0].includes(id));
});

test("folder membership projects only named folders, explicit precedence, guarded no-folder and stale writes",async()=>{
  const folders={first:{name:"Auto",regex:"^example$",containers:[],icon:""},second:{name:"Manual",regex:"",containers:["example"],icon:""}};
  let current={revision:rev,name:"example",label:null,folders};
  const calls=[];
  const host=async(_p,_c,request)=>{
    calls.push(request);
    if(request.action==="folder-load")return {ok:true,result:current};
    assert.equal(request.action,"folder-save");
    current={...current,revision:"c".repeat(64),folders:{first:{...folders.first,containers:["example"]},second:{...folders.second,containers:[]}}};
    return {ok:true,result:current};
  };
  const call=input=>handleTemplateEditor({id,...input},{},()=>{},host);
  const view=await call({action:"folder-load"});
  assert.equal(view.result.folderId,"second");assert.equal(view.result.noFolderAllowed,false);
  assert.deepEqual(view.result.folders,[{id:"first",name:"Auto"},{id:"second",name:"Manual"}]);
  assert.ok(!JSON.stringify(view).includes("containers"));
  const denied=await call({action:"folder-save",revision:rev,folderId:null});
  assert.equal(denied.ok,false);assert.match(denied.error,/automatic/);
  assert.equal(calls.filter(c=>c.action==="folder-save").length,0);
  assert.equal((await call({action:"folder-save",revision:"d".repeat(64),folderId:"first"})).ok,false);
  await assert.rejects(()=>handleTemplateEditor({id,action:"folder-save",revision:rev,folderId:"first"},{},()=>{},host,()=>false),/authorization changed/);
  const saved=await call({action:"folder-save",revision:rev,folderId:"first"});
  assert.equal(saved.result.folderId,"first");
  assert.deepEqual(saved.result.folderMetadata,current.folders);
  assert.equal(calls.filter(c=>c.action==="folder-save").length,1);
  assert.throws(()=>requestSchema({id,action:"folder-save",revision:rev,folderId:"first",path:"/etc/passwd"}));
});

test("folder create uses the same immutable revision and owner recheck, returns only actual created folder metadata",async()=>{
 const current={revision:rev,name:"example",label:null,folders:{}};
 const created={revision:"c".repeat(64),name:"example",label:null,folders:{newid:{name:"New & Folder",containers:["example"],regex:"",icon:""}}};
 const calls=[];const host=async(_p,_c,req)=>{calls.push(req);return {ok:true,result:req.action==="folder-load"?current:created}};
 const req={id,action:"folder-create",revision:rev,name:"New & Folder"};
 assert.equal((await handleTemplateEditor({...req,revision:"d".repeat(64)},{},()=>{},host)).ok,false);
 await assert.rejects(()=>handleTemplateEditor(req,{},()=>{},host,()=>false),/authorization changed/);
 assert.deepEqual(calls.map(x=>x.action),["folder-load","folder-load"]);
 const result=await handleTemplateEditor(req,{},()=>{},host);
 assert.equal(result.ok,true);assert.equal(result.result.folderId,"newid");
 assert.deepEqual(result.result.folders,[{id:"newid",name:"New & Folder"}]);
 assert.deepEqual(result.result.folderMetadata,created.folders);
 assert.deepEqual(calls.at(-1),req);
 for(const bad of [""," ","<script>","a\u0000b"])assert.throws(()=>requestSchema({...req,name:bad}));
 assert.throws(()=>requestSchema({...req,path:"/etc/passwd"}));
});

test("image-only update uses existing verified model, exact revision, owner authorization and no arbitrary image or XML",async()=>{
 const privateLoad=load();privateLoad.updateAvailable=true;
 const calls=[];
 const host=async(_p,_c,req)=>{calls.push(req);return {ok:true,result:req.action==="load"?privateLoad:{status:"updated",containerId:"c".repeat(64)}}};
 const data=await handleTemplateEditor({id,action:"load"},{},()=>{},host);
 assert.equal(data.result.canUpdate,true);
 assert.ok(!JSON.stringify(data).includes("very-private-fixture"));
 const input={id,action:"update",revision:rev,templateRevision:privateLoad.templateRevision};
 assert.throws(()=>requestSchema({...input,changes:[]}),/Invalid editor request/);
 assert.throws(()=>requestSchema({...input,image:"evil:latest"}),/Invalid editor request/);
 await assert.rejects(()=>handleTemplateEditor({...input,revision:"d".repeat(64)},{},()=>{},host),/changed/);
 await assert.rejects(()=>handleTemplateEditor(input,{},()=>{},host,()=>false),/authorization changed/);
 privateLoad.updateAvailable=false;
 assert.equal((await handleTemplateEditor(input,{},()=>{},host)).ok,false);
 privateLoad.updateAvailable=true;
 privateLoad.old.Config.Labels["com.docker.compose.project"]="stack";
 assert.equal((await handleTemplateEditor(input,{},()=>{},host)).ok,false);
 delete privateLoad.old.Config.Labels["com.docker.compose.project"];
 assert.equal(calls.filter(c=>c.action==="update").length,0);
 const result=await handleTemplateEditor(input,{},()=>{},host);
 assert.equal(result.result.status,"updated");
 assert.deepEqual(calls.filter(c=>c.action==="update"),[input]);
});
