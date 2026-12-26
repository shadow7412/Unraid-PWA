import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";
import ssh2 from "ssh2";
const { Client } = ssh2;
import { WebSocket, WebSocketServer } from "ws";
import { SshSettingsStore, validServerId } from "./ssh-settings.mjs";
import { handleTemplateEditor } from "./template-editor.mjs";

const PREFIX = "/terminal-api";
const AUTH_RECHECK_MS = 30_000; // Bound the lifetime of a revoked Authelia session.
const MAX_FRAME = 65_536; // Avoid unbounded WS allocation; the client chunks large pastes.
const MAX_PENDING = 1024 * 1024; // Disconnect a stalled consumer rather than accumulating terminal output.
const equals = (a, b) => typeof a === "string" && typeof b === "string" &&
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const dockerId = /^[a-f0-9]{64}$/;
function required(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Missing " + label);
  return value;
}

export function readConfig(env = process.env) {
  const origin = new URL(required(env.TERMINAL_ORIGIN, "TERMINAL_ORIGIN"));
  if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw new Error("Expected exact HTTPS origin");
  const auth = new URL(required(env.TERMINAL_AUTHELIA_AUTHZ_URL, "TERMINAL_AUTHELIA_AUTHZ_URL"));
  if (!["https:", "http:"].includes(auth.protocol) || auth.username || auth.password || auth.hash ||
      auth.search || auth.pathname !== "/api/authz/auth-request") throw new Error("Expected configured Authelia auth-request endpoint");
  const proxySecret = readFileSync(required(env.TERMINAL_PROXY_SECRET_FILE, "TERMINAL_PROXY_SECRET_FILE"), "utf8").trim();
  if (proxySecret.length < 32) throw new Error("Proxy assertion secret must have at least 32 characters");
  const storageKey = readFileSync(required(env.TERMINAL_STORAGE_KEY_FILE, "TERMINAL_STORAGE_KEY_FILE"), "utf8").trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(storageKey)) throw new Error("Storage encryption key must be 32 random bytes in base64");
  return {
    origin: origin.origin, authUrl: auth.href, proxySecret,
    owner: required(env.TERMINAL_OWNER, "TERMINAL_OWNER"),
    storageFile: required(env.TERMINAL_SETTINGS_FILE, "TERMINAL_SETTINGS_FILE"),
    storageKey: Buffer.from(storageKey, "base64"),
  };
}

function identity(req, cfg, websocket) {
  // These two headers MUST be overwritten by the authenticated reverse proxy.
  // Merely asserting a Remote-User on the wire never grants access.
  if (!equals(req.headers["x-terminal-proxy-key"], cfg.proxySecret) ||
      !equals(req.headers["x-terminal-user"], cfg.owner)) return null;
  const origin = req.headers.origin;
  if ((websocket || origin !== undefined) && origin !== cfg.origin) return null;
  const cookie = req.headers.cookie;
  const ip = req.headers["x-terminal-client-ip"];
  if (typeof cookie !== "string" || !cookie || typeof ip !== "string" || !isIP(ip)) return null;
  return { cookie, ip };
}

export async function verifyAuthelia(cfg, who, fetcher = fetch, resource = PREFIX + "/ws", method = "GET") {
  // Check the same private, configured endpoint used by nginx auth_request.
  // Never follow a redirect (and never forward cookies to caller-supplied URLs).
  try {
    const result = await fetcher(cfg.authUrl, {
      method: "GET", redirect: "manual", signal: AbortSignal.timeout(5000),
      headers: {
        cookie: who.cookie, "x-original-url": cfg.origin + resource,
        "x-original-method": method, "x-forwarded-method": method, "x-forwarded-for": who.ip,
        "x-forwarded-proto": "https", "x-forwarded-host": new URL(cfg.origin).host,
        "x-forwarded-uri": resource,
      },
    });
    const allowed = result.status === 200 && equals(result.headers.get("remote-user"), cfg.owner);
    await result.body?.cancel();
    return allowed;
  } catch { return false; }
}

export function parseTarget(url, cfg) {
  const params = url.searchParams;
  if (params.getAll("server").length !== 1 || params.get("server") !== cfg.serverId ||
      params.getAll("target").length !== 1) return null;
  const target = params.get("target");
  if (target === "host" && cfg.allowHost && [...params.keys()].length === 2) return { type: "host" };
  if (target !== "container" || [...params.keys()].length !== 4 ||
      params.getAll("id").length !== 1 || params.getAll("shell").length !== 1) return null;
  const id = params.get("id"), shell = params.get("shell");
  if (!dockerId.test(id) || !["sh", "bash"].includes(shell)) return null;
  return { type: "container", id, shell };
}

