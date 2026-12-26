"""Fixed host-side Docker template transaction. Executed over authenticated SSH
by the broker with JSON stdin, not installed as an arbitrary shell/file API.
No Docker or template secrets are printed to logs. Only the trusted broker
receives the private load result; its public response is a redacted projection.
"""
import copy, errno, fcntl, hashlib, http.client, ipaddress, json, os, pathlib, re, signal, socket, subprocess, sys, tempfile, time, uuid
from urllib.parse import quote

ROOT=pathlib.Path("/boot/config/plugins/dockerMan/templates-user")
FOLDER_FILE=pathlib.Path("/boot/config/plugins/folder.view/docker.json")
UPDATE_STATUS_FILE=pathlib.Path("/var/lib/docker/unraid-update-status.json")
ID=re.compile(r"^[a-f0-9]{64}$")
NAME=re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
MANAGER="net.unraid.docker.managed"
MAX_BYTES=1024*1024  # same bound as broker SSH response; reject oversized private JSON before returning
class Reject(Exception): pass
class Collision(Reject):
    def __init__(self, conflicts): self.conflicts=conflicts; super().__init__("Port conflict")

def check(condition,message):
    if not condition: raise Reject(message)

def digest(value): return hashlib.sha256(value).hexdigest()
def canonical(value): return json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()
def revision(old):
    return digest(canonical({k:old.get(k) for k in ("Id","Name","Image","Config","HostConfig","Mounts","NetworkSettings")} | {"running":old["State"]["Running"]}))

def cli(*args): return subprocess.check_output(["docker",*args],stderr=subprocess.DEVNULL)
class Engine:
    def inspect(self,id): return json.loads(cli("inspect","--type","container",id))[0]
    def image(self,ref):
        try:return json.loads(cli("image","inspect",ref))[0]
        except subprocess.CalledProcessError:return None
    def pull(self,ref):cli("pull",ref)
    def running(self):
        ids=cli("ps","--no-trunc","--quiet").decode().split()
        # Only immutable running IDs; if a container disappears during inspect,
        # the transaction must retry safely instead of inventing an empty inventory.
        return [self.inspect(i) for i in ids]
    def folder_labels(self):
        # One read-only Engine list, only these two known labels and immutable IDs.
        # JSON encoding avoids parsing comma-separated arbitrary label values.
        output=cli("ps","-a","--no-trunc","--format",'[{{json .ID}},{{json (.Label "folder.view")}},{{json (.Label "com.docker.compose.project")}}]')
        return [json.loads(line) for line in output.splitlines()]
    def stop(self,id):cli("stop",id)
    def rename(self,id,name):cli("rename",id,name)
    def start(self,id):cli("start",id)
    def remove(self,id):cli("rm",id) # no force, no volumes/images
    def exists(self,name):
        try:return self.inspect(name)
        except subprocess.CalledProcessError:return None
    def create(self,name,config):
        class UnixHTTP(http.client.HTTPConnection):
            def connect(self):
                self.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);self.sock.connect("/var/run/docker.sock")
        conn=UnixHTTP("localhost",timeout=60)
        try:
            conn.request("POST","/containers/create?name="+quote(name,safe=""),json.dumps(config),{"Content-Type":"application/json"})
            response=conn.getresponse();raw=response.read()
            check(response.status==201,"Docker create failed")
            return json.loads(raw)["Id"]
        finally:conn.close()

def template_file(root,name):
    check(NAME.fullmatch(name),"Unsupported container name")
    base=root.resolve(strict=True)
    exact="my-"+name+".xml"
    matches=[p for p in base.iterdir() if p.name.casefold()==exact.casefold()]
    check(len(matches)<=1,"Ambiguous saved template filename")
    p=matches[0] if matches else base/exact
    if p.exists() or p.is_symlink():
        check(p.is_file() and not p.is_symlink() and p.resolve()==p,"Saved template is not a regular file")
    return p

def template_bytes(p):
    if not p.exists() and not p.is_symlink():return None
    check(p.is_file() and not p.is_symlink() and p.resolve()==p,"Saved template is not a regular file")
    data=p.read_bytes()
    check(len(data)<=MAX_BYTES,"Saved template exceeds editor response capacity")
    check(data.decode("utf-8").encode("utf-8")==data,"Template is not lossless UTF-8")
    return data

