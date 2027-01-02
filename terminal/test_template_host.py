import copy, json, pathlib, tempfile, unittest, importlib.util, sys
from unittest.mock import patch
spec=importlib.util.spec_from_file_location("template_host",pathlib.Path(__file__).with_name("template-host.py"))
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
OLD="a"*64; NEW="b"*64; OTHER="c"*64
XML=b'<Container><Name>example</Name><Repository>example:v1</Repository><Network>bridge</Network></Container>'
def sample(id=OLD,name="example",running=True):
    return {"Id":id,"Name":"/"+name,"Image":"sha256:old","State":{"Status":"running" if running else "exited","Running":running},
        "Config":{"Image":"example:v1","Labels":{"net.unraid.docker.managed":"dockerman","keep":"yes"},"Env":["TOKEN=untouched"],"ExposedPorts":{"8080/tcp":{}},"Cmd":["keep"]},
        "HostConfig":{"NetworkMode":"bridge","Binds":["/mnt/user/example:/config:rw"],"PortBindings":{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"8090"}]},"ReadonlyRootfs":True},
        "Mounts":[{"Type":"bind","Source":"/mnt/user/example","Destination":"/config","RW":True}],
        "NetworkSettings":{"Networks":{"bridge":{"IPAMConfig":None,"Aliases":None,"Links":None}},"Ports":{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"8090"}]}}}
class FakeEngine:
    def __init__(self,running=True):
        self.items={OLD:sample(running=running)};self.events=[];self.fail_start=False
    def inspect(self,id):
        return copy.deepcopy(self.items[self.resolve(id)])
    def resolve(self,id):
        if id in self.items:return id
        return next(k for k,v in self.items.items() if v["Name"]=="/"+id)
    def image(self,ref):return {"Id":"sha256:old" if ref in ("example:v1","sha256:old") else "sha256:new","Config":{}}
    def pull(self,ref):self.events.append(("pull",ref))
    def running(self):return [copy.deepcopy(v) for v in self.items.values() if v["State"]["Running"]]
    def folder_labels(self):
        return [(id,old["Config"].get("Labels",{}).get("folder.view",""),old["Config"].get("Labels",{}).get("com.docker.compose.project","")) for id,old in self.items.items()]
    def stop(self,id):self.events.append(("stop",id));self.items[id]["State"]={"Status":"exited","Running":False}
    def rename(self,id,name):self.events.append(("rename",id));self.items[id]["Name"]="/"+name
    def start(self,id):
        self.events.append(("start",id))
        if self.fail_start and id==NEW:raise RuntimeError("failed")
        self.items[id]["State"]={"Status":"running","Running":True}
    def remove(self,id):self.events.append(("remove",id));del self.items[id]
    def exists(self,name):
        try:return self.inspect(name)
        except StopIteration:return None
    def create(self,name,config):
        self.events.append(("create",name));old=self.items[OLD]
        cfg=copy.deepcopy(config);host=cfg.pop("HostConfig");nets=cfg.pop("NetworkingConfig")["EndpointsConfig"]
        mounts=[]
        for bind in host.get("Binds") or []:
            source,target,*mode=bind.split(":")
            mounts.append({"Type":"bind","Source":source,"Destination":target,"RW":not mode or mode[0]!="ro"})
        self.items[NEW]={"Id":NEW,"Name":"/"+name,"Image":self.image(cfg["Image"])["Id"],"Config":cfg,"HostConfig":host,"Mounts":mounts,
                         "State":{"Status":"created","Running":False},"NetworkSettings":{"Networks":nets,"Ports":host.get("PortBindings",{})}}
        return NEW
class TemplateHostTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.temp.name);self.engine=FakeEngine()
        self.path=self.root/"my-example.xml";self.path.write_bytes(XML)
    def tearDown(self):self.temp.cleanup()
    def request(self,changes=None,adopt=False):
        old=self.engine.inspect(OLD)
        return {"action":"save","id":OLD,"revision":mod.revision(old),"templateRevision":None if adopt else mod.digest(XML),
            "adopt":adopt,"changes":changes or [{"kind":"set","type":"Port","target":"8080","value":"8091","mode":"tcp"}],"xml":XML.decode().replace("</Container>","<!--changed--></Container>")}
    def test_success_preserves_untouched_running_config_and_removes_old_without_force(self):
        original=self.engine.inspect(OLD)
        result=mod.save(self.engine,self.request(),self.root,self.root)
        self.assertEqual(result["containerId"],NEW)
        self.assertNotIn(OLD,self.engine.items)
        self.assertEqual(self.engine.items[NEW]["Config"],original["Config"])
        self.assertEqual(self.engine.items[NEW]["HostConfig"]["PortBindings"]["8080/tcp"][0]["HostPort"],"8091")
        self.assertEqual(self.engine.items[NEW]["Mounts"],original["Mounts"])
        self.assertIn(b"<!--changed-->",self.path.read_bytes())
        self.assertFalse(any(e[0]=="pull" for e in self.engine.events))
    def test_conflict_names_exact_running_container_no_stop_or_template_write(self):
        other=sample(OTHER,"conflict")
        other["NetworkSettings"]["Ports"]={"9000/tcp":[{"HostIp":"127.0.0.1","HostPort":"8091"}]}
        self.engine.items[OTHER]=other
        with self.assertRaises(mod.Collision) as caught:mod.save(self.engine,self.request(),self.root,self.root)
        self.assertEqual(caught.exception.conflicts,{"Port:8080/tcp":["conflict"]})
        self.assertEqual(self.engine.events,[]);self.assertEqual(self.path.read_bytes(),XML)
        self.engine.items[OTHER]["State"]["Running"]=False
        mod.save(self.engine,self.request(),self.root,self.root)
    def test_protocol_separation_and_own_id(self):
        other=sample(OTHER,"udp")
        other["NetworkSettings"]["Ports"]={"9000/udp":[{"HostIp":"0.0.0.0","HostPort":"8091"}]}
        self.engine.items[OTHER]=other
        self.assertEqual(mod.conflicts(self.engine,self.engine.inspect(OLD),{"PortBindings":{"8080/tcp":[{"HostIp":"","HostPort":"8091"}]}}),{})
        self.assertTrue(mod.binding_overlap("0.0.0.0","127.0.0.1"))
        self.assertFalse(mod.binding_overlap("127.0.0.1","127.0.0.2"))
    def test_failed_start_rolls_back_container_and_xml(self):
        original=self.engine.inspect(OLD);self.engine.fail_start=True
        with self.assertRaises(RuntimeError):mod.save(self.engine,self.request(),self.root,self.root)
        self.assertEqual(self.engine.inspect(OLD),original)
        self.assertNotIn(NEW,self.engine.items);self.assertEqual(self.path.read_bytes(),XML)
    def test_adopt_adds_only_manager_label_and_stays_stopped(self):
        self.engine=FakeEngine(False);del self.engine.items[OLD]["Config"]["Labels"][mod.MANAGER];self.path.unlink()
        original=self.engine.inspect(OLD)
        req=self.request(adopt=True);req["changes"]=[]
        mod.save(self.engine,req,self.root,self.root)
        new=self.engine.inspect(NEW);expected=original["Config"];expected["Labels"][mod.MANAGER]="dockerman"
        self.assertEqual(new["Config"],expected);self.assertFalse(new["State"]["Running"]);self.assertTrue(self.path.exists())
    def test_stale_and_compose_and_template_symlink_rejected(self):
        req=self.request();self.path.write_bytes(XML+b" ")
        with self.assertRaisesRegex(mod.Reject,"changed"):mod.save(self.engine,req,self.root,self.root)
        self.path.write_bytes(XML);self.engine.items[OLD]["Config"]["Labels"]["com.docker.compose.project"]="stack"
        with self.assertRaisesRegex(mod.Reject,"Compose"):mod.load(self.engine,OLD,self.root)
        del self.engine.items[OLD]["Config"]["Labels"]["com.docker.compose.project"]
        self.path.unlink();self.path.symlink_to(self.root/"elsewhere.xml")
        with self.assertRaisesRegex(mod.Reject,"regular"):mod.load(self.engine,OLD,self.root)
        self.assertEqual(self.engine.events,[])
    def test_directory_suggestions_only_immediate_real_dirs_inside_bind(self):
        storage=self.root/"storage";storage.mkdir();(storage/"alpha").mkdir();(storage/"alpha"/"nested").mkdir();(storage/"file.txt").write_text("private")
        outside=self.root/"outside";outside.mkdir();(storage/"bad").symlink_to(outside,target_is_directory=True)
        self.engine.items[OLD]["Mounts"][0]["Source"]=str(storage)
        self.assertEqual(mod.directory_suggestions(self.engine,OLD,str(storage)+"/",self.root),[str(storage/"alpha")])
        with self.assertRaisesRegex(mod.Reject,"outside"):mod.directory_suggestions(self.engine,OLD,str(storage/"bad")+"/",self.root)
        with self.assertRaisesRegex(mod.Reject,"Invalid"):mod.directory_suggestions(self.engine,OLD,str(storage)+"/../",self.root)
    def setup_image_update(self,running=True):
        self.engine=FakeEngine(running)
        old_digest="sha256:"+"d"*64;new_digest="sha256:"+"e"*64
        self.status_path=self.root/"update-status.json"
        self.status_path.write_text(json.dumps({"library/example:v1":{"local":old_digest,"remote":new_digest,"status":"false"}}))
        status_patch=patch.object(mod,"UPDATE_STATUS_FILE",self.status_path)
        status_patch.start();self.addCleanup(status_patch.stop)
        self.engine.new_pulled=False
        self.engine.no_new_image=False
        self.engine.wrong_digest=False
        def image(ref):
            new=ref=="example:v1" and self.engine.new_pulled and not self.engine.no_new_image or ref=="sha256:new"
            return {"Id":"sha256:new" if new else "sha256:old","Config":{},
                    "RepoDigests":["example@"+("sha256:"+"f"*64 if self.engine.wrong_digest else new_digest) if new else "example@"+old_digest]}
        def pull(ref):
            self.engine.events.append(("pull",ref));self.engine.new_pulled=True
        self.engine.image=image;self.engine.pull=pull
        return {"action":"update","id":OLD,"revision":mod.revision(self.engine.inspect(OLD)),"templateRevision":mod.digest(XML)}
    def test_image_only_update_is_same_transaction_preserving_running_and_stopped_runtime_and_template(self):
        for running in (True,False):
            with self.subTest(running=running):
                req=self.setup_image_update(running)
                original=self.engine.inspect(OLD);stamp=self.path.stat().st_mtime_ns
                self.assertTrue(mod.load(self.engine,OLD,self.root)["updateAvailable"])
                result=mod.save(self.engine,req,self.root,self.root)
                self.assertEqual(result,{"containerId":NEW,"status":"updated"})
                new=self.engine.inspect(NEW)
                self.assertEqual(new["Image"],"sha256:new")
                for key in ("Config","HostConfig","Mounts"):self.assertEqual(new[key],original[key])
                self.assertEqual(mod.network_payload(new),mod.network_payload(original))
                self.assertEqual(new["NetworkSettings"]["Ports"],original["NetworkSettings"]["Ports"])
                self.assertEqual(new["State"]["Running"],running)
                self.assertNotIn(OLD,self.engine.items)
                self.assertEqual(self.path.read_bytes(),XML);self.assertEqual(self.path.stat().st_mtime_ns,stamp)
                self.assertEqual(self.engine.events[0],("pull","example:v1"))
                self.assertEqual(any(e[0]=="stop" for e in self.engine.events),running)
                self.assertEqual(any(e[0]=="start" for e in self.engine.events),running)
                self.assertEqual(self.engine.image("sha256:old")["Id"],"sha256:old")
                self.assertFalse(mod.load(self.engine,NEW,self.root)["updateAvailable"])
    def test_update_preflight_requires_real_known_digest_and_actual_image_identity(self):
        req=self.setup_image_update()
        self.status_path.write_text(json.dumps({"library/example:v1":{"status":"undef"}}))
        self.assertFalse(mod.load(self.engine,OLD,self.root)["updateAvailable"])
        with self.assertRaisesRegex(mod.Reject,"availability changed"):mod.save(self.engine,req,self.root,self.root)
        self.assertEqual(self.engine.events,[])
        req=self.setup_image_update()
        self.engine.no_new_image=True
        with self.assertRaisesRegex(mod.Reject,"different image"):mod.save(self.engine,req,self.root,self.root)
        self.assertEqual(self.engine.events,[("pull","example:v1")])
        req=self.setup_image_update();self.engine.wrong_digest=True
        with self.assertRaisesRegex(mod.Reject,"Remote image changed"):mod.save(self.engine,req,self.root,self.root)
        self.assertEqual(self.engine.events,[("pull","example:v1")])
    def test_update_stale_template_compose_and_unmanaged_never_pull(self):
        req=self.setup_image_update()
        self.path.write_bytes(XML+b" ")
        with self.assertRaisesRegex(mod.Reject,"changed"):mod.save(self.engine,req,self.root,self.root)
        self.path.write_bytes(XML)
        self.engine.items[OLD]["Config"]["Labels"]["com.docker.compose.project"]="stack"
        with self.assertRaisesRegex(mod.Reject,"Compose"):mod.save(self.engine,req,self.root,self.root)
        del self.engine.items[OLD]["Config"]["Labels"]["com.docker.compose.project"]
        del self.engine.items[OLD]["Config"]["Labels"][mod.MANAGER];self.path.unlink()
        req={"action":"update","id":OLD,"revision":mod.revision(self.engine.inspect(OLD)),"templateRevision":None}
        with self.assertRaisesRegex(mod.Reject,"DockerMan template"):mod.save(self.engine,req,self.root,self.root)
        self.assertEqual(self.engine.events,[])
    def test_update_failed_replacement_rolls_back_and_keeps_old_image_template(self):
        req=self.setup_image_update();original=self.engine.inspect(OLD)
        self.engine.fail_start=True
        with self.assertRaises(RuntimeError):mod.save(self.engine,req,self.root,self.root)
        self.assertEqual(self.engine.inspect(OLD),original)
        self.assertNotIn(NEW,self.engine.items);self.assertEqual(self.path.read_bytes(),XML)
        self.assertEqual(self.engine.image("sha256:old")["Id"],"sha256:old")

    def test_folder_moves_only_membership_preserves_unknown_settings_and_runtime(self):
        folder=self.root/"docker.json"
        fixture={"media":{"name":"Media","containers":["other","example","/example"],"regex":"^media-","settings":{"unknown":True}},
                 "services":{"name":"Services","containers":["first","last"],"custom":"preserve"},"other":42}
        folder.write_text(json.dumps(fixture));original=self.engine.inspect(OLD)
        current=mod.folder_data(self.engine,OLD,folder)[2]
        out=mod.folder_save(self.engine,{"id":OLD,"revision":current["revision"],"folderId":"services"},folder,self.root)
        expected=copy.deepcopy(fixture);expected["media"]["containers"]=["other"];expected["services"]["containers"].append("example")
        self.assertEqual(json.loads(folder.read_bytes()),expected)
        self.assertEqual(self.engine.inspect(OLD),original);self.assertEqual(self.engine.events,[]);self.assertEqual(self.path.read_bytes(),XML)
        with self.assertRaisesRegex(mod.Reject,"changed"):mod.folder_save(self.engine,{"id":OLD,"revision":current["revision"],"folderId":None},folder,self.root)
        out=mod.folder_save(self.engine,{"id":OLD,"revision":out["revision"],"folderId":None},folder,self.root)
        expected["services"]["containers"].remove("example")
        self.assertEqual(json.loads(folder.read_bytes()),expected)
        self.assertEqual(self.engine.events,[])

    def test_folder_refuses_compose_missing_target_and_symlink_without_write(self):
        folder=self.root/"docker.json"
        raw=b'{"group":{"name":"Group","containers":["other"]}}'
        folder.write_bytes(raw)
        current=mod.folder_data(self.engine,OLD,folder)[2]
        with self.assertRaisesRegex(mod.Reject,"exists"):mod.folder_save(self.engine,{"id":OLD,"revision":current["revision"],"folderId":"bad"},folder,self.root)
        self.engine.items[OLD]["Config"]["Labels"]["com.docker.compose.project"]="stack"
        with self.assertRaisesRegex(mod.Reject,"Compose"):mod.folder_save(self.engine,{"id":OLD,"revision":current["revision"],"folderId":"group"},folder,self.root)
        self.assertEqual(folder.read_bytes(),raw);self.assertEqual(self.engine.events,[])
        del self.engine.items[OLD]["Config"]["Labels"]["com.docker.compose.project"]
        folder.unlink();folder.symlink_to(self.path)
        with self.assertRaisesRegex(mod.Reject,"regular"):mod.folder_data(self.engine,OLD,folder)

    def test_create_new_folder_atomically_moves_exact_container_and_uses_native_shape(self):
        folder=self.root/"docker.json"
        original={"old":{"name":"Old","containers":["first","example","last"],"settings":{"preserve":True},"actions":[{"type":0,"conatiners":["first"]}]},"unknown":42}
        folder.write_text(json.dumps(original));runtime=self.engine.inspect(OLD)
        current=mod.folder_data(self.engine,OLD,folder)[2]
        result=mod.folder_save(self.engine,{"action":"folder-create","id":OLD,"revision":current["revision"],"name":" New & Folder "},folder,self.root)
        actual=json.loads(folder.read_bytes());self.assertEqual(list(actual)[:2],list(original))
        self.assertEqual(len(actual),3);new_id=list(actual)[-1]
        self.assertEqual(actual["old"],{**original["old"],"containers":["first","last"]})
        self.assertEqual(actual["unknown"],42)
        self.assertEqual(actual[new_id],mod.new_folder("New & Folder","example"))
        self.assertEqual(result["folders"][new_id]["containers"],["example"])
        self.assertEqual(actual[new_id]["settings"]["preview"],1)
        self.assertEqual(actual[new_id]["settings"]["preview_console"],True)
        self.assertEqual(actual[new_id]["actions"],[]);self.assertEqual(actual[new_id]["regex"],"")
        self.assertEqual(self.engine.inspect(OLD),runtime);self.assertEqual(self.engine.events,[]);self.assertEqual(self.path.read_bytes(),XML)
        before=folder.read_bytes()
        with self.assertRaisesRegex(mod.Reject,"changed"):
            mod.folder_save(self.engine,{"action":"folder-create","id":OLD,"revision":current["revision"],"name":"Second"},folder,self.root)
        self.assertEqual(folder.read_bytes(),before)

    def test_create_first_folder_and_reject_duplicate_blank_markup_compose_and_automatic_label(self):
        folder=self.root/"docker.json";folder.write_bytes(b'{}')
        def create(name):
            current=mod.folder_data(self.engine,OLD,folder)[2]
            return mod.folder_save(self.engine,{"action":"folder-create","id":OLD,"revision":current["revision"],"name":name},folder,self.root)
        for bad in ("","   ","<img src=x onerror=alert(1)>","a\x00b","a\nb"):
            with self.assertRaises(mod.Reject):create(bad)
        self.assertEqual(folder.read_bytes(),b'{}')
        other=sample(OTHER,"other");other["Config"]["Labels"].update({"folder.view":"Auto","com.docker.compose.project":"Stack"})
        self.engine.items[OTHER]=other
        for bad in ("auto","STACK"):
            with self.assertRaises(mod.Reject):create(bad)
        self.assertEqual(folder.read_bytes(),b'{}')
        result=create("First")
        before=folder.read_bytes();self.assertEqual(len(result["folders"]),1)
        with self.assertRaisesRegex(mod.Reject,"already exists"):create(" FIRST ")
        self.assertEqual(folder.read_bytes(),before);self.assertEqual(self.engine.events,[])

if __name__=="__main__":unittest.main()