function inspectContainer(client, id) {
  return new Promise((resolve, reject) => {
    // id is strictly a full, lowercase Docker digest. Never execute a name or a client command.
    client.exec("docker -H unix:///var/run/docker.sock inspect --type container --format '{{.Id}} {{.State.Running}}' " + id, (error, channel) => {
      if (error) return reject(error);
      let output = "";
      channel.on("data", (chunk) => {
        output += chunk.toString();
        if (output.length > 1024) { channel.close(); reject(new Error("Invalid inspect result")); }
      });
      channel.on("error", reject);
      channel.on("close", (code) => resolve(code === 0 && output.trim() === id + " true"));
    });
  });
}

function openShell(client, target, callback) {
  const pty = { term: "xterm-256color", rows: 24, cols: 80 };
  if (target.type === "host") return client.shell(pty, callback);
  client.exec("docker -H unix:///var/run/docker.sock exec -it " + target.id + " " + target.shell, { pty }, callback);
}

// Reuse the already authorized, verified SSH profile. No path, command,
// arguments, key, or host can be supplied by the caller.
const FOLDER_VIEW_READ="cat -- /boot/config/plugins/folder.view/docker.json";
function readFolderView(profile,newClient){
  return new Promise((resolve,reject)=>{
    const client=newClient();let channel,done=false,size=0;const chunks=[];
    const finish=(value,error)=>{
      if(done)return;done=true;clearTimeout(timer);channel?.close();client.end();
      error?reject(error):resolve(value);
    };
    const timer=setTimeout(()=>finish(null,Error("Folder metadata unavailable")),profile.ssh.readyTimeout??15_000);
    client.on("error",()=>finish(null,Error("Folder metadata unavailable")));
    client.on("close",()=>finish(null,Error("Folder metadata unavailable")));
    client.on("ready",()=>client.exec(FOLDER_VIEW_READ,(error,stream)=>{
      if(done){stream?.close();return;}
      if(error){finish(null,error);return;}
      channel=stream;
      stream.on("data",chunk=>{
        size+=chunk.length;
        // Reuse the broker's existing bounded output safety threshold. A
        // configuration file must not accumulate unbounded SSH data.
        if(size>MAX_PENDING){finish(null,Error("Invalid folder metadata"));return;}
        chunks.push(chunk);
      });
      stream.on("error",()=>finish(null,Error("Folder metadata unavailable")));
      stream.on("close",code=>{
        if(code!==0){finish(null,null);return;}
        try{
          const raw=JSON.parse(Buffer.concat(chunks).toString());
          if(!raw||typeof raw!=="object"||Array.isArray(raw)){finish(null,null);return;}
          const groups=Object.fromEntries(Object.entries(raw).flatMap(([id,entry])=>{
            if(!entry||typeof entry!=="object"||typeof entry.name!=="string"||!Array.isArray(entry.containers))return [];
            // Only fields required to render and resolve groups, not plugin
            // settings, actions, unrelated host files, or credentials.
            return [[id,{name:entry.name,icon:typeof entry.icon==="string"?entry.icon:"",
              regex:typeof entry.regex==="string"?entry.regex:"",containers:entry.containers.filter(x=>typeof x==="string")}]];
          }));
          finish(groups,null);
        }catch{finish(null,null);}
      });
    }));
    try{client.connect(profile.ssh);}catch(error){finish(null,error);}
  });
}

