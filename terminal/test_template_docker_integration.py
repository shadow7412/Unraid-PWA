"""Run only in an explicitly disposable CI Docker daemon; never on Lime."""
import importlib.util, json, os, pathlib, socket, subprocess, tempfile, unittest, uuid
spec=importlib.util.spec_from_file_location("template_host",pathlib.Path(__file__).with_name("template-host.py"))
host=importlib.util.module_from_spec(spec);spec.loader.exec_module(host)
def docker(*args):return subprocess.check_output(["docker",*args],stderr=subprocess.DEVNULL).decode().strip()
def free_port():
    with socket.socket() as s:s.bind(("127.0.0.1",0));return s.getsockname()[1]
@unittest.skipUnless(os.environ.get("UNRAID_EDITOR_DISPOSABLE_CI")=="1","Requires explicitly disposable test Docker daemon")
class DockerIntegration(unittest.TestCase):
    def test_real_engine_preserves_runtime_and_commits_only_after_verified_recreate(self):
        token=uuid.uuid4().hex[:10];name="pwa-editor-ci-"+token;image="alpine:3.20"
        directory=tempfile.TemporaryDirectory();root=pathlib.Path(directory.name)
        mount=root/"config";mount.mkdir();old_port=free_port();new_port=free_port()
        old_id=None;new_id=None
        try:
            docker("pull",image)
            old_id=docker("run","-d","--name",name,"--hostname",name,"-p",f"127.0.0.1:{old_port}:8080/tcp",
                "-v",str(mount)+":/config:ro","-e","EDITOR_FIXTURE=unchanged","-l","net.unraid.docker.managed=dockerman",image,"sleep","300")
            engine=host.Engine();old=engine.inspect(old_id)
            # Validate targeted Engine label enumeration and actual native
            # folder creation in the disposable daemon, without recreation.
            self.assertTrue(any(row[0]==old_id for row in engine.folder_labels()))
            folder=root/"docker.json";folder.write_bytes(b"{}")
            before_folder=host.folder_data(engine,old_id,folder)[2]
            created=host.folder_save(engine,{"action":"folder-create","id":old_id,
               "revision":before_folder["revision"],"name":"Folder "+token},folder,root)
            self.assertEqual(len(created["folders"]),1)
            self.assertEqual(next(iter(created["folders"].values()))["containers"],[name])
            self.assertEqual(engine.inspect(old_id)["Id"],old_id)
            self.assertTrue(engine.inspect(old_id)["State"]["Running"])
            xml=(f'<Container><Name>{name}</Name><Repository>{image}</Repository><Network>bridge</Network>'
                 f'<Config Name="Port" Target="8080" Type="Port" Mode="tcp">{old_port}</Config>'
                 f'<Config Name="Path" Target="/config" Type="Path" Mode="ro">{mount}</Config></Container>').encode()
            p=root/f"my-{name}.xml";p.write_bytes(xml)
            request={"action":"save","id":old_id,"revision":host.revision(old),"templateRevision":host.digest(xml),"adopt":False,
                     "changes":[{"kind":"set","type":"Port","target":"8080","mode":"tcp","value":str(new_port)}],
                     "xml":xml.decode().replace(f">{old_port}<",f">{new_port}<")}
            result=host.save(engine,request,root,root);new_id=result["containerId"]
            new=engine.inspect(new_id)
            self.assertTrue(new["State"]["Running"])
            self.assertEqual(new["Config"],old["Config"])
            self.assertEqual(new["HostConfig"]["PortBindings"]["8080/tcp"],[{"HostIp":"127.0.0.1","HostPort":str(new_port)}])
            self.assertEqual(host.normalized_mounts(new["Mounts"]),host.normalized_mounts(old["Mounts"]))
            self.assertIn(f">{new_port}<".encode(),p.read_bytes())
            self.assertIsNone(engine.exists(old_id))
        finally:
            # Only exact UUID-owned fixture names/IDs; no global cleanup.
            for target in [new_id,old_id,name]:
                if target:subprocess.run(["docker","rm","-f",target],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            # If rollback failed, clean fixture's exact random prefix only.
            for item in docker("ps","-a","--format","{{.Names}}").splitlines():
                if item.startswith(name+"-pwa-before-"):
                    subprocess.run(["docker","rm","-f",item],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            directory.cleanup()
if __name__=="__main__":unittest.main()
