#!/usr/bin/env python3
"""Operator-managed host adapter. Never mount the Docker socket into the MCP app."""
import copy, hashlib, http.client, http.server, importlib.util, json, os, pathlib, re, socket, socketserver, subprocess, sys, time, uuid
from xml.parsers import expat
from urllib.parse import quote
DIGEST = re.compile(r"^[a-z0-9][a-z0-9.:/_-]*@sha256:[0-9a-f]{64}$")
TAG = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$")
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
SHA = re.compile(r"^sha256:[0-9a-f]{64}$")
NATIVE_ROOT = pathlib.Path("/boot/config/plugins/dockerMan/templates-user")
MANAGER = "net.unraid.docker.managed"

def cli(*args):
    return subprocess.check_output(["docker", *args], stderr=subprocess.DEVNULL)

def inspect(name):
    return json.loads(cli("inspect", "--type", "container", name))[0]

def fingerprint(old):
    return hashlib.sha256(json.dumps({k:old.get(k) for k in ("Id","Name","Image","Config","HostConfig","Mounts","NetworkSettings")} | {"state":old["State"].get("Status"),"running":old["State"]["Running"]},sort_keys=True,separators=(",",":")).encode()).hexdigest()

class DockerConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.connect("/var/run/docker.sock")

def create(name, config):
    connection = DockerConnection("localhost")
    try:
        connection.request("POST","/containers/create?name="+quote(name,safe=""),json.dumps(config),{"Content-Type":"application/json"})
        resp = connection.getresponse()
        raw = resp.read()
        if resp.status != 201:
            raise RuntimeError("Docker create failed")
        return json.loads(raw)["Id"]
    finally:
        connection.close()

def image_fields(image):
    reference, sep, digest = image.partition("@")
    repo, colon, tag = reference.rpartition(":")
    if not colon or "/" in tag:
        repo, tag = reference, None
    return {"repository":repo,"tag":tag,"digest":digest if sep else None}

def deployment_revision(old, name, image, policy, tag=None, template_sha=None):
    return hashlib.sha256(json.dumps({"container": fingerprint(old), "name": name, "image": image, "tag":tag, "template":template_sha, "policy":policy},sort_keys=True,separators=(",", ":")).encode()).hexdigest()

def validate_target(old,name):
    if old["Name"] != "/"+name or old["State"].get("Status", "running" if old["State"]["Running"] else "exited") not in ("running","exited","created"):
        raise RuntimeError("Expected exact existing stable container")
    env={v.split("=",1)[0] for v in old["Config"].get("Env") or []}
    if {"UNRAID_MCP_BEARER_FILE","UNRAID_MCP_API_KEY_FILE"} & env:
        raise RuntimeError("The active management service requires native Unraid")
    labels=old["Config"].get("Labels") or {}
    if any(k.startswith("com.docker.compose.") for k in labels):
        raise RuntimeError("Compose-managed container: update its project definition instead")
    if labels.get(MANAGER) not in (None,"dockerman"):
        raise RuntimeError("Container is controlled by another manager")
    if old["HostConfig"].get("AutoRemove") or old["HostConfig"].get("VolumesFrom"):
        raise RuntimeError("Unsupported container cleanup or volume inheritance")
    if any(m.get("Type") == "volume" and not m.get("Name") for m in old["Mounts"]):
        raise RuntimeError("Unidentified volume cannot be preserved")

def validate_image(old,image):
    fields=image_fields(image)
    if not DIGEST.fullmatch(image) or fields["tag"] is not None or fields["repository"] != image_fields(old["Config"]["Image"])["repository"]:
        raise RuntimeError("Require immutable digest in the exact current repository")

