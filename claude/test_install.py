import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import install


class Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / "codex-home"
        self.claude = self.root / "claude-home"
        (self.home / "recall").mkdir(parents=True)
        (self.home / "memories_v2/extensions/ad_hoc/notes").mkdir(parents=True)
        (self.home / "recall-library").mkdir(parents=True)
        self.claude.mkdir(parents=True)

    def test_memory_permissions(self):
        rules, dirs = install.memory_permissions(self.home)
        pending = "//" + (self.home / "recall/pending.md").as_posix().lstrip("/")
        notes = "//" + (
            self.home / "memories_v2/extensions/ad_hoc/notes"
        ).as_posix().lstrip("/")
        self.assertIn(f"Read({pending})", rules)
        self.assertIn(f"Read({notes}/**)", rules)
        self.assertIn(f"Edit({notes}/**)", rules)
        self.assertNotIn(
            "Read(" + "//" + (self.home / "recall").as_posix().lstrip("/") + "/**)",
            rules,
        )
        self.assertIn(
            str(self.home / "memories_v2/extensions/ad_hoc/notes"), dirs
        )
        self.assertIn(str(self.home / "recall-library"), dirs)

    def test_merge_hooks_preserves_other_events(self):
        settings = {
            "hooks": {
                "SessionStart": [
                    {"hooks": [{"type": "command", "command": "python old/memsync.py"}]}
                ],
                "PreToolUse": [
                    {
                        "matcher": "Bash",
                        "hooks": [{"type": "command", "command": "keep me"}],
                    }
                ],
            }
        }
        once = install.merge_hooks(
            json.loads(json.dumps(settings)), "python /h/recall.py --hook"
        )
        self.assertEqual(len(once["hooks"]["SessionStart"]), 1)
        self.assertIn("recall.py", once["hooks"]["SessionStart"][0]["hooks"][0]["command"])
        self.assertEqual(once["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "keep me")
        self.assertIn("Stop", once["hooks"])
        twice = install.merge_hooks(once, "python /h/recall.py --hook")
        self.assertEqual(once, twice)

    def test_merge_permissions_is_idempotent_and_keeps_existing(self):
        settings = {
            "permissions": {
                "allow": ["Bash(git status)"],
                "additionalDirectories": ["/existing"],
                "deny": ["Read(//secret/**)"],
            }
        }
        once = install.merge_permissions(settings, self.home)
        twice = install.merge_permissions(json.loads(json.dumps(once)), self.home)
        self.assertEqual(once, twice)
        self.assertIn("Bash(git status)", once["permissions"]["allow"])
        self.assertIn("/existing", once["permissions"]["additionalDirectories"])
        self.assertEqual(once["permissions"]["deny"], ["Read(//secret/**)"])
        pending = "//" + (self.home / "recall/pending.md").as_posix().lstrip("/")
        self.assertIn(f"Read({pending})", once["permissions"]["allow"])

    def test_configure_claude_updates_settings_and_guidance(self):
        settings = {
            "env": {"ANTHROPIC_BASE_URL": "https://example.invalid"},
            "model": "example-model",
            "autoMemoryEnabled": False,
            "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "keep"}]}]},
        }
        path = self.claude / "CLAUDE.md"
        path.write_text("user line\n<!-- recall-v2 -->old policy<!-- /recall-v2 -->\n")
        merged, guidance_path, claude_md = install.configure_claude(
            self.claude, settings, self.home, "python /h/recall.py --hook", "rules"
        )
        self.assertEqual(guidance_path, path)
        self.assertEqual(merged["env"], settings["env"])
        self.assertEqual(merged["model"], settings["model"])
        self.assertFalse(merged["autoMemoryEnabled"])
        self.assertIn("keep", merged["hooks"]["Stop"][0]["hooks"][0]["command"])
        self.assertIn("user line", claude_md)
        self.assertNotIn("old policy", claude_md)
        self.assertIn("rules", claude_md)
        self.assertIn("memory_summary.md", claude_md)
        self.assertIn("pending.md", claude_md)
        self.assertIn("notes", claude_md)

    def test_install_end_to_end(self):
        (self.home / "recall/token").write_text("secret-token\n")
        (self.home / "recall/sync.json").write_text(
            json.dumps(
                {
                    "home": str(self.home),
                    "url": "https://memory.example.invalid",
                    "since": 123,
                }
            )
        )
        (self.claude / "settings.json").write_text(
            json.dumps(
                {
                    "env": {"ANTHROPIC_BASE_URL": "https://relay.invalid"},
                    "model": "example-model",
                }
            )
        )
        rules = self.root / "rules.md"
        rules.write_text("- stable rule\n")
        with mock.patch.object(install.recall, "library", return_value=2) as lib, mock.patch.object(
            install.recall, "exchange", return_value={"received": 0, "sent": 0, "records": 2}
        ) as ex:
            install.install(
                [
                    "--home",
                    str(self.home),
                    "--claude-home",
                    str(self.claude),
                    "--rules",
                    str(rules),
                ]
            )
        lib.assert_called_once_with(self.home)
        ex.assert_called_once_with(self.home, 123)
        settings = json.loads((self.claude / "settings.json").read_text())
        self.assertEqual(settings["env"], {"ANTHROPIC_BASE_URL": "https://relay.invalid"})
        self.assertEqual(settings["model"], "example-model")
        self.assertEqual(len(settings["hooks"]["SessionStart"]), 1)
        self.assertEqual(len(settings["hooks"]["Stop"]), 1)
        command = settings["hooks"]["SessionStart"][0]["hooks"][0]["command"]
        self.assertIn("--hook", command)
        self.assertIn("recall.py", command)
        text = (self.claude / "CLAUDE.md").read_text()
        self.assertIn("stable rule", text)
        self.assertIn("memory_summary.md", text)
        self.assertTrue((self.home / "recall/recall.py").exists())
        self.assertEqual((self.home / "recall/sync.json").read_text().find('"since": 123') > 0, True)


if __name__ == "__main__":
    unittest.main()