def old_data(engine,id,root):
    check(isinstance(id,str) and ID.fullmatch(id),"Invalid immutable container ID")
    old=engine.inspect(id)
    check(old["Id"]==id,"Container changed")
    name=old["Name"].lstrip("/")
    labels=old["Config"].get("Labels") or {}
    check(not any(k.startswith("com.docker.compose.") for k in labels),"Managed by Docker Compose")
    check(labels.get(MANAGER) in (None,"dockerman"),"Managed by another container tool")
    env_names={e.split("=",1)[0] for e in old["Config"].get("Env") or []}
    check(not {"TERMINAL_ORIGIN","TERMINAL_PROXY_SECRET_FILE"}.issubset(env_names),"Use native Unraid to edit the active terminal broker")
    check("UNRAID_BFF_TERMINAL_ORIGIN" not in env_names,"Use native Unraid to edit the editor application itself")
    check(old["State"]["Status"] in ("running","exited","created"),"Container transition is not editable")
    check(not old["HostConfig"].get("AutoRemove"),"Auto-remove container cannot be safely rolled back")
    check(not old["HostConfig"].get("VolumesFrom"),"Inherited volumes require native tools")
    path=template_file(root,name);data=template_bytes(path)
    check(data is not None or labels.get(MANAGER)!="dockerman","DockerMan container has no saved template")
    check(data is None or labels.get(MANAGER)=="dockerman","Existing template must be resolved in native Unraid before adopting")
    return old,path,data

def image_digests(image):
    return {d.rsplit("@",1)[-1] for d in (image or {}).get("RepoDigests") or [] if isinstance(d,str) and "@sha256:" in d}

def available_update(engine,old,image=None):
    # Same cached, repository-keyed registry comparison read by DockerMan.
    # Require both digests, actual old immutable image identity and a tagged
    # reference. Never infer an update from UNKNOWN or a digest-pinned image.
    ref=old["Config"].get("Image")
    labels=old["Config"].get("Labels") or {}
    if labels.get(MANAGER)!="dockerman" or any(k.startswith("com.docker.compose.") for k in labels):return None
    if not isinstance(ref,str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]*",ref) or ref.startswith("sha256:"):return None
    key=ref if "/" in ref else "library/"+ref
    if ":" not in key.rsplit("/",1)[-1]:key+=":latest"
    try:
        statuses=json.loads(UPDATE_STATUS_FILE.read_text())
        entry=statuses.get(key) if isinstance(statuses,dict) else None
        if not isinstance(entry,dict) or entry.get("status")!="false":return None
        local,remote=entry.get("local"),entry.get("remote")
        if not all(isinstance(v,str) and re.fullmatch(r"sha256:[0-9a-f]{64}",v) for v in (local,remote)) or local==remote:return None
        image=image if image is not None else engine.image(old["Image"])
        digests=image_digests(image)
        return remote if image and image.get("Id")==old["Image"] and local in digests and remote not in digests else None
    except (OSError,ValueError,TypeError):return None

def load(engine,id,root):
    old,p,data=old_data(engine,id,root)
    image=engine.image(old["Image"])
    check(image is not None,"Current image is not available locally")
    return {"old":old,"image":image.get("Config") or {},"template":data.decode() if data is not None else None,
            "templateRevision":digest(data) if data is not None else None,"revision":revision(old),
            "updateAvailable":data is not None and bool(available_update(engine,old,image))}

def directory_suggestions(engine,id,value,root):
    old,_,_=old_data(engine,id,root)
    check(isinstance(value,str) and value.startswith("/") and "\x00" not in value and ".." not in pathlib.PurePosixPath(value).parts,"Invalid host path")
    parent,prefix=value.rsplit("/",1); parent=pathlib.Path(parent or "/")
    check(parent.exists() and parent.is_dir(),"Parent directory is unavailable")
    canonical_parent=parent.resolve()
    # Browsing only actual Unraid data/mount directories and parents of this
    # container's existing bind mounts. Never enumerate files or traverse symlinks.
    roots=[pathlib.Path("/mnt").resolve()]
    roots.extend(pathlib.Path(m["Source"]).resolve() for m in old.get("Mounts",[]) if m.get("Type")=="bind" and m.get("Source","").startswith("/"))
    # A bind directly beneath / must not implicitly grant all root filesystem.
    roots=[r for r in roots if r!=pathlib.Path("/")]
    if not any(canonical_parent==r or r in canonical_parent.parents for r in roots):
        # Before the user reaches an allowed root, suggest only the next
        # verified ancestor component. Do not enumerate unrelated siblings.
        next_names={r.relative_to(canonical_parent).parts[0] for r in roots if canonical_parent in r.parents}
        check(bool(next_names),"Directory is outside configured storage locations")
        return [str(parent/name) for name in sorted(next_names) if name.casefold().startswith(prefix.casefold())]
    result=[]
    for entry in sorted(canonical_parent.iterdir(),key=lambda p:p.name.casefold()):
        if entry.name.casefold().startswith(prefix.casefold()) and entry.is_dir() and not entry.is_symlink():
            result.append(str(parent/entry.name))
    return result

