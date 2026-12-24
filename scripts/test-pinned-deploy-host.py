import importlib.util, unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location("adapter",__file__.replace("test-pinned-deploy-host.py","pinned-deploy-host.py"))
adapter=importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)
OLD="registry.test/fixture@sha256:"+"a"*64
NEW="registry.test/fixture@sha256:"+"b"*64
OLD_STATE={"Name":"/fixture","Id":"old-id","Image":"old-sha","State":{"Running":True},"Config":{"Image":OLD,"Labels":{"keep":"value"},"Env":["SECRET=private"]},"HostConfig":{"NetworkMode":"bridge","Binds":[]},"NetworkSettings":{"Networks":{"bridge":{}}},"Mounts":[]}
class Tests(unittest.TestCase):
    def test_preview_and_stale(self):
        policy={"fixture":{"approved_images":[NEW]}}
        with patch.object(adapter,"inspect",return_value=OLD_STATE),patch.object(adapter,"cli") as cli:
            plan=adapter.deployment({"action":"preview","name":"fixture","image":NEW},policy)
            self.assertEqual(plan["diff"]["repository"],"registry.test/fixture")
            self.assertNotIn("private",str(plan))
            with self.assertRaises(RuntimeError):
                adapter.deployment({"action":"apply","name":"fixture","image":NEW,"revision":"stale"},policy)
            cli.assert_not_called()
    def test_denied_digest_and_target(self):
        with patch.object(adapter,"inspect",return_value=OLD_STATE),patch.object(adapter,"cli") as cli:
            with self.assertRaises(RuntimeError):
                adapter.deployment({"action":"preview","name":"fixture","image":NEW},{"fixture":{"approved_images":[]}})
            with self.assertRaises(RuntimeError):
                adapter.deployment({"action":"preview","name":"other","image":NEW},{})
            cli.assert_not_called()
    def test_apply_retains_original_and_configuration(self):
        new={**OLD_STATE,"Id":"new-id","Config":{**OLD_STATE["Config"],"Image":NEW}}
        policy={"fixture":{"approved_images":[NEW]}}
        rev=adapter.deployment_revision(OLD_STATE,"fixture",NEW,policy["fixture"])
        with patch.object(adapter,"inspect",side_effect=[OLD_STATE,OLD_STATE,new]),patch.object(adapter,"cli") as cli,patch.object(adapter,"create",return_value="new-id") as create:
            result=adapter.deployment({"action":"apply","name":"fixture","image":NEW,"revision":rev},policy)
            self.assertEqual(result["status"],"deployed")
            self.assertEqual(create.call_args.args[1]["Env"],OLD_STATE["Config"]["Env"])
            self.assertEqual(create.call_args.args[1]["Labels"],OLD_STATE["Config"]["Labels"])
            self.assertIn(unittest.mock.call("rename","fixture","fixture-before-old-id"),cli.call_args_list)
            self.assertIn(unittest.mock.call("rm","fixture-before-old-id"),cli.call_args_list)
            self.assertEqual(result["previousImage"],OLD)
    def test_repository_policy_and_exact_preview(self):
        policy={"fixture":{"approved_repository":"registry.test/fixture"}}
        other="registry.test/fixture@sha256:"+"c"*64
        with patch.object(adapter,"inspect",return_value=OLD_STATE),patch.object(adapter,"cli") as cli:
            first=adapter.deployment({"action":"preview","name":"fixture","image":NEW},policy)
            second=adapter.deployment({"action":"preview","name":"fixture","image":other},policy)
            self.assertNotEqual(first["revision"],second["revision"])
            for image in ("registry.test/fixture:latest","registry.test/fixture:latest@sha256:"+"b"*64,"registry.test/fixture-other@sha256:"+"b"*64):
                with self.assertRaises(RuntimeError):
                    adapter.deployment({"action":"preview","name":"fixture","image":image},policy)
            with self.assertRaises(RuntimeError):
                adapter.deployment({"action":"apply","name":"fixture","image":other,"revision":first["revision"]},policy)
            with self.assertRaises(RuntimeError):
                adapter.deployment({"action":"apply","name":"fixture","image":NEW,"revision":first["revision"]},{"fixture":{"approved_repository":"registry.test/fixture","after":"/changed-hook"}})
            with self.assertRaises(RuntimeError):
                adapter.deployment({"action":"preview","name":"fixture","image":NEW},{"fixture":{"approved_repository":"registry.test/fixture","approved_images":[NEW]}})
            cli.assert_not_called()
    def test_port_tag_split(self):
        self.assertEqual(adapter.image_fields("registry.test:5000/fixture:tag"),{"repository":"registry.test:5000/fixture","tag":"tag","digest":None})
if __name__=="__main__": unittest.main()
