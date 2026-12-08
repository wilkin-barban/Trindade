#!/usr/bin/env python3
"""Pure and CLI-validation tests; no real Docker daemon."""
import contextlib
import fcntl
import os
import tempfile
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("retention", Path(__file__).with_name("report-retention-pairs.py"))
REPORT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(REPORT)


def image(n):
    return "sha256:" + str(n) * 64


def rows(api=1, web=2, health="healthy", overlay=True):
    return "\n".join("\t".join(("/trindade-"+s+"-1", str(i)*64, image(i),
                               "trindade", s, "running", health,
                               "base.yml,edge.yml" if overlay else "base.yml"))
                     for s, i in (("api", api), ("web", web)))


def history(entries):
    return "\n".join("\t".join((f"trindade-{s}", t, image(i))) for t, a, w in entries
                     for s, i in (("api", a), ("web", w)) if i is not None)


class Pairs(unittest.TestCase):
    def test_keeps_distinct_pairs_not_latest_or_duplicate_names(self):
        cur = REPORT.current(rows())
        refs = REPORT.tags(history([
            ("latest", 1, 2), ("20261208T180000Z", 1, 2), ("20261208T170000Z", 3, 4),
            ("20261208T160000Z", 3, 4), ("20261208T150000Z", 5, None),
            ("20261208T140000Z", 5, 6), ("20261208T130000Z", 7, 8), ("20261208T120000Z", 8, 9),
            ("sentinel-external", 3, 4), ("20260230T120000Z", 5, 6),
        ]))
        r = REPORT.build_report(cur, refs)
        self.assertEqual(r["current_pair_dated_tags"], ["20261208T180000Z"])
        self.assertEqual([p["utc_tag"] for p in r["previous_observed_pairs"]],
                         ["20261208T170000Z", "20261208T140000Z", "20261208T130000Z"])
        self.assertEqual(r["incomplete_dated_tags"], ["20261208T150000Z"])
        self.assertEqual(r["older_pairs_for_review_only"][0]["utc_tag"], "20261208T120000Z")
        self.assertIn("trindade-api:sentinel-external", r["non_policy_tags_preserved"])
        self.assertFalse(r["rollback_rehearsal_verified"])
        self.assertFalse(r["deletion_enabled"])

    def test_stops_on_wrong_project(self):
        with self.assertRaises(ValueError):
            REPORT.current(rows().replace("trindade", "wrong", 1))

    def test_stops_on_incomplete_or_unhealthy_pair(self):
        for data in (rows().splitlines()[0], rows(health="unhealthy")):
            with self.assertRaises(ValueError):
                REPORT.current(data)

    def test_stops_on_mismatched_compose_files(self):
        with self.assertRaises(ValueError):
            REPORT.current(rows().replace("base.yml,edge.yml", "base.yml", 1))

    def test_stops_on_conflicting_image_reference(self):
        r = "trindade-api\tlatest\t"
        with self.assertRaises(ValueError):
            REPORT.tags(r + image(1) + "\n" + r + image(2))

    def cli(self, responses):
        with patch.object(REPORT, "docker", side_effect=responses) as docker, \
             patch.object(REPORT.sys, "argv", ["report-retention-pairs.py"]), \
             contextlib.redirect_stdout(io.StringIO()) as out, \
             contextlib.redirect_stderr(io.StringIO()):
            status = REPORT.main()
        return status, out.getvalue(), docker.call_args_list

    def test_drift_does_not_publish_partial_report(self):
        for responses in ([rows(), "", rows(3, 2)],
                          [rows(), "", rows(), history([("latest", 1, 2)])]):
            status, out, _ = self.cli(responses)
            self.assertEqual(status, 1)
            self.assertEqual(out, "")

    def test_command_timeout_does_not_publish_report(self):
        status, out, _ = self.cli([subprocess.TimeoutExpired("docker", 1)])
        self.assertEqual((status, out), (1, ""))

    def test_only_read_only_docker_commands_and_no_apply_cli(self):
        status, out, calls = self.cli([rows(), "", rows(), ""])
        self.assertEqual(status, 0)
        self.assertFalse(json.loads(out)["deletion_enabled"])
        self.assertEqual([c.args[0] for c in calls], ["inspect", "image", "inspect", "image"])
        self.assertTrue(all(c.args[1] == "ls" for c in calls if c.args[0] == "image"))
        with patch.object(REPORT.sys, "argv", ["report", "--apply"]), \
             contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as e:
            REPORT.main()
        self.assertEqual(e.exception.code, 2)


class DeployTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.addCleanup(self.work.cleanup)
        self.root = Path(self.work.name)
        self.log = self.root / "log"
        self.state = self.root / "state"
        self.state.write_text(json.dumps({"deployed": False, "tags": []}))
        self.scripts = Path(__file__).resolve().parent
        fake = self.root / "docker"
        fake.write_text("""#!/usr/bin/env python3
import os,sys,json,pathlib
a=sys.argv[1:]
p=pathlib.Path(os.environ["MOCK_STATE"]); d=json.loads(p.read_text())
with open(os.environ["MOCK_LOG"],"a") as f: f.write(json.dumps(a)+"\\n")
def img(n):return "sha256:"+str(n)*64
if a[0]=="ps":print("owned")
elif a[0]=="inspect":
    print(os.environ["AFTER_ROWS"] if d["deployed"] else os.environ["BEFORE_ROWS"])
elif a[:2]==["image","ls"]:
    if "--filter" in a:
        ref=a[-1].split("=",1)[1]
        print("\\n".join(row[1] for row in d["tags"] if row[0]==ref))
    else:
        print("trindade-api\\tlatest\\t"+img(5 if d["deployed"] else 1))
        print("trindade-web\\tlatest\\t"+img(6 if d["deployed"] else 2))
        for ref,the_id in d["tags"]:
            repo,tag=ref.split(":");print(repo+"\\t"+tag+"\\t"+the_id)
elif a[0]=="compose":
    assert "--wait" in a and "up" in a and a[a.index("--project-name")+1]=="trindade"
    if os.environ.get("MOCK_COMPOSE_FAIL"):sys.exit(30)
    d["deployed"]=True;p.write_text(json.dumps(d))
elif a[:2]==["image","tag"]:
    d["tags"].append([a[3],a[2]]);p.write_text(json.dumps(d))
elif a[:2]==["image","inspect"]:
    print(next(the_id for ref,the_id in d["tags"] if ref==a[-1]))
else:sys.exit(97)
""")
        fake.chmod(0o700)
        self.env = dict(os.environ, PATH=f"{self.root}:{os.environ['PATH']}",
                        TRINDADE_RETENTION_STATE_DIR=str(self.root/"lock"),
                        TRINDADE_DRY_RUN="0", COMPOSE_PROJECT_NAME="trindade",
                        MOCK_LOG=str(self.log), MOCK_STATE=str(self.state),
                        BEFORE_ROWS=rows(), AFTER_ROWS=rows(5, 6))
    def run_script(self, name, *args, extra=None):
        return subprocess.run(["bash", str(self.scripts/name), *args],
                              env=dict(self.env, **(extra or {})),
                              capture_output=True, text=True, timeout=15)
    def calls(self):
        return [json.loads(l) for l in self.log.read_text().splitlines()] if self.log.exists() else []

    def test_deploy_saves_current_pair_then_verifies_new_pair_and_never_prunes(self):
        r=self.run_script("deploy.sh","api","web")
        self.assertEqual(r.returncode,0,r.stderr)
        a=self.calls()
        up=next(i for i,x in enumerate(a) if x[0]=="compose")
        tags=[(i,x[2],x[3]) for i,x in enumerate(a) if x[:2]==["image","tag"]]
        self.assertEqual([n for _,n,_ in tags],[image(1),image(2),image(5),image(6)])
        self.assertLess(tags[1][0],up)
        self.assertLess(up,tags[2][0])
        self.assertEqual(tags[0][2].split(":")[1],tags[1][2].split(":")[1])
        self.assertEqual(tags[2][2].split(":")[1],tags[3][2].split(":")[1])
        self.assertIn('"phase": "after"',r.stdout)
        self.assertFalse(any("prune" in x or x[:2]==["image","rm"] for x in a))

    def test_failed_deploy_does_not_tag_an_unhealthy_new_pair(self):
        r=self.run_script("deploy.sh","api",extra={"MOCK_COMPOSE_FAIL":"1"})
        self.assertNotEqual(r.returncode,0)
        self.assertEqual([x[2] for x in self.calls() if x[:2]==["image","tag"]],[image(1),image(2)])

    def test_dry_run_and_refused_apply_never_call_docker(self):
        r=self.run_script("deploy.sh",extra={"TRINDADE_DRY_RUN":"1"})
        self.assertEqual(r.returncode,0,r.stderr)
        for args in [("--apply",),("--cache-age","168h")]:
            self.assertNotEqual(self.run_script("prune-disk.sh",*args).returncode,0)
        self.assertEqual(self.calls(),[])

    def test_contending_lock_keeps_docker_untouched(self):
        lock=self.root/"lock";lock.mkdir(mode=0o700)
        with (lock/"deploy.lock").open("a") as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            self.assertNotEqual(self.run_script("deploy.sh").returncode,0)
        self.assertEqual(self.calls(),[])


if __name__ == "__main__":
    unittest.main()