def network_payload(old):
    modes=old["HostConfig"]["NetworkMode"]
    check(not modes.startswith("container:"),"Shared network namespace requires native tools")
    nets=old["NetworkSettings"]["Networks"]
    out={}
    for k,v in nets.items():
        # A second container cannot claim these explicitly reserved addresses or
        # links while the rollback original exists. Do not silently drop them.
        check(not v.get("Links") and not (v.get("IPAMConfig") or {}).get("IPv4Address") and not (v.get("IPAMConfig") or {}).get("IPv6Address"),
              "Static network address or links require native tools")
        out[k]={f:v.get(f) for f in ("IPAMConfig","Aliases","Links","DriverOpts","GwPriority") if v.get(f) is not None}
    return out

def port(value):
    check(isinstance(value,str) and value.isdigit() and 1<=int(value)<=65535,"Invalid port")
    return str(int(value))
def absolute(value):
    check(isinstance(value,str) and value.startswith("/") and not re.search(r"[\x00-\x1f:]",value),"Invalid path")
    return value
def binding_overlap(a,b):
    if not a or not b:return True
    try:
        aa,bb=ipaddress.ip_address(a),ipaddress.ip_address(b)
    except ValueError:return True
    if aa==bb:return True
    if aa.version==6 and aa.is_unspecified or bb.version==6 and bb.is_unspecified:return True
    return aa.version==bb.version and (aa.is_unspecified or bb.is_unspecified)
def ports_by_row(bindings):
    for key, values in (bindings or {}).items():
        target,protocol=key.rsplit("/",1)
        for v in values or []:
            host=v.get("HostPort","")
            if host and host!="0":yield target,protocol,int(host),v.get("HostIp","")
def conflicts(engine,old,host):
    proposed=list(ports_by_row(host.get("PortBindings")))
    out={}
    for i,a in enumerate(proposed):
        for b in proposed[i+1:]:
            if a[1:3]==b[1:3] and binding_overlap(a[3],b[3]):raise Reject("Duplicate published host port")
    if not proposed:return out
    for current in engine.running():
        if current["Id"]==old["Id"] or not current["State"]["Running"]:continue
        for a in proposed:
            for b in ports_by_row(current["NetworkSettings"].get("Ports")):
                if a[1:3]==b[1:3] and binding_overlap(a[3],b[3]):
                    out.setdefault("Port:"+a[0]+"/"+a[1],set()).add(current["Name"].lstrip("/"))
    return {k:sorted(v) for k,v in out.items()}

