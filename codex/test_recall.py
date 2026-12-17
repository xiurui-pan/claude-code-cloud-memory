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
