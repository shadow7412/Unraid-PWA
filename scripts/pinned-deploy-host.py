#!/usr/bin/env python3
"""Operator-managed host adapter. Never mount the Docker socket into the MCP app."""
import hashlib, http.client, http.server, json, os, pathlib, re, socket, socketserver, subprocess, sys, time
from urllib.parse import quote
DIGEST = re.compile(r"^[a-z0-9][a-z0-9.:/_-]*@sha256:[0-9a-f]{64}$")

def cli(*args):
    return subprocess.check_output(["docker", *args], stderr=subprocess.DEVNULL)

def inspect(name):
    return json.loads(cli("inspect", "--type", "container", name))[0]

def fingerprint(old):
    return hashlib.sha256(json.dumps({k:old[k] for k in ("Id","Image","Config","HostConfig")},sort_keys=True,separators=(",",":")).encode()).hexdigest()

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

def deployment_revision(old, name, image, policy):
    # A preview authorizes only this exact candidate, target and policy, not
    # another digest merely because the running container hasn't changed.
    return hashlib.sha256(json.dumps({"container": fingerprint(old), "name": name, "image": image, "policy": policy}, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

def validate(old, name, image, policy):
    if old["Name"] != "/"+name or not old["State"]["Running"]:
        raise RuntimeError("Expected exact running container")
    if old["HostConfig"]["NetworkMode"] not in ("bridge","default") or set(old["NetworkSettings"]["Networks"]) != {"bridge"}:
        raise RuntimeError("Only simple default bridge deployments supported; other network configurations require a dedicated adapter")
    if old["HostConfig"].get("AutoRemove") or old["HostConfig"].get("VolumesFrom"):
        raise RuntimeError("Unsupported container cleanup or volume inheritance")
    if any(m.get("Type") == "volume" and not m.get("Name") for m in old["Mounts"]):
        raise RuntimeError("Unidentified volume cannot be preserved")
    fields = image_fields(image)
    if not DIGEST.fullmatch(image) or fields["tag"] is not None:
        raise RuntimeError("Require a repository pinned to an immutable digest")
    if fields["repository"] != image_fields(old["Config"]["Image"])["repository"]:
        raise RuntimeError("Cannot change repository")
    # Existing exact-image allowlists remain supported. An operator may instead
    # authorize one exact repository, avoiding manual edits for every digest.
    # Mixing modes is rejected rather than silently broadening a narrow policy.
    if "approved_repository" in policy:
        if "approved_images" in policy or policy["approved_repository"] != fields["repository"]:
            raise RuntimeError("Repository is not operator-approved")
    elif not isinstance(policy.get("approved_images"), list) or image not in policy["approved_images"]:
        raise RuntimeError("Image is not an operator-approved immutable release")

def hook(policy, key, *args):
    if not policy.get(key): return
    # This exact executable is configured by the root operator, never via MCP.
    subprocess.run([policy[key], *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def deployment(request, policies):
    if set(request) - {"action","name","image","revision"} or request.get("action") not in ("preview","apply"):
        raise RuntimeError("Invalid request")
    name, image = request["name"], request["image"]
    if not isinstance(name,str) or not isinstance(image,str) or name not in policies:
        raise RuntimeError("Target not authorized")
    policy = policies[name]
    old = inspect(name)
    validate(old,name,image,policy)
    state_revision = fingerprint(old)
    revision = deployment_revision(old,name,image,policy)
    plan = {"name":name,"from":old["Config"]["Image"],"to":image,"revision":revision,"diff":{"repository":image_fields(image)["repository"],"tag":{"before":image_fields(old["Config"]["Image"])["tag"],"after":image_fields(image)["tag"]},"digest":{"before":image_fields(old["Config"]["Image"])["digest"],"after":image_fields(image)["digest"]}},"configuration":"preserve current runtime Config, HostConfig, mounts and labels; retain previous container only until health and configuration verification"}
    if request["action"] == "preview": return plan
    if request.get("revision") != revision: raise RuntimeError("Stale preview")
    if plan["from"] == image: raise RuntimeError("Already running requested image")
    cli("pull",image)
    hook(policy,"before",name,image)
    if fingerprint(inspect(name)) != state_revision: raise RuntimeError("Container changed after preview")
    backup = name+"-before-"+old["Id"][:12]
    candidate_id = None
    renamed = False
    stopped = False
    try:
        cli("stop",name)
        stopped = True
        cli("rename",name,backup)
        renamed = True
        config = dict(old["Config"])
        config["Image"] = image
        config["HostConfig"] = old["HostConfig"]
        # Anonymous volumes in the old container must remain the same data.
        config["HostConfig"] = dict(config["HostConfig"])
        configured = {b.split(":")[1] for b in config["HostConfig"].get("Binds") or []}
        configured.update(m.get("Target") for m in config["HostConfig"].get("Mounts") or [])
        binds = list(config["HostConfig"].get("Binds") or [])
        for m in old["Mounts"]:
            if m["Type"] == "volume" and m["Destination"] not in configured:
                binds.append(m["Name"]+":"+m["Destination"]+(":ro" if not m["RW"] else ":rw"))
        if binds: config["HostConfig"]["Binds"] = binds
        candidate_id = create(name,config)
        cli("start",candidate_id)
        hook(policy,"after",name,image)
        new = inspect(name)
        if not new["State"]["Running"] or new["Config"]["Image"] != image:
            raise RuntimeError("New container not running expected digest")
        if new["Config"].get("Labels") != old["Config"].get("Labels"):
            raise RuntimeError("Labels changed")
        if new["Config"].get("Env") != old["Config"].get("Env"):
            raise RuntimeError("Environment changed")
        if {(m["Source"],m["Destination"],m["RW"]) for m in new["Mounts"]} != {(m["Source"],m["Destination"],m["RW"]) for m in old["Mounts"]}:
            raise RuntimeError("Mounts changed")
        # The old container exists only while rollback could be needed. A successful
        # deployment keeps its immutable image reference, not a stopped container.
        result={**plan,"status":"deployed","previousImage":plan["from"],"containerId":new["Id"]}
        try:
            cli("rm",backup)  # no -v, no image deletion
        except subprocess.CalledProcessError:
            # The new deployment passed; do not roll it back solely for cleanup failure.
            result["cleanupWarning"]="Verified release deployed; previous stopped container needs cleanup"
        return result
    except Exception:
        if candidate_id:
            subprocess.run(["docker","rm","-f",candidate_id],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        if renamed: cli("rename",backup,name)
        if stopped: cli("start",name)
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