def patch_runtime(old,changes,adopt):
    cfg=copy.deepcopy(old["Config"]);host=copy.deepcopy(old["HostConfig"])
    labels=cfg.get("Labels") or {};env=cfg.get("Env") or [];binds=host.get("Binds") or []
    port_bindings=host.get("PortBindings") or {};exposed=cfg.get("ExposedPorts") or {}
    for c in changes:
        kind=c["kind"]
        if kind=="repository":
            check(isinstance(c["value"],str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/@-]*",c["value"]),"Invalid image reference")
            cfg["Image"]=c["value"];continue
        t,target=c["type"],c["target"];value=c.get("value")
        mode=c.get("mode")
        if t=="Port":
            # Template projection keys ports by target. A multi-protocol or
            # multi-host mapping is ambiguous unless explicitly modeled.
            matches=[k for k in port_bindings if k.split("/",1)[0]==target and (mode is None or k.endswith("/"+mode))]
            if kind=="add":
                check(not matches,"Duplicate runtime port target")
                check(mode in ("tcp","udp"),"Invalid port protocol")
                key=port(target)+"/"+mode
                check(key not in port_bindings,"Duplicate runtime port target")
                port_bindings[key]=[{"HostIp":"","HostPort":port(value)}];exposed[key]={}
            else:
                check(len(matches)==1 and len(port_bindings[matches[0]])==1,"Ambiguous runtime port mapping")
                key=matches[0]
                if kind=="remove":del port_bindings[key];exposed.pop(key,None)
                else:port_bindings[key][0]["HostPort"]=port(value)
        elif t=="Path":
            absolute(target)
            matches=[i for i,b in enumerate(binds) if len(b.split(":"))>=2 and b.split(":")[1]==target]
            check(not any(m.get("Target")==target for m in host.get("Mounts") or []),"Advanced mount requires native tools")
            if kind=="add":
                check(not matches and mode in ("ro","rw"),"Duplicate path or invalid access mode")
                binds.append(absolute(value)+":"+target+":"+mode)
            else:
                check(len(matches)==1,"Ambiguous runtime path mapping")
                i=matches[0]
                if kind=="remove":del binds[i]
                else:
                    tail=binds[i].split(":")[2:]
                    binds[i]=absolute(value)+":"+target+(":"+":".join(tail) if tail else "")
        elif t=="Variable":
            check(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*",target),"Invalid environment target")
            matches=[i for i,x in enumerate(env) if x.split("=",1)[0]==target]
            check(kind=="set" and len(matches)==1,"Only an existing unambiguous variable can be changed")
            env[matches[0]]=target+"="+value
        elif t=="Label":
            check(not target.startswith(("net.unraid.docker.","com.docker.compose.")),"Management labels are preserved")
            check(kind=="set" and target in labels,"Only an existing label can be changed")
            labels[target]=value
        else:raise Reject("Field requires native tools")
    if adopt:labels[MANAGER]="dockerman"
    cfg["Labels"]=labels;cfg["Env"]=env
    if "Binds" in host and (host["Binds"] is not None or binds):host["Binds"]=binds
    if "PortBindings" in host and (host["PortBindings"] is not None or port_bindings):host["PortBindings"]=port_bindings
    if "ExposedPorts" in cfg and (cfg["ExposedPorts"] is not None or exposed):cfg["ExposedPorts"]=exposed
    # Bind existing anonymous volumes explicitly so Docker cannot silently
    # generate fresh volumes on the replacement.
    destinations={b.split(":")[1] for b in binds if ":" in b}
    destinations.update(m.get("Target") for m in host.get("Mounts") or [])
    for m in old.get("Mounts",[]):
        if m.get("Type")=="volume" and m["Destination"] not in destinations:
            check(m.get("Name"),"Unidentified volume cannot be preserved")
            binds.append(m["Name"]+":"+m["Destination"]+(":rw" if m["RW"] else ":ro"))
            host["Binds"]=binds
    check(all(v.get("HostPort") not in (None,"","0") for values in (host.get("PortBindings") or {}).values() for v in values or []),"Choose fixed host ports before recreating dynamic bindings")
    return cfg,host

def atomic_write(p,data,expected):
    check(template_bytes(p)==expected,"Saved template changed during operation")
    fd,temp=tempfile.mkstemp(prefix=".pwa-template-",dir=p.parent)
    try:
        with os.fdopen(fd,"wb") as stream:
            stream.write(data);stream.flush();os.fsync(stream.fileno())
        if p.exists():
            info=p.stat();os.chmod(temp,info.st_mode&0o777)
            tmpinfo=os.stat(temp)
            if (tmpinfo.st_uid,tmpinfo.st_gid)!=(info.st_uid,info.st_gid):os.chown(temp,info.st_uid,info.st_gid)
        check(template_bytes(p)==expected,"Saved template changed during operation")
        os.replace(temp,p)
        try:
            dirfd=os.open(p.parent,os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(dirfd)
            finally:os.close(dirfd)
        except OSError as e:
            if e.errno not in (errno.EINVAL,errno.EOPNOTSUPP):raise
    finally:
        if os.path.exists(temp):os.unlink(temp)

def normalized_mounts(mounts):
    return {(m["Type"],m.get("Name") or m["Source"],m["Destination"],m["RW"]) for m in mounts}

def wait_running_health(engine,id,config):
    health=config.get("Healthcheck") or {}
    if not health.get("Test") or health["Test"][0]=="NONE":return
    # Docker health timing, not an arbitrary application timeout.
    interval=(health.get("Interval") or 30_000_000_000)/1e9
    timeout=(health.get("Timeout") or 30_000_000_000)/1e9
    start=(health.get("StartPeriod") or 0)/1e9
    retries=health.get("Retries") or 3
    deadline=time.monotonic()+start+retries*(interval+timeout)+interval
    while True:
        current=engine.inspect(id)["State"]
        check(current["Running"],"Replacement stopped during health check")
        state=(current.get("Health") or {}).get("Status")
        if state=="healthy":return
        check(state!="unhealthy","Replacement health check failed")
        check(time.monotonic()<deadline,"Replacement health check did not become healthy")
        time.sleep(min(1,max(.1,interval)))

def save(engine,request,root,lock_root=pathlib.Path("/tmp"),*,pinned_image=None,after_health=None):
    id=request["id"]
    old,p,data=old_data(engine,id,root)
    name=old["Name"].lstrip("/")
    check(request["revision"]==revision(old) and request["templateRevision"]==(digest(data) if data is not None else None),"Container or template changed; reopen editor")
    updating=request.get("action")=="update"
    adopt=data is None
    if updating:
        check(not adopt and (old["Config"].get("Labels") or {}).get(MANAGER)=="dockerman","Matching DockerMan template required")
        # Image-only operation: no client-supplied reference, XML, changes or
        # alternate recreate implementation. Template is not written at all.
        staged=data;changes=[]
    else:
        staged=request["xml"].encode()
        check(0<len(staged)<=MAX_BYTES,"Staged template exceeds editor response capacity")
        check(bool(request["adopt"])==adopt,"Template state changed")
        changes=request["changes"]
    if pinned_image is not None:
        # Internal host-adapter entry point only; handle() never accepts it
        # from the web editor request body. The caller already verifies the
        # exact approved immutable image and staged Repository-only patch.
        check(not updating and not adopt and changes==[{"kind":"repository","value":pinned_image}],"Invalid pinned-image transaction")
    cfg,host=patch_runtime(old,changes,adopt);networks=network_payload(old)
    first_conflicts=conflicts(engine,old,host)
    if first_conflicts:raise Collision(first_conflicts)
    # Serialize all editor writes on this host because two containers could
    # otherwise claim the same port or template path concurrently.
    with open(lock_root/"unraid-pwa-docker-editor.lock","a+") as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise Reject("Another container edit is in progress")
        check(revision(engine.inspect(id))==request["revision"] and template_bytes(p)==data,"Container or template changed; reopen editor")
        prior_image=engine.image(old["Config"]["Image"])
        if pinned_image is not None:
            engine.pull(pinned_image)
            image=engine.image(pinned_image)
            check(image is not None and pinned_image.rsplit("@",1)[-1] in image_digests(image),"Approved immutable image did not resolve after pull")
            check(engine.image(old["Image"]) is not None,"Previous image no longer available for rollback")
            expected_image=image["Id"]
        elif updating:
            remote=available_update(engine,old)
            check(remote is not None,"Update availability changed; refresh Docker")
            engine.pull(cfg["Image"])
            image=engine.image(cfg["Image"])
            check(image is not None and image["Id"]!=old["Image"],"Pull did not provide a different image; refresh Docker")
            check(remote in image_digests(image),"Remote image changed since the update check; refresh Docker")
            check(engine.image(old["Image"]) is not None,"Previous image no longer available for rollback")
            expected_image=image["Id"]
        elif cfg["Image"]!=old["Config"]["Image"]:
            image=engine.image(cfg["Image"])
            if image is None:engine.pull(cfg["Image"]);image=engine.image(cfg["Image"])
            check(image is not None,"Requested image unavailable")
            expected_image=image["Id"]
        else:
            check(prior_image and prior_image["Id"]==old["Image"],"Current image tag has changed; explicitly choose an image")
            expected_image=old["Image"]
        after_pull=conflicts(engine,old,host)
        if after_pull:raise Collision(after_pull)
        check(revision(engine.inspect(id))==request["revision"] and template_bytes(p)==data,"Container or template changed; reopen editor")
        backup=name+"-pwa-before-"+uuid.uuid4().hex[:12]
        check(engine.exists(backup) is None,"Rollback name unavailable")
        was_running=old["State"]["Running"];new_id=None;renamed=False;stopped=False;committed=False
        try:
            if was_running:engine.stop(id);stopped=True
            check(not engine.inspect(id)["State"]["Running"],"Container did not stop")
            engine.rename(id,backup);renamed=True
            new_id=engine.create(name,{**cfg,"HostConfig":host,"NetworkingConfig":{"EndpointsConfig":networks}})
            if was_running:
                engine.start(new_id);wait_running_health(engine,new_id,cfg)
            new=engine.inspect(new_id)
            check(new["Image"]==expected_image and new["State"]["Running"]==was_running,"Replacement image or state failed verification")
            check(new["Config"]==cfg and new["HostConfig"]==host,"Replacement changed untouched runtime configuration")
            check(network_payload(new)==networks,"Replacement network configuration changed")
            # Unedited existing mounts must keep the original source and mode.
            changed_targets={c["target"] for c in changes if c.get("type")=="Path"}
            before={m for m in normalized_mounts(old["Mounts"]) if m[2] not in changed_targets}
            after={m for m in normalized_mounts(new["Mounts"]) if m[2] not in changed_targets}
            check(before==after,"Replacement changed untouched mounts")
            for c in changes:
                if c.get("type")!="Path":continue
                actual=[m for m in new["Mounts"] if m["Destination"]==c["target"]]
                if c["kind"]=="remove":check(not actual,"Removed path still exists in replacement")
                elif c["kind"] in ("set","add"):
                    check(len(actual)==1 and actual[0]["Type"]=="bind" and actual[0]["Source"]==c["value"],"Replacement path differs from request")
                    original=next((m for m in old["Mounts"] if m["Destination"]==c["target"]),None)
                    rw=c["mode"]=="rw" if c["kind"]=="add" else bool(original and original["RW"])
                    check(actual[0]["RW"]==rw,"Replacement path access differs from request")
            if after_health is not None:after_health()
            if not updating:
                atomic_write(p,staged,data);committed=True
            check(template_bytes(p)==staged,"Saved template failed verification")
            engine.remove(id)
            return {"containerId":new_id,"status":"updated" if updating else "saved"}
        except BaseException:
            # Restore existing template only if it is still exactly our write.
            if (committed or data!=staged) and template_bytes(p)==staged:
                if data is None:p.unlink()
                else:atomic_write(p,data,staged)
            if new_id:
                if engine.inspect(new_id)["State"]["Running"]:engine.stop(new_id)
                engine.remove(new_id)
            if renamed:engine.rename(id,name)
            if stopped:engine.start(id)
            raise

def folder_data(engine,id,path):
    check(isinstance(id,str) and ID.fullmatch(id),"Invalid immutable container ID")
    old=engine.inspect(id)
    check(old["Id"]==id,"Container changed")
    name=old["Name"].lstrip("/")
    labels=old["Config"].get("Labels") or {}
    check(not any(k.startswith("com.docker.compose.") for k in labels),"Managed by Docker Compose")
    check(NAME.fullmatch(name),"Unsupported container name")
    # The fixed plugin file must be a real, existing file, not a symlink.
    data=template_bytes(path)
    check(data is not None,"FolderView unavailable")
    try: raw=json.loads(data)
    except (ValueError,UnicodeError):raise Reject("FolderView metadata is invalid")
    check(isinstance(raw,dict),"FolderView metadata is invalid")
    # Reject malformed group members instead of partially rewriting a plugin
    # configuration whose structure we cannot safely interpret.
    groups={}
    for key,entry in raw.items():
        if not isinstance(entry,dict) or not isinstance(entry.get("name"),str) or not entry["name"].strip() or not isinstance(entry.get("containers"),list):
            continue
        check(all(isinstance(x,str) for x in entry["containers"]),"FolderView membership is invalid")
        groups[key]={"name":entry["name"],"containers":entry["containers"],
                     "regex":entry.get("regex") if isinstance(entry.get("regex"),str) else "",
                     "icon":entry.get("icon") if isinstance(entry.get("icon"),str) else ""}
    # Bind revision to immutable identity and name/automatic label, as well as
    # the exact complete existing file (including unknown plugin settings).
    token=digest(canonical([id,name,labels.get("folder.view"),digest(data)]))
    return data,raw,{"revision":token,"name":name,"label":labels.get("folder.view"),"folders":groups}

def new_folder(name,container):
    # Native FolderView Folder.page + scripts/folder.js form defaults; a
    # neutral border color stands in for the native page's current theme color.
    # No inherited regex, actions, icons or membership from existing folders.
    return {"name":name,"icon":"","settings":{
        "preview":1,"preview_hover":False,"preview_update":True,"preview_text_width":"",
        "preview_grayscale":False,"preview_webui":True,"preview_logs":True,"preview_console":True,
        "preview_vertical_bars":False,"context":1,"context_trigger":0,"context_graph":1,
        "context_graph_time":60,"preview_border":True,"preview_border_color":"#808080",
        "update_column":False,"default_action":False,"expand_tab":False,
        "override_default_actions":False,"expand_dashboard":False},
        "regex":"","containers":[container],"actions":[]}

def folder_name(value):
    check(isinstance(value,str),"Invalid folder name")
    name=value.strip()
    # Native plugin interpolates names into HTML text. Refuse markup and
    # control characters rather than introduce stored HTML through this API.
    check(bool(name) and not re.search(r"[<>\x00-\x1f\x7f-\x9f]",name),"Enter a folder name without HTML or control characters")
    return name

def ensure_new_folder_name(engine,id,raw,name):
    key=name.casefold()
    check(not any(isinstance(v,dict) and isinstance(v.get("name"),str) and v["name"].strip().casefold()==key
                  for v in raw.values()),"A folder with this name already exists")
    for other_id,automatic,compose in engine.folder_labels():
        check(not compose or compose.strip().casefold()!=key,"A Compose project uses this name")
        check(other_id==id or not automatic or automatic.strip().casefold()!=key,"Another container has an automatic FolderView label with this name")

def folder_save(engine,request,path,lock_root=pathlib.Path("/tmp")):
    with (lock_root/"unraid-pwa-folder-view.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        data,raw,current=folder_data(engine,request["id"],path)
        check(current["revision"]==request.get("revision"),"Folder membership changed; reopen or reload")
        creating=request.get("action")=="folder-create"
        name=current["name"]
        if creating:
            new_name=folder_name(request.get("name"))
            ensure_new_folder_name(engine,request["id"],raw,new_name)
            target=uuid.uuid4().hex
            while target in raw:target=uuid.uuid4().hex
        else:
            target=request.get("folderId")
            check(target is None or target in current["folders"],"Folder no longer exists")
        for key in current["folders"]:
            members=raw[key]["containers"]
            if key==target:
                # Keep the existing position if already explicitly assigned;
                # otherwise append. Remove duplicate instances of this name only.
                found=False;updated=[]
                for member in members:
                    if member not in (name,"/"+name):updated.append(member)
                    elif not found:updated.append(member);found=True
                if not found:updated.append(name)
            else:updated=[member for member in members if member not in (name,"/"+name)]
            raw[key]["containers"]=updated
        if creating:raw[target]=new_folder(new_name,name)
        updated=json.dumps(raw,ensure_ascii=False,separators=(",",":")).encode()
        # Recheck target identity and raw CAS immediately before replacing.
        check(folder_data(engine,request["id"],path)[2]["revision"]==current["revision"],"Folder membership changed; reload")
        if json.loads(data)!=raw:atomic_write(path,updated,data)
        # Return only re-read actual committed metadata.
        return folder_data(engine,request["id"],path)[2]

def handle(request,engine=None,root=ROOT):
    engine=engine or Engine()
    action=request.get("action")
    if action=="folder-load":return folder_data(engine,request["id"],FOLDER_FILE)[2]
    if action in ("folder-save","folder-create"):return folder_save(engine,request,FOLDER_FILE)
    if action=="load":return load(engine,request["id"],root)
    if action=="directories":return directory_suggestions(engine,request["id"],request["value"],root)
    if action in ("save","update"):return save(engine,request,root)
    raise Reject("Unsupported editor operation")

def main():
    # On SSH loss ask Python to unwind any transaction, not just terminate.
    def interrupted(*_):raise InterruptedError("SSH interrupted")
    signal.signal(signal.SIGHUP,interrupted);signal.signal(signal.SIGTERM,interrupted)
    try:
        raw=sys.stdin.buffer.read(MAX_BYTES+1);check(len(raw)<=MAX_BYTES,"Editor request too large")
        value=handle(json.loads(raw));payload={"ok":True,"result":value}
    except Collision as e:payload={"ok":False,"conflicts":e.conflicts,"error":"One or more ports are already in use"}
    except Reject as e:payload={"ok":False,"error":str(e)}
    except BaseException:payload={"ok":False,"error":"Container edit failed; reload and check existing state"}
    data=canonical(payload)
    if len(data)>MAX_BYTES:data=canonical({"ok":False,"error":"Editor response too large"})
    sys.stdout.buffer.write(data)
if __name__=="__main__":main()