def resolve_tag(old,tag):
    if not TAG.fullmatch(tag): raise RuntimeError("Invalid image tag")
    repo=image_fields(old["Config"]["Image"])["repository"]
    if not DIGEST.fullmatch(repo+"@sha256:"+"0"*64): raise RuntimeError("Unsupported existing image repository")
    # Read only: no docker pull, no untrusted registry or repository input.
    result=json.loads(cli("manifest","inspect","--verbose",repo+":"+tag))
    if isinstance(result,list):
        platform=json.loads(cli("image","inspect",old["Image"]))[0]
        def matches(m):
            p=m.get("Descriptor",{}).get("platform") or {}
            return p.get("os")==platform.get("Os") and p.get("architecture")==platform.get("Architecture") and (not platform.get("Variant") or p.get("variant")==platform.get("Variant"))
        choices=[m for m in result if matches(m)]
        if len(choices)!=1: raise RuntimeError("Cannot resolve one matching platform manifest")
        result=choices[0]
    digest=(result.get("Descriptor") or {}).get("digest") if isinstance(result,dict) else None
    if not isinstance(digest,str) or not SHA.fullmatch(digest): raise RuntimeError("Registry did not return an immutable manifest digest")
    return repo+"@"+digest

def preview_candidate(old,value):
    if DIGEST.fullmatch(value):
        validate_image(old,value); return value,None
    repo=image_fields(old["Config"]["Image"])["repository"]
    if TAG.fullmatch(value):tag=value
    else:
        fields=image_fields(value)
        if fields["repository"]!=repo or fields["digest"] or not fields["tag"] or not TAG.fullmatch(fields["tag"]):
            raise RuntimeError("Tag changes must keep the exact current repository")
        tag=fields["tag"]
    return resolve_tag(old,tag),tag

def native_module():
    # Install the version-matched fixed companion from the repository. No path
    # comes from an MCP request; fail closed if the companion is not installed.
    path=pathlib.Path(__file__).resolve().parent.parent/"terminal"/"template-host.py"
    spec=importlib.util.spec_from_file_location("unraid_native_template",path)
    if spec is None or spec.loader is None:raise RuntimeError("Native template transaction unavailable")
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module

def patch_repository(data,old_repo,value):
    # Preserve each byte outside the existing direct-child Repository value.
    # Expat byte offsets avoid matches inside comments or nested extension tags.
    parser=expat.ParserCreate();depth=0;begin=None;end=None;seen=0;inside=False
    def reject(*_):raise RuntimeError("Complex or unsafe Repository XML")
    def start(name,attrs):
        nonlocal depth,begin,seen,inside
        depth+=1
        if depth==1 and name!="Container":reject()
        if inside:reject()
        if depth==2 and name=="Repository":
            seen+=1; inside=True
            if attrs or data[parser.CurrentByteIndex:parser.CurrentByteIndex+12]!=b"<Repository>":reject()
            begin=parser.CurrentByteIndex+12
    def close(name):
        nonlocal depth,end,inside
        if depth==2 and name=="Repository":end=parser.CurrentByteIndex;inside=False
        depth-=1
    parser.StartElementHandler=start;parser.EndElementHandler=close;parser.StartDoctypeDeclHandler=reject
    parser.CommentHandler=lambda *_:reject() if inside else None
    parser.StartCdataSectionHandler=lambda *_:reject() if inside else None
    parser.ProcessingInstructionHandler=lambda *_:reject() if inside else None
    parser.Parse(data,True)
    if seen!=1 or begin is None or end is None:reject()
    match=re.fullmatch(rb"(\s*)([A-Za-z0-9_./:@-]+)(\s*)",data[begin:end])
    if not match or image_fields(match[2].decode())["repository"]!=old_repo:raise RuntimeError("Saved template repository differs from the current runtime repository")
    return data[:begin]+match[1]+value.encode("ascii")+match[3]+data[end:]

