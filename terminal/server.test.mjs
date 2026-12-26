import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createHash, generateKeyPairSync } from "node:crypto";
import ssh2 from "ssh2";
const { Server, utils } = ssh2;
import { WebSocket } from "ws";
import { createTerminalServer, parseTarget, verifyAuthelia } from "./server.mjs";

const id = "a".repeat(64);
const cfg = { origin:"https://server.example.test", authUrl:"https://auth.example.test/api/authz/auth-request",
  owner:"owner", proxySecret:"fixture-proxy-secret-fixture-proxy-secret", serverId:"server-1", allowHost:true,
  ssh:{} };
const headers = {origin:cfg.origin, cookie:"authelia_session=fixture", "x-terminal-user":"owner",
  "x-terminal-proxy-key":cfg.proxySecret,"x-terminal-client-ip":"127.0.0.1"};
const fixtureStore = profile => {let removed=false;return {profile:id=>!removed&&id===profile.serverId?profile:null,public:()=>({configured:!removed}),remove:()=>{removed=true;}}};
const url = p => new URL(p,cfg.origin);
const path = "/terminal-api/ws?server=server-1&target=container&id="+id+"&shell=sh";
const listen = async server => { server.listen(0, "127.0.0.1"); await once(server,"listening"); return server.address().port; };
const rejectWs = async (endpoint, h) => {
  const socket = new WebSocket(endpoint,{headers:h});
  return await new Promise((resolve,reject) => {
    socket.on("unexpected-response", (_req,res) => { res.resume(); resolve(res.statusCode); });
    socket.on("error", reject);
    socket.on("open", () => { socket.close(); reject(new Error("Unauthorized socket opened")); });
  });
};
test("strict target identity, full digest, shell enum and owner host opt-in", () => {
  assert.deepEqual(parseTarget(url(path),cfg),{type:"container",id,shell:"sh"});
  assert.deepEqual(parseTarget(url("/terminal-api/ws?server=server-1&target=host"),cfg),{type:"host"});
  for(const query of [path+"&target=host",path+"&shell=bash",path+"&command=ls",path.replace(id,"abc"),
    path.replace("shell=sh","shell=sh%3Brm"),path.replace("server-1","other"),path.replace(id,id+"%20a")]) {
    assert.equal(parseTarget(url(query),cfg),null,query);
  }
  assert.equal(parseTarget(url("/terminal-api/ws?server=server-1&target=host"),{...cfg,allowHost:false}),null);
});
test("Authelia revalidation uses the fixed endpoint, validates owner and denies redirects",async()=>{
  assert.equal(await verifyAuthelia(cfg,{cookie:"session=fixture",ip:"127.0.0.1"},async (target,opts)=>{
    assert.equal(target,cfg.authUrl);
    assert.equal(opts.redirect,"manual");
    assert.equal(opts.headers.cookie,"session=fixture");
    assert.equal(opts.headers["x-original-url"],cfg.origin+"/terminal-api/ws");
    return new Response(null,{status:200,headers:{"remote-user":"owner"}});
  }),true);
  for(const response of [new Response(null,{status:200}),new Response(null,{status:200,headers:{"remote-user":"guest"}}),
    new Response(null,{status:302,headers:{"remote-user":"owner",location:"https://login.example.test"}}),
    new Response(null,{status:403})]){
    assert.equal(await verifyAuthelia(cfg,{cookie:"session=fixture",ip:"127.0.0.1"},async()=>response),false);
  }
});
test("proxy bypass, guest, cross-origin, missing cookie, session rejection and wrong server fail closed",async(t)=>{
  let allowed=true,created=0;
  const server=createTerminalServer(cfg,{store:fixtureStore(cfg),authorize:async()=>allowed,newClient:()=>{created++;throw new Error("unexpected");}});
  const port=await listen(server);
  t.after(()=>server.close());
  const endpoint="ws://127.0.0.1:"+port+path;
  assert.equal(await rejectWs(endpoint,{}),403);
  assert.equal(await rejectWs(endpoint,{...headers,"x-terminal-proxy-key":"guessed"}),403);
  assert.equal(await rejectWs(endpoint,{...headers,"x-terminal-user":"guest"}),403);
  assert.equal(await rejectWs(endpoint,{...headers,origin:"https://attacker.example.test"}),403);
  assert.equal(await rejectWs(endpoint,{...headers,cookie:""}),403);
  assert.equal(await rejectWs(endpoint.replace("server-1","server-2"),headers),400);
  allowed=false;
  assert.equal(await rejectWs(endpoint,headers),403);
  assert.equal(created,0);
});
function fixtureSsh(t) {
  const privateKey=generateKeyPairSync("rsa",{modulusLength:2048,privateKeyEncoding:{type:"pkcs1",format:"pem"},publicKeyEncoding:{type:"pkcs1",format:"pem"}}).privateKey;
  const hostKey=utils.parseKey(privateKey).getPublicSSH();
  const log={commands:[],resize:[],inputs:[],closed:0,host:0};
  let running=true;
  const sessions=new Set();
  const ssh=new Server({hostKeys:[privateKey]},client=>{
    sessions.add(client);
    client.on("authentication",ctx=>ctx.method==="publickey"?ctx.accept():ctx.reject());
    client.on("ready",()=>client.on("session",accept=>{
      const session=accept();
      session.on("pty",accept=>accept?.());
      session.on("window-change",(accept,_reject,info)=>{log.resize.push([info.rows,info.cols]);accept?.();});
      const streamShell=stream=>{
        stream.write("fixture prompt> ");
        stream.on("data",data=>{log.inputs.push(data.toString());stream.write(data);});
        stream.on("close",()=>{log.closed++;});
      };
      session.on("exec",(accept,_reject,info)=>{
        log.commands.push(info.command);
        const stream=accept();
        if(info.command==="cat -- /boot/config/plugins/folder.view/docker.json"){
          stream.write(JSON.stringify({a:{name:"Fixture",icon:"https://example.test/icon.png",regex:"",containers:["alpha"],actions:{private:"never return"},settings:{private:"never return"}}}));stream.exit(0);stream.end();
        }else if(info.command.startsWith("docker -H unix:///var/run/docker.sock inspect ")){
          stream.write(id+" "+running+"\n");stream.exit(0);stream.end();
        }else streamShell(stream);
      });
      session.on("shell",accept=>{log.host++;streamShell(accept());});
    }));
    client.on("close",()=>sessions.delete(client));
  });
  t.after(()=>{for(const session of sessions) session.end();ssh.close();});
  return {ssh,log,setRunning:value=>running=value,sshConfig:port=>({
    host:"127.0.0.1",port,username:"fixture",privateKey,
    hostVerifier:key=>createHash("sha256").update(key).digest("hex")===createHash("sha256").update(hostKey).digest("hex"),
  })};
}
async function waitFor(fn) {
  for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}
  assert.fail("Expected terminal event did not occur");
}
test("real SSH PTY: fixed container command, input, resize, session revocation, no stale container",async(t)=>{
  const f=fixtureSsh(t);
  const sshPort=await listen(f.ssh);
  let authorized=true;
  const server=createTerminalServer(cfg,{store:fixtureStore({...cfg,ssh:f.sshConfig(sshPort)}),authorize:async()=>authorized,recheckMs:100});
  const port=await listen(server);
  t.after(()=>{server.stopSessions();server.close();});
  const connect=(p)=>new WebSocket("ws://127.0.0.1:"+port+p,{headers});
  const socket=connect(path);const output=[];
  socket.on("message",(data,binary)=>output.push([data.toString(),binary]));
  await once(socket,"open");
  await waitFor(()=>output.some(o=>o[0].includes('"ready"')));
  assert.deepEqual(f.log.commands,["docker -H unix:///var/run/docker.sock inspect --type container --format '{{.Id}} {{.State.Running}}' "+id,"docker -H unix:///var/run/docker.sock exec -it "+id+" sh"]);
  assert.ok(output.some(o=>o[1]&&o[0].includes("fixture prompt")));
  socket.send(Buffer.from("hello"));
  socket.send(JSON.stringify({type:"resize",cols:93,rows:37}));
  await waitFor(()=>f.log.inputs.includes("hello")&&f.log.resize.some(v=>v[0]===37&&v[1]===93));
  authorized=false;
  const [code, reason]=await once(socket,"close");
  assert.equal(code,1008);assert.match(reason.toString(),/expired/);
  await waitFor(()=>f.log.closed===1);
  authorized=true;f.setRunning(false);
  const stopped=connect(path);
  const [stoppedCode]=await once(stopped,"close");
  assert.equal(stoppedCode,1008);
  assert.equal(f.log.commands.filter(c=>c.startsWith("docker -H unix:///var/run/docker.sock exec")).length,1);
  const host=connect("/terminal-api/ws?server=server-1&target=host");
  await once(host,"open");await waitFor(()=>f.log.host===1);
  const closed=once(host,"close");
  const revoke=await fetch("http://127.0.0.1:"+port+"/terminal-api/settings?server=server-1",{
    method:"DELETE",headers:{...headers,"x-terminal-settings":"1"},
  });
  assert.equal(revoke.status,200);
  const [revokedCode,revokedReason]=await closed;
  assert.equal(revokedCode,1008);assert.match(revokedReason.toString(),/settings changed/);
  await waitFor(()=>f.log.closed===2);
});


