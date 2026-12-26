import copy, importlib.util, json, pathlib, tempfile, unittest, subprocess
from unittest.mock import patch
here=pathlib.Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('adapter',here/'pinned-deploy-host.py');adapter=importlib.util.module_from_spec(spec);spec.loader.exec_module(adapter)
native=adapter.native_module()
spec=importlib.util.spec_from_file_location('fixtures',here.parent/'terminal'/'test_template_host.py');fixtures=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixtures)
OLD='registry.test/fixture@sha256:'+'a'*64
NEW='registry.test/fixture@sha256:'+'b'*64
OTHER='registry.test/fixture@sha256:'+'c'*64
NAME='fixture'
OLD_STATE={'Name':'/fixture','Id':'old-id','Image':'old-sha','State':{'Running':True,'Status':'running'},'Config':{'Image':OLD,'Labels':{'keep':'value'},'Env':['SECRET=private']},'HostConfig':{'NetworkMode':'bridge','Binds':[]},'NetworkSettings':{'Networks':{'bridge':{}}},'Mounts':[]}
class Tests(unittest.TestCase):
    def setUp(self): self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name)
    def test_existing_exact_targets_no_whitelist_and_self_compose_fail_closed(self):
        with patch.object(adapter,'inspect',return_value=OLD_STATE),patch.object(adapter,'cli') as cli:
            plan=adapter.deployment({'action':'preview','name':NAME,'image':NEW},{},self.root)
            self.assertEqual(plan['to'],NEW);self.assertFalse(plan['persistentTemplate']);self.assertNotIn('private',str(plan))
            for name,image in [('other',NEW),('--all',NEW),(NAME,'registry.test/fixture-other:tag')]:
                with self.assertRaises(RuntimeError):adapter.deployment({'action':'preview','name':name,'image':image},{},self.root)
            for labels,env in [({'com.docker.compose.project':'stack'},[]),({},['UNRAID_MCP_BEARER_FILE=private'])]:
                changed=copy.deepcopy(OLD_STATE);changed['Config'].update(Labels=labels,Env=env)
                with patch.object(adapter,'inspect',return_value=changed),self.assertRaises(RuntimeError):adapter.deployment({'action':'preview','name':NAME,'image':NEW},{},self.root)
            cli.assert_not_called()
        with patch.object(adapter,'inspect',side_effect=subprocess.CalledProcessError(1,'inspect')),self.assertRaises(subprocess.CalledProcessError):adapter.deployment({'action':'preview','name':'missing','image':NEW},{},self.root)
    def test_tag_resolution_drift_and_exact_apply_revision(self):
        v={'Descriptor':{'digest':NEW.rsplit('@',1)[1]}}
        with patch.object(adapter,'inspect',return_value=OLD_STATE),patch.object(adapter,'cli',return_value=json.dumps(v).encode()) as cli:
            plan=adapter.deployment({'action':'preview','name':NAME,'image':'Release_42'},{},self.root)
            self.assertEqual((plan['tag'],plan['to']),('Release_42',NEW));cli.assert_called_once_with('manifest','inspect','--verbose','registry.test/fixture:Release_42')
            for fields in [{'image':OTHER,'tag':'Release_42'},{'image':NEW,'tag':'wrong'},{'image':'Release_42','tag':'Release_42'}]:
                with self.assertRaises(RuntimeError):adapter.deployment({'action':'apply','name':NAME,'revision':plan['revision'],**fields},{},self.root)
            self.assertEqual(cli.call_count,1)
        # Registry now resolves a different tag; apply does not resolve it again.
        new={**OLD_STATE,'Id':'new-id','Image':'new-sha','Config':{**OLD_STATE['Config'],'Image':NEW}}
        with patch.object(adapter,'inspect',side_effect=[OLD_STATE,OLD_STATE,OLD_STATE,new]),patch.object(adapter,'cli',return_value=b'[{"Id":"new-sha"}]') as cli,patch.object(adapter,'create',return_value='new-id'):
            result=adapter.deployment({'action':'apply','name':NAME,'image':NEW,'tag':'Release_42','revision':plan['revision']},{},self.root)
            self.assertEqual(result['to'],NEW);self.assertIn(unittest.mock.call('pull',NEW),cli.call_args_list);self.assertFalse(any(x.args[:2]==('manifest','inspect') for x in cli.call_args_list))
    def test_multiplatform_exact_platform_and_invalid_tag(self):
        v=[{'Descriptor':{'digest':NEW.rsplit('@',1)[1],'platform':{'os':'linux','architecture':'amd64'}}},{'Descriptor':{'digest':OTHER.rsplit('@',1)[1],'platform':{'os':'linux','architecture':'arm64'}}}]
        with patch.object(adapter,'cli',side_effect=[json.dumps(v).encode(),b'[{"Os":"linux","Architecture":"amd64"}]']) as cli:
            self.assertEqual(adapter.resolve_tag(OLD_STATE,'future-Tag'),NEW);self.assertEqual(cli.call_count,2)
        with patch.object(adapter,'cli') as cli,self.assertRaises(RuntimeError): adapter.resolve_tag(OLD_STATE,'--bad tag')
        cli.assert_not_called()
    def test_stopped_unmanaged_remains_stopped(self):
        old=copy.deepcopy(OLD_STATE);old['State']={'Running':False,'Status':'exited'}
        new=copy.deepcopy(old);new.update(Id='new-id',Image='new-sha');new['Config']['Image']=NEW
        rev=adapter.deployment_revision(old,NAME,NEW,{})
        with patch.object(adapter,'inspect',side_effect=[old,old,old,new]),patch.object(adapter,'cli',return_value=b'[{"Id":"new-sha"}]') as cli,patch.object(adapter,'create',return_value='new-id'):
            adapter.deployment({'action':'apply','name':NAME,'image':NEW,'revision':rev},{},self.root)
            self.assertFalse(any(x.args[0] in ('start','stop') for x in cli.call_args_list))
    def test_unmanaged_failed_start_rolls_back_exact_old_id(self):
        rev=adapter.deployment_revision(OLD_STATE,NAME,NEW,{})
        def cli(*args):
            if args==('image','inspect',NEW):return b'[{"Id":"new-sha"}]'
            if args==('start','new-id'):raise RuntimeError('start failure')
        with patch.object(adapter,'inspect',return_value=OLD_STATE),patch.object(adapter,'cli',side_effect=cli) as calls,patch.object(adapter,'create',return_value='new-id'),patch.object(adapter.subprocess,'run') as remove:
            with self.assertRaises(RuntimeError):adapter.deployment({'action':'apply','name':NAME,'image':NEW,'revision':rev},{},self.root)
            self.assertIn(unittest.mock.call('rename','old-id',NAME),calls.call_args_list);self.assertIn(unittest.mock.call('start','old-id'),calls.call_args_list);remove.assert_called_once()
    def native_fixture(self,running):
        e=fixtures.FakeEngine(running);p=self.root/'my-example.xml';xml=b'<Container><!-- Repository untouched --><Name>example</Name><Repository>example:v1</Repository><Network>bridge</Network><Other><Repository>not-this</Repository></Other></Container>';p.write_bytes(xml)
        pin='example@sha256:'+'b'*64
        def image(ref):return {'Id':'sha256:new' if ref==pin else 'sha256:old','Config':{},'RepoDigests':[pin] if ref==pin else ['example@sha256:'+'a'*64]}
        e.image=image
        return e,p,xml,pin
    def test_native_persistent_tag_running_stopped_and_exact_template(self):
        for running in (True,False):
            e,p,xml,pin=self.native_fixture(running)
            with patch.object(adapter,'inspect',side_effect=e.inspect),patch.object(adapter,'native_module',return_value=native),patch.object(native,'Engine',return_value=e),patch.object(adapter,'resolve_tag',return_value=pin) as resolve:
                plan=adapter.deployment({'action':'preview','name':'example','image':'v2'},{},self.root,self.root)
                self.assertEqual(plan['templateRepository'],'example:v2');self.assertEqual(p.read_bytes(),xml);self.assertTrue(plan['persistentTemplate']);self.assertEqual(e.events,[])
                result=adapter.deployment({'action':'apply','name':'example','image':pin,'tag':'v2','revision':plan['revision']},{},self.root,self.root)
                self.assertEqual(result['status'],'deployed');self.assertEqual(resolve.call_count,1)
                self.assertEqual(p.read_bytes(),xml.replace(b'example:v1',b'example:v2'));self.assertEqual(e.inspect(fixtures.NEW)['State']['Running'],running);self.assertEqual(e.inspect(fixtures.NEW)['Config']['Image'],pin);self.assertEqual(e.events[0],('pull',pin))
    def test_native_stale_template_and_failed_start_rollback(self):
        e,p,xml,pin=self.native_fixture(True)
        with patch.object(adapter,'inspect',side_effect=e.inspect),patch.object(adapter,'native_module',return_value=native),patch.object(native,'Engine',return_value=e),patch.object(adapter,'resolve_tag',return_value=pin):
            plan=adapter.deployment({'action':'preview','name':'example','image':'v2'},{},self.root,self.root)
            args={'action':'apply','name':'example','image':pin,'tag':'v2','revision':plan['revision']}
            p.write_bytes(xml+b' ')
            with self.assertRaises(RuntimeError):adapter.deployment(args,{},self.root,self.root)
            self.assertEqual(e.events,[]);p.write_bytes(xml);e.fail_start=True;old=e.inspect(fixtures.OLD)
            with self.assertRaises(RuntimeError):adapter.deployment(args,{},self.root,self.root)
            self.assertEqual(p.read_bytes(),xml);self.assertEqual(e.inspect(fixtures.OLD),old);self.assertNotIn(fixtures.NEW,e.items)
    def test_repository_only_patch_rejects_ambiguous_or_unsafe_xml(self):
        for data in [b'<!DOCTYPE Container><Container><Repository>example:v1</Repository></Container>',b'<Container><Repository>example:v1</Repository><Repository>example:v2</Repository></Container>',b'<Container><Repository>example:<!-- x -->v1</Repository></Container>',b'<Container><Repository>other:v1</Repository></Container>']:
            with self.assertRaises(RuntimeError):adapter.patch_repository(data,'example','example:v2')
if __name__=='__main__':unittest.main()
