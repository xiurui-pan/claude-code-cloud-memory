import sqlite3
import tempfile
import tomllib
import unittest
from pathlib import Path

import recall
from install import config


class Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.a, self.b = [Path(tmp.name) / d for d in ("a", "b")]
        self.cloud = {}
        self.sync(self.a)
        self.sync(self.b)

    def api(self, path, data=None):
        if data is None:
            return {"files": list(self.cloud.values())}
        results = []
        for f in data["files"]:
            self.cloud[f["path"]] = f
            results.append({"sha": recall.digest(f["content"]), "status": "written"})
        return {"results": results}

    def sync(self, home):
        return recall.exchange(home, 10, self.api)

    def notes(self, home):
        return home / "memories_v2/extensions/ad_hoc/notes"

    def test_two_devices(self):
        for home, text in ((self.a, "周五"), (self.b, "周二")):
            (self.notes(home) / "same.md").write_text(text, encoding="utf8")
        self.sync(self.a)
        self.sync(self.b)
        self.sync(self.a)
        for home in self.a, self.b:
            self.assertEqual(self.sync(home), {"sent": 0, "received": 0, "records": 2})
            self.assertEqual(
                {p.read_text(encoding="utf8") for p in self.notes(home).glob("*.md")},
                {"周五", "周二"},
            )

    def test_background(self):
        c = sqlite3.connect(self.a / "memories_v2_1.sqlite")
        c.execute(
            "create table stage1_outputs(thread_id,source_updated_at,raw_memory,rollout_summary)"
        )
        c.executemany(
            "insert into stage1_outputs values (?,?,?,?)",
            [("one", 1, "old", "transcript"), ("two", 11, "learned", "transcript")],
        )
        c.commit()
        c.close()
        self.assertEqual(self.sync(self.a)["sent"], 1)
        self.assertEqual(self.sync(self.b)["received"], 1)
        self.assertEqual(self.sync(self.b)["sent"], 0)
        text = next(self.notes(self.b).glob("auto-*")).read_text()
        self.assertIn("learned", text)
        self.assertNotIn("transcript", text)
        self.assertNotIn("old", text)

    def test_bad_record(self):
        self.cloud["bad"] = {"path": recall.PREFIX + "../bad.md", "content": "bad"}
        with self.assertRaises(ValueError):
            self.sync(self.a)

    def test_config(self):
        text = '[features]\nmemories = false\n[other]\nx = 1\n[sandbox_workspace_write]\nwritable_roots = ["test"]\n'
        once = config(text, self.notes(self.a))
        self.assertEqual(once, config(once, self.notes(self.a)))
        obj = tomllib.loads(once)
        self.assertEqual(obj["other"]["x"], 1)
        self.assertEqual(obj["memories"]["version"], "v2")
        self.assertIn("test", obj["sandbox_workspace_write"]["writable_roots"])

    def test_stop_only_sends_new_records(self):
        def offline(*args):
            self.fail("idle stop made a network request")

        self.assertEqual(recall.exchange(self.a, 10, offline, flush=True)["sent"], 0)
        (self.notes(self.a) / "new.md").write_text("decision")
        self.assertEqual(recall.exchange(self.a, 10, self.api, flush=True)["sent"], 1)
        self.assertEqual(recall.exchange(self.a, 10, offline, flush=True)["sent"], 0)
        self.assertEqual(self.sync(self.b)["received"], 1)

    def test_index_before_and_after_consolidation(self):
        import subprocess

        root = self.a / "memories_v2"
        index = self.a / "recall/pending.md"
        note = self.notes(self.a) / "scope.md"
        note.write_text("old", encoding="utf8")
        self.sync(self.a)
        self.assertIn("old", index.read_text())

        def git(*args):
            subprocess.run(["git", "-C", str(root), *args], check=True)

        git("init", "-q")
        git("add", ".")
        git(
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.org",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "baseline",
        )
        self.sync(self.a)
        self.assertNotIn("scope.md", index.read_text())
        note.write_text("revised", encoding="utf8")
        (self.notes(self.a) / "other.md").write_text("new")

        def offline(*args):
            raise OSError()

        with self.assertRaises(OSError):
            recall.exchange(self.a, 10, offline)
        self.assertIn("revised", index.read_text())
        self.assertIn("other.md", index.read_text())

    def test_hook_claim(self):
        import os
        import time

        lock = self.a / "hook.lock"
        self.assertTrue(recall.claim(self.a))
        self.assertFalse(recall.claim(self.a))
        old = time.time() - 3600
        os.utime(lock, (old, old))
        self.assertTrue(recall.claim(self.a))

    def test_upgrade_rules(self):
        from install import configure_guidance, read_json

        agy = self.b
        ap = self.a / "AGENTS.md"
        ap.write_text("keep me\n<!-- recall-v2 -->old policy<!-- /recall-v2 -->")
        for _ in range(2):
            configure_guidance(self.a, [agy], "stable policy")
        self.assertIn("keep me", ap.read_text())
        self.assertNotIn("old policy", ap.read_text())
        plugin = (agy / "config/plugins/recall/rules/AGENTS.md").read_text()
        self.assertIn("pending.md", plugin)
        self.assertNotIn("ls-files", plugin)
        perms = read_json(agy / "antigravity-cli/settings.json")["permissions"]["allow"]
        self.assertEqual(perms.count(f"read_file({self.a / 'recall/pending.md'})"), 1)
        self.assertFalse(any(p.startswith("command(") for p in perms))