export function createTerminalServer(cfg, deps = {}) {
  const auth = deps.authorize || ((who, resource, method) => verifyAuthelia(cfg, who, fetch, resource, method));
  const store = deps.store || new SshSettingsStore(cfg.storageFile, cfg.storageKey);
  const newClient = deps.newClient || (() => new Client());
  const inspect = deps.inspect || inspectContainer;
  const shell = deps.shell || openShell;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
  const sessions = new Map();
  const folderReads=new Map();
  const closeServerSessions = id => { for (const [finish, serverId] of sessions) if(serverId===id) finish(1008,"SSH settings changed"); };
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const json = (status,body) => res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(body));
    let url;
    try { url = new URL(req.url, cfg.origin); } catch { res.writeHead(400).end(); return; }
    const status = url.pathname === PREFIX + "/status";
    const settings = url.pathname === PREFIX + "/settings";
    const folders=url.pathname===PREFIX+"/folder-view";
    const template=url.pathname===PREFIX+"/docker-template";
    const write = settings && ["PUT","DELETE"].includes(req.method);
    if (!(status || settings || folders || template) || !(req.method==="GET"&&!template||write||template&&req.method==="POST")) {res.writeHead(404).end();return;}
    const who = identity(req,cfg,write||template);
    if (!who || !(await auth(who,url.pathname,req.method))) {res.writeHead(403).end();return;}
    const id=url.searchParams.get("server");
    if (!validServerId(id) || [...url.searchParams.keys()].length!==1) {json(400, {error:"Invalid server identity"});return;}
    if(template){
      // Same owner/proxy/auth boundary as the host terminal. Read and Save use
      // non-simple same-origin requests; no private raw XML route exists.
      const profile=store.profile(id);
      if(!profile?.allowHost||req.headers["x-terminal-template"]!=="1"||req.headers["content-type"]!=="application/json"){json(403,{error:"Editor unavailable"});return;}
      let size=0;const chunks=[];
      try{
        for await(const chunk of req){size+=chunk.length;if(size>MAX_PENDING){json(413,{error:"Editor request too large"});return;}chunks.push(chunk);}
        let input;try{input=JSON.parse(Buffer.concat(chunks).toString())}catch{json(400,{error:"Invalid editor request"});return;}
        const sameProfile=()=>{const current=store.profile(id);return current?.allowHost&&current.revision===profile.revision;};
        const stillAuthorized=async()=>sameProfile()&&await auth(who,url.pathname,req.method)&&sameProfile();
        if(!await stillAuthorized()){json(403,{error:"Editor authorization changed"});return;}
        const handler=deps.templateEditor||handleTemplateEditor;
        const value=await handler(input,profile,newClient,deps.invokeTemplateHost,stillAuthorized);
        if(!sameProfile()){json(403,{error:"Editor profile changed; reload"});return;}
        json(value?.ok?200:409,value?.ok?value:{ok:false,error:value?.error??"Editor unavailable",...(value?.conflicts?{conflicts:value.conflicts}:{})});
      }catch{json(409,{ok:false,error:"Editor request rejected; check configuration or reopen editor"});}
      return;
    }
    if(folders){
      const profile=store.profile(id);
      // Host access must already be explicitly enabled for this exact profile.
      if(!profile?.allowHost){json(403,{error:"Folder metadata unavailable"});return;}
      try{
        const key=id+":"+profile.revision;
        let pending=folderReads.get(key);
        if(!pending){
          pending=readFolderView(profile,newClient);
          folderReads.set(key,pending);
          void pending.finally(()=>{if(folderReads.get(key)===pending)folderReads.delete(key);}).catch(()=>undefined);
        }
        const metadata=await pending;
        // SSH settings could have been revoked/replaced in flight.
        const current=store.profile(id);
        if(!current?.allowHost||current.revision!==profile.revision){json(403,{error:"Folder metadata unavailable"});return;}
        if(metadata===null){json(404,{error:"Folder metadata unavailable"});return;}
        json(200,{serverId:id,folders:metadata});
      }catch{json(502,{error:"Folder metadata unavailable"});}
      return;
    }
    if (status) {
      const profile=store.profile(id);
      json(200,{container:!!profile,host:profile?.allowHost===true});return;
    }
    if (req.method==="GET") {json(200,store.public(id));return;}
    // Owner-authenticated, same-origin non-simple writes only. Never accept cross-site form posts.
    if (req.headers["x-terminal-settings"]!=="1" || (req.method==="PUT" && req.headers["content-type"]!=="application/json")) {
      res.writeHead(403).end();return;
    }
    try {
      if (req.method==="DELETE") {
        store.remove(id);
        closeServerSessions(id);
        json(200,{configured:false});return;
      }
      let size=0;const chunks=[];
      for await (const chunk of req) {
        size+=chunk.length;
        if(size>128*1024) {json(413,{error:"SSH settings payload too large"});return;}
        chunks.push(chunk);
      }
      let input;
      try {input=JSON.parse(Buffer.concat(chunks).toString());} catch {json(400,{error:"Invalid JSON"});return;}
      let saved;
      try {saved=store.save(id,input);} catch(error) {
        // Validation errors are fixed messages; filesystem exceptions must not disclose paths or keys.
        json(400,{error:error.code?"Unable to save SSH settings":error.message});return;
      }
      closeServerSessions(id);
      json(200,saved);
    } catch {json(500,{error:"Unable to update SSH settings"});}
  });
  const reject = (socket, status) => { socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); };
  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    let url;
    try { url = new URL(req.url, cfg.origin); } catch { reject(socket, "400 Bad Request"); return; }
    const who = identity(req, cfg, true);
    if (url.pathname !== PREFIX + "/ws" || !who || !(await auth(who,url.pathname,"GET"))) { reject(socket, "403 Forbidden"); return; }
    const id=url.searchParams.get("server");
    const profile=validServerId(id)?store.profile(id):null;
    const target=profile?parseTarget(url,profile):null;
    if (!target || socket.destroyed) { reject(socket, "400 Bad Request"); return; }
    wss.handleUpgrade(req, socket, head, ws => startSession(ws, target, who, profile));
  });

  function startSession(ws, target, who, profile) {
    let client, channel, closed = false, recheck, alive = true, checking = false;
    const finish = (code, reason) => {
      if (closed) return;
      closed = true;
      sessions.delete(finish);
      clearInterval(recheck);
      channel?.close();
      client?.end();
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
    };
    sessions.set(finish,profile.serverId);
    const send = (data, binary = true) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > MAX_PENDING) { finish(1011, "Terminal output stalled"); return; }
      ws.send(data, {binary}, err => { if (err) finish(1011, "Terminal transport failed"); });
    };
    const status = (value) => send(JSON.stringify({type: value}), false);
    ws.on("close", () => finish(1000, "Closed"));
    ws.on("error", () => finish(1011, "Transport failed"));
    ws.on("pong", () => { alive = true; });
    ws.on("message", (data, binary) => {
      if (closed || !channel) return;
      if (binary) {
        if (channel.writableLength > MAX_PENDING) { finish(1011, "Terminal input stalled"); return; }
        channel.write(data);
      } else {
        try {
          const value = JSON.parse(data.toString());
          if (value.type !== "resize" || !Number.isInteger(value.cols) || !Number.isInteger(value.rows) ||
              value.cols < 1 || value.rows < 1 || value.rows > 65535 || value.cols > 65535) throw new Error("Invalid resize");
          channel.setWindow(value.rows, value.cols, 0, 0);
        } catch { finish(1008, "Invalid terminal control"); }
      }
    });
    // Recheck the original cookie and owner, without storing session data on disk.
    recheck = setInterval(async () => {
      if (closed) return;
      if (!alive) { finish(1001, "Connection lost"); ws.terminate(); return; }
      alive = false;
      ws.ping();
      if (checking) return;
      checking = true;
      if (!(await auth(who,PREFIX+"/ws","GET"))) finish(1008, "Authelia session expired");
      checking = false;
    }, deps.recheckMs ?? AUTH_RECHECK_MS);
    client = newClient();
    client.on("error", () => finish(1011, "SSH connection failed"));
    client.on("close", () => finish(1000, "SSH disconnected"));
    client.on("ready", async () => {
      try {
        if (closed) return;
        if (target.type === "container" && !(await inspect(client, target.id))) {
          finish(1008, "Container is no longer running"); return;
        }
        if (closed) return;
        shell(client, target, (err, stream) => {
          if (closed) { stream?.close(); return; }
          if (err) { finish(1011, "Shell unavailable"); return; }
          channel = stream;
          stream.on("data", data => send(data));
          stream.stderr?.on("data", data => send(data));
          stream.on("close", () => finish(1000, "Shell exited"));
          stream.on("error", () => finish(1011, "Shell failed"));
          status("ready");
        });
      } catch { finish(1011, "Shell unavailable"); }
    });
    try { client.connect(profile.ssh); } catch { finish(1011, "SSH connection failed"); }
  }
  server.stopSessions = () => { for (const ws of wss.clients) ws.terminate(); wss.close(); };
  server.on("close", server.stopSessions);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = readConfig();
  const server = createTerminalServer(cfg);
  server.listen(Number(process.env.TERMINAL_PORT || 3002), "0.0.0.0");
  process.on("SIGTERM", () => { server.stopSessions(); server.close(); });
}
