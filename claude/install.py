"""Install Claude Code as a memory client sharing the Codex v2 memory home.

Python 3.11+ required. Claude Code reads and writes the same notes directory as
Codex and Antigravity, and uses the same SessionStart/Stop sync script.
"""

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import time
from copy import deepcopy
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "codex"))

import guidance  # noqa: E402
import recall  # noqa: E402
from recall import atomic  # noqa: E402

EVENTS = ("SessionStart", "Stop")
HOOK_TIMEOUT = 30


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else {}


def write_json(path, data):
    atomic(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def hook_command(home):
    paths = [Path(sys.executable).as_posix(), (home / "recall/recall.py").as_posix()]
    return (
        (subprocess.list2cmdline(paths) if os.name == "nt" else shlex.join(paths))
        + " --hook"
    )


def memory_dirs(home):
    root = home / "memories_v2"
    return {
        "notes": root / "extensions/ad_hoc/notes",
        "summary": root / "memory_summary.md",
        "rollouts": root / "rollout_summaries",
        "pending": home / "recall/pending.md",
        "library": home / "recall-library",
    }


def rule_path(path):
    """Claude Code absolute-path permission syntax uses a leading //."""
    return "//" + path.as_posix().lstrip("/")


def memory_permissions(home):
    dirs = memory_dirs(home)
    rules = [
        f"Read({rule_path(dirs['pending'])})",
        f"Read({rule_path(dirs['summary'])})",
        f"Read({rule_path(dirs['rollouts'])}/**)",
        f"Read({rule_path(dirs['notes'])}/**)",
        f"Read({rule_path(dirs['library'])}/**)",
        # Claude Code gates the Write tool with Edit permission in the tested version.
        f"Edit({rule_path(dirs['notes'])}/**)",
    ]
    directories = [str(dirs["notes"]), str(dirs["library"])]
    return rules, directories


def merge_hooks(settings, command):
    """Replace stale memory hooks and add ours on SessionStart and Stop."""
    hooks = settings.get("hooks")
    if hooks is None:
        hooks = settings["hooks"] = {}
    if not isinstance(hooks, dict):
        raise ValueError("settings.json: 'hooks' is not an object")
    for event in EVENTS:
        groups = hooks.get(event, [])
        if not isinstance(groups, list):
            raise ValueError(f"settings.json: 'hooks.{event}' is not a list")
        kept = []
        for group in groups:
            if not isinstance(group, dict):
                raise ValueError(f"settings.json: 'hooks.{event}' has a non-object group")
            inner = group.get("hooks", [])
            if not isinstance(inner, list):
                raise ValueError(
                    f"settings.json: 'hooks.{event}' group has a non-list hooks"
                )
            rest = [
                item
                for item in inner
                if not (
                    isinstance(item, dict)
                    and any(
                        name in str(item.get("command", ""))
                        for name in ("memsync.py", "recall.py")
                    )
                )
            ]
            if rest:
                kept.append({**group, "hooks": rest})
        kept.append(
            {"hooks": [{"type": "command", "command": command, "timeout": HOOK_TIMEOUT}]}
        )
        hooks[event] = kept
    return settings


def merge_permissions(settings, home):
    """Grant file-tool access to shared memory only, never to recall/token."""
    perms = settings.get("permissions")
    if perms is None:
        perms = settings["permissions"] = {}
    if not isinstance(perms, dict):
        raise ValueError("settings.json: 'permissions' is not an object")
    allow = perms.get("allow")
    if allow is None:
        allow = perms["allow"] = []
    if not isinstance(allow, list):
        raise ValueError("settings.json: 'permissions.allow' is not a list")
    directories = perms.get("additionalDirectories")
    if directories is None:
        directories = perms["additionalDirectories"] = []
    if not isinstance(directories, list):
        raise ValueError(
            "settings.json: 'permissions.additionalDirectories' is not a list"
        )
    rules, dirs = memory_permissions(home)
    for rule in rules:
        if rule not in allow:
            allow.append(rule)
    for directory in dirs:
        if directory not in directories:
            directories.append(directory)
    return settings


def load_settings(path):
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError(f"{path}: settings must be a JSON object")
    return data


def save_settings(path, settings):
    text = json.dumps(settings, indent=2, ensure_ascii=False) + "\n"
    if path.exists() and path.read_text(encoding="utf-8-sig") == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        backup = path.with_name(
            path.name + ".recall-bak-" + time.strftime("%Y%m%d-%H%M%S")
        )
        shutil.copy2(path, backup)
    atomic(path, text)
    if os.name == "posix":
        os.chmod(path, 0o600)
    return True


def configure_claude(claude_home, settings, home, command, rules=""):
    """Apply hooks, permissions and guidance to a settings dict in place."""
    settings = merge_hooks(deepcopy(settings), command)
    settings = merge_permissions(settings, home)
    guidance_path = claude_home / "CLAUDE.md"
    previous = (
        guidance_path.read_text(encoding="utf-8-sig") if guidance_path.exists() else ""
    )
    instructions = guidance.block(home, rules, summary=True)
    return settings, guidance_path, guidance.merge(previous, instructions)


def install(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", help="shared HTTPS sync endpoint")
    parser.add_argument("--token-file", type=Path, help="file holding the bearer token")
    parser.add_argument(
        "--home", type=Path, help="shared memory home (default $CODEX_HOME or ~/.codex)"
    )
    parser.add_argument(
        "--claude-home",
        type=Path,
        help="Claude Code config dir (default $CLAUDE_CONFIG_DIR or ~/.claude)",
    )
    parser.add_argument("--rules", type=Path, help="stable local rules for guidance")
    parser.add_argument("--skip-sync", action="store_true", help="skip the first exchange")
    args = parser.parse_args(argv)

    home = (
        args.home
        or Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    ).expanduser().resolve()
    claude_home = (
        args.claude_home
        or Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    ).expanduser().resolve()
    base = home / "recall"
    notes = home / "memories_v2/extensions/ad_hoc/notes"
    notes.mkdir(parents=True, exist_ok=True)
    (home / "recall-library").mkdir(parents=True, exist_ok=True)

    old = read_json(base / "sync.json")
    if args.token_file:
        token = args.token_file.read_text(encoding="utf-8-sig").strip()
    else:
        token_path = base / "token"
        token = (
            token_path.read_text(encoding="utf-8-sig").strip()
            if token_path.exists()
            else ""
        )
    url = (args.url or old.get("url") or "").strip()
    if not token or not url.startswith("https://"):
        parser.error(
            "provide --url and --token-file, or run where the shared home already has them"
        )

    settings_path = claude_home / "settings.json"
    settings = load_settings(settings_path)
    rules = args.rules.read_text(encoding="utf8") if args.rules else ""
    command = hook_command(home)
    new_settings, guidance_path, claude_md = configure_claude(
        claude_home, settings, home, command, rules
    )

    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    atomic(base / "token", token)
    since = old.get("since", int(time.time()))
    write_json(base / "sync.json", {"home": str(home), "url": url, "since": since})
    atomic(base / "recall.py", Path(recall.__file__).read_text(encoding="utf8"))
    recall.BASE = base

    changed = save_settings(settings_path, new_settings)
    atomic(guidance_path, claude_md)
    print(
        f"claude memory client: hooks and permissions in {settings_path}"
        + (" (updated)" if changed else "")
    )
    print(f"guidance in {guidance_path}")
    if not args.skip_sync:
        print("reference files", recall.library(home))
        print(recall.exchange(home, since))


if __name__ == "__main__":
    install()
