import assert from "node:assert/strict";
import {test} from "node:test";
import {once} from "node:events";
import {generateKeyPairSync,randomBytes} from "node:crypto";
import {mkdtempSync,rmSync,readFileSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {SshSettingsStore} from "./ssh-settings.mjs";
import {createTerminalServer} from "./server.mjs";
import {WebSocket} from "ws";

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),"terminal-settings-test-"));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const file=join(directory,"settings.enc");
  const key=randomBytes(32);
  const privateKey=generateKeyPairSync("rsa",{modulusLength:2048,privateKeyEncoding:{type:"pkcs1",format:"pem"},publicKeyEncoding:{type:"pkcs1",format:"pem"}}).privateKey;
  return {file,key,privateKey,store:new SshSettingsStore(file,key),
    input:{host:"server.example.test",port:22,username:"owner",fingerprint:"SHA256:"+randomBytes(32).toString("base64").replace(/=+$/,""),allowHost:true,privateKey}};
}
test("per-server keys are encrypted, write-only, persistent, and independently removed",t=>{
  const f=fixture(t);
  assert.deepEqual(f.store.public("server-a"),{configured:false});
  assert.equal(f.store.profile("server-a"),null);
  const saved=f.store.save("server-a",f.input);
  assert.equal(saved.configured,true);assert.equal("privateKey" in saved,false);
  assert.equal(statSync(f.file).mode&0o777,0o600);
  assert.ok(!readFileSync(f.file,"utf8").includes("PRIVATE KEY"));
  assert.ok(!readFileSync(f.file,"utf8").includes(f.input.host));
  const reopened=new SshSettingsStore(f.file,f.key);
  assert.deepEqual(reopened.public("server-a"),saved);
  assert.equal(reopened.profile("server-a").ssh.privateKey,f.privateKey.trim());
  assert.throws(()=>new SshSettingsStore(f.file,randomBytes(32)),/decrypt/);
  const {privateKey,...fields}=f.input;
  assert.throws(()=>reopened.save("server-a",{...fields,host:"other.example.test"}),/Re-enter/);
  assert.equal(reopened.save("server-a",{...fields,allowHost:false}).allowHost,false);
  reopened.save("server-b",{...f.input,host:"other.example.test"});
  reopened.remove("server-a");
  assert.equal(reopened.profile("server-a"),null);assert.ok(reopened.profile("server-b"));
  assert.throws(()=>reopened.save("server-c",{...f.input,privateKey:"bad"}),/private key/);
});
test("settings require owner, exact Origin, live auth and non-simple write; only configured server exposes terminal",async t=>{
  const f=fixture(t);
  const cfg={origin:"https://pwa.example.test",owner:"owner",
    proxySecret:"fixture-secret-assertion-fixture-secret"};
  let auth=true;
  const server=createTerminalServer(cfg,{store:f.store,authorize:async()=>auth});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.stopSessions();server.close();});
  const origin="http://127.0.0.1:"+server.address().port;
  const headers={origin:cfg.origin,cookie:"session=fixture","x-terminal-proxy-key":cfg.proxySecret,
    "x-terminal-user":"owner","x-terminal-client-ip":"127.0.0.1","x-terminal-settings":"1","content-type":"application/json"};
  const status=id=>fetch(origin+"/terminal-api/status?server="+id,{headers}).then(r=>r.json());
  const settings=origin+"/terminal-api/settings?server=server-a";
  const put=(h,body=f.input)=>fetch(settings,{method:"PUT",headers:h,body:JSON.stringify(body)});
  assert.deepEqual(await status("server-a"),{container:false,host:false});
  assert.equal((await put({...headers,origin:"https://evil.example.test"})).status,403);
  assert.equal((await put({...headers,"x-terminal-proxy-key":"bad"})).status,403);
  assert.equal((await put({...headers,"x-terminal-user":"guest"})).status,403);
  assert.equal((await put({...headers,"x-terminal-settings":"0"})).status,403);
  auth=false;assert.equal((await put(headers)).status,403);auth=true;
  const result=await put(headers);assert.equal(result.status,200);
  const saved=await result.json();
  assert.equal(saved.configured,true);assert.equal("privateKey" in saved,false);
  assert.deepEqual(await status("server-a"),{container:true,host:true});
  assert.deepEqual(await status("server-b"),{container:false,host:false});
  const loaded=await fetch(settings,{headers}).then(r=>r.json());assert.deepEqual(loaded,saved);
  const invalid=await put(headers,{...f.input,privateKey:"secret-not-a-key"});
  assert.equal(invalid.status,400);assert.ok(!(await invalid.text()).includes("secret-not-a-key"));
  assert.equal((await fetch(settings,{method:"DELETE",headers})).status,200);
  assert.deepEqual(await status("server-a"),{container:false,host:false});
  const ws=new WebSocket(origin.replace("http","ws")+"/terminal-api/ws?server=server-a&target=host",{headers});
  const rejection=await new Promise((resolve,reject)=>{ws.on("unexpected-response",(_req,res)=>{res.resume();resolve(res.statusCode)});ws.on("error",reject);});
  assert.equal(rejection,400);
});