test("real SSH FolderView read is fixed, owner authenticated, exact profile bound and sanitizes output",async t=>{
  const f=fixtureSsh(t),sshPort=await listen(f.ssh);
  let authorized=true,hostEnabled=true,revision="revision-1";
  const store={profile:id=>id==="server-1"?{...cfg,allowHost:hostEnabled,revision,ssh:f.sshConfig(sshPort)}:null,public:()=>({configured:true})};
  const server=createTerminalServer(cfg,{store,authorize:async()=>authorized});
  const port=await listen(server);t.after(()=>{server.stopSessions();server.close();});
  const route="http://127.0.0.1:"+port+"/terminal-api/folder-view?server=server-1";
  const get=(target=route,h=headers)=>fetch(target,{headers:h});
  for(const h of [{...headers,"x-terminal-user":"guest"},{...headers,"x-terminal-proxy-key":"guess"},{...headers,origin:"https://attacker.example.test"},{}])assert.equal((await get(route,h)).status,403);
  assert.equal((await get(route+"&path=/etc/passwd")).status,400);
  assert.equal((await get(route+"&command=ls")).status,400);
  assert.equal((await get(route.replace("server-1","server-2"))).status,403);
  hostEnabled=false;assert.equal((await get()).status,403);
  hostEnabled=true;authorized=false;assert.equal((await get()).status,403);
  assert.equal(f.log.commands.length,0);
  authorized=true;
  const replies=await Promise.all([get(),get()]);
  for(const r of replies){assert.equal(r.status,200);assert.deepEqual(await r.json(),{serverId:"server-1",folders:{a:{name:"Fixture",icon:"https://example.test/icon.png",regex:"",containers:["alpha"]}}});}
  assert.deepEqual(f.log.commands,["cat -- /boot/config/plugins/folder.view/docker.json"]);
  assert.equal(f.log.host,0);assert.equal(f.log.inputs.length,0);
  revision="revision-2";assert.equal((await get()).status,200);
  assert.deepEqual(f.log.commands,["cat -- /boot/config/plugins/folder.view/docker.json","cat -- /boot/config/plugins/folder.view/docker.json"]);
});