def hook(policy, key, *args):
    if not policy.get(key): return
    subprocess.run([policy[key], *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def deployment(request, policies, root=NATIVE_ROOT, lock_root=pathlib.Path("/tmp")):
    if set(request)-{"action","name","image","revision","tag"} or request.get("action") not in ("preview","apply"):
        raise RuntimeError("Invalid request")
    name,value=request.get("name"),request.get("image")
    if not isinstance(name,str) or not NAME.fullmatch(name) or not isinstance(value,str):raise RuntimeError("Invalid exact target")
    old=inspect(name);validate_target(old,name)
    # Existing policy file may retain root-managed per-target hooks. Old image
    # or name allowlists are not used; repository is independently verified.
    policy=policies.get(name,{})
    if not isinstance(policy,dict):raise RuntimeError("Invalid configured hook policy")
    policy={k:policy[k] for k in ("before","after") if k in policy}
    if request["action"]=="preview":
        if request.get("tag") is not None:raise RuntimeError("Preview accepts the requested image/tag only")
        image,tag=preview_candidate(old,value)
    else:
        image=value;tag=request.get("tag");validate_image(old,image)
        if tag is not None and (not isinstance(tag,str) or not TAG.fullmatch(tag)):raise RuntimeError("Invalid approved tag")
    repo=image_fields(image)["repository"]
    labels=old["Config"].get("Labels") or {}
    native=labels.get(MANAGER)=="dockerman"
    module=engine=data=staged=None
    if native:
        module=native_module();engine=module.Engine();actual,p,data=module.old_data(engine,old["Id"],root)
        if fingerprint(actual)!=fingerprint(old) or data is None:raise RuntimeError("Container or template changed; request a fresh preview")
        desired=repo+":"+tag if tag else image
        staged=patch_repository(data,repo,desired)
    else:
        if old["HostConfig"]["NetworkMode"] not in ("bridge","default") or set(old["NetworkSettings"]["Networks"])!={"bridge"}:
            raise RuntimeError("Unmanaged custom networks require a native management route")
        # A native template unexpectedly associated with this container must not
        # be silently ignored or overwritten.
        if any(v.get("HostPort") in (None,"","0") for values in (old["HostConfig"].get("PortBindings") or {}).values() for v in values or []):
            raise RuntimeError("Unmanaged dynamic host port bindings require native tools")
        if root.exists() and any(p.name.casefold()==("my-"+name+".xml").casefold() for p in root.iterdir()):
            raise RuntimeError("Resolve the existing saved Unraid template before deploying")
    state_revision=fingerprint(old);template_sha=hashlib.sha256(data).hexdigest() if data is not None else None
    rev=deployment_revision(old,name,image,policy,tag,template_sha)
    plan={"name":name,"from":old["Config"]["Image"],"to":image,"revision":rev,"tag":tag,"requestedImage":repo+":"+tag if tag else image,"templateRepository":desired if native else None,"persistentTemplate":native,"previousImageId":old["Image"],"running":bool(old["State"]["Running"]),"configuration":"Preserve runtime and saved template except selected Repository value" if native else "Preserve current runtime; unmanaged container has no persistent DockerMan template"}
    if request["action"]=="preview":return plan
    if request.get("revision")!=rev:raise RuntimeError("Stale preview")
    if plan["from"]==image and (not native or staged==data):raise RuntimeError("Already configured for requested image")
    hook(policy,"before",name,image)
    if fingerprint(inspect(name))!=state_revision:raise RuntimeError("Container changed after preview")
    if native:
        # Reuse exact #32 runtime/template CAS, health verification, shared
        # lock, mount/network/port preservation and rollback. Only the private
        # adapter can provide the optional pinned reference/callback.
        result=module.save(engine,{"action":"save","id":old["Id"],"revision":module.revision(old),"templateRevision":template_sha,"adopt":False,"xml":staged.decode("utf-8"),"changes":[{"kind":"repository","value":image}]},root,lock_root,pinned_image=image,after_health=lambda:hook(policy,"after",name,image))
        return {**plan,"status":"deployed","previousImage":plan["from"],"containerId":result["containerId"]}
    cli("pull",image)
    expected=json.loads(cli("image","inspect",image))[0]["Id"]
    if fingerprint(inspect(name))!=state_revision:raise RuntimeError("Container changed after preview")
    backup=name+"-before-"+uuid.uuid4().hex[:12];candidate_id=None;renamed=False;stopped=False
    try:
        if old["State"]["Running"]:cli("stop",old["Id"]);stopped=True
        cli("rename",old["Id"],backup);renamed=True
        config=copy.deepcopy(old["Config"]);config["Image"]=image;config["HostConfig"]=copy.deepcopy(old["HostConfig"])
        configured={b.split(":")[1] for b in config["HostConfig"].get("Binds") or [] if ":" in b}
        configured.update(m.get("Target") for m in config["HostConfig"].get("Mounts") or [])
        binds=list(config["HostConfig"].get("Binds") or [])
        for m in old["Mounts"]:
            if m["Type"]=="volume" and m["Destination"] not in configured:binds.append(m["Name"]+":"+m["Destination"]+(":ro" if not m["RW"] else ":rw"))
        if binds:config["HostConfig"]["Binds"]=binds
        candidate_id=create(name,config)
        if stopped:
            cli("start",candidate_id)
            # Docker health timing and rollback logic are reused from the
            # native companion when a health check is configured.
            if config.get("Healthcheck"):mod=native_module();mod.wait_running_health(mod.Engine(),candidate_id,config)
        hook(policy,"after",name,image)
        new=inspect(name)
        if new["Id"]!=candidate_id or bool(new["State"]["Running"])!=bool(old["State"]["Running"]) or new["Image"]!=expected or new["Config"].get("Image")!=image:raise RuntimeError("Replacement did not retain expected identity, image or running state")
        wanted_config={k:v for k,v in config.items() if k!="HostConfig"}
        if new["Config"]!=wanted_config or new["HostConfig"]!=config["HostConfig"]:raise RuntimeError("Replacement changed runtime configuration")
        if set(new["NetworkSettings"]["Networks"])!={"bridge"}:raise RuntimeError("Replacement changed network configuration")
        if {(m["Source"],m["Destination"],m["RW"]) for m in new["Mounts"]}!={(m["Source"],m["Destination"],m["RW"]) for m in old["Mounts"]}:raise RuntimeError("Mounts changed")
        result={**plan,"status":"deployed","previousImage":plan["from"],"containerId":new["Id"]}
        try:cli("rm",old["Id"])
        except subprocess.CalledProcessError:result["cleanupWarning"]="Verified release deployed; previous stopped container needs cleanup"
        return result
    except Exception:
        if candidate_id:subprocess.run(["docker","rm","-f",candidate_id],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        if renamed:cli("rename",old["Id"],name)
        if stopped:cli("start",old["Id"])
        raise

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_POST(self):
        if self.path != "/deploy":
            self.send_error(404);return
        try:
            length = int(self.headers.get("Content-Length","0"))
            if not 0 < length <= 16384: raise RuntimeError("Invalid request size")
            request = json.loads(self.rfile.read(length))
            if not isinstance(request,dict): raise RuntimeError("Invalid request")
            result = deployment(request,self.server.policies)
            if request["action"] == "apply":
                print(json.dumps({"time":time.strftime("%FT%TZ",time.gmtime()),"name":result["name"],"from":result["from"],"to":result["to"],"status":result["status"]}),flush=True)
            data=json.dumps({"ok":True,"result":result}).encode()
            self.send_response(200)
        except Exception as e:
            # Do not log exceptions that may contain private configuration/credentials.
            print(time.strftime("%FT%TZ",time.gmtime()),"deploy adapter rejected or failed",type(e).__name__,flush=True)
            data=b'{"ok":false}'
            self.send_response(409)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)

class Server(socketserver.UnixStreamServer): pass

def main():
    policy_path, socket_path, group = sys.argv[1:]
    p = pathlib.Path(policy_path)
    if p.stat().st_uid != 0 or p.stat().st_mode & 0o022: raise RuntimeError("Policy must be root-owned and not group/world writable")
    policies=json.loads(p.read_text())
    with Server(socket_path,Handler) as server:
        server.policies=policies
        os.chown(socket_path,0,int(group)); os.chmod(socket_path,0o660)
        server.serve_forever()
if __name__ == "__main__": main()
