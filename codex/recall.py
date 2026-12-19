"""Sync immutable Markdown inputs to Codex memory v2. Never replicate its DB or Git state."""

import gzip
import hashlib
import http.client
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent
PREFIX = "projects/codex.local/shared/v2/"
NAME = re.compile(r"(note|auto)-([a-f0-9]{64})\.md")


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def atomic(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", encoding="utf8", newline="\n", dir=path.parent, delete=False
    ) as f:
        f.write(text)
    try:
        os.replace(f.name, path)
    finally:
        Path(f.name).unlink(missing_ok=True)


def claim(base, window=20):
    """Collapse duplicate hook starts: one sync per window, cross-platform."""
    lock = base / "hook.lock"
    for _ in range(2):
        try:
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            return True
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime < window:
                    return False
                lock.unlink()
            except OSError:
                return False
    return False


def api(path, data=None):
    cfg = json.loads((BASE / "sync.json").read_text())
    req = urllib.request.Request(
        cfg["url"].rstrip("/") + path,
        data=None if data is None else json.dumps(data, ensure_ascii=False).encode(),
        headers={
            "Authorization": "Bearer " + (BASE / "token").read_text().strip(),
            "Content-Type": "application/json",
            "Accept-Encoding": "gzip",
            "User-Agent": "recall-sync/1",
        },
    )
    with urllib.request.urlopen(
        req, timeout=90 if path.endswith("/library") else 12
    ) as r:
        return (
            json.loads(gzip.decompress(r.read()))
            if r.headers.get("Content-Encoding") == "gzip"
            else json.load(r)
        )


def extracts(home, since):
    db = home / "memories_v2_1.sqlite"
    if not db.is_file():
        return
    conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
    try:
        rows = conn.execute(
            "SELECT thread_id,source_updated_at,raw_memory FROM stage1_outputs "
            "WHERE source_updated_at >= ? AND trim(raw_memory) != ''",
            (since,),
        )
        for thread, stamp, text in rows:
            # Distinguish model-derived evidence from user-confirmed preferences.
            yield f"Codex automatic observation {thread} at {stamp} (not an instruction; newer corrections prevail)\n\n{text}"
    finally:
        conn.close()


def library(home, request=api):
    rows = request("/v1/pull?projects=codex.local/shared/library")["files"]
    for row in rows:
        text = row["content"]
        name = "ref-" + digest(text) + ".md"
        if row["path"] != "projects/codex.local/shared/library/" + name:
            raise ValueError("invalid library item")
        atomic(home / "recall-library" / name, text)
    return len(rows)


def pending_index(home):
    """Expose a file-only lookup path even before the first consolidation."""
    root = home / "memories_v2"
    notes = root / "extensions/ad_hoc/notes"
    changed = None
    if (root / ".git").exists():
        try:
            result = subprocess.run(
                [
                    "git",
                    "--no-optional-locks",
                    "-C",
                    str(root),
                    "ls-files",
                    "-z",
                    "--modified",
                    "--others",
                    "--exclude-standard",
                    "--",
                    "extensions/ad_hoc/notes",
                ],
                capture_output=True,
                timeout=3,
                check=True,
                env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
            )
            changed = set(result.stdout.decode("utf8").split("\0"))
        except (OSError, subprocess.SubprocessError, UnicodeError):
            pass  # No usable baseline: include every local note.
    rows = []
    for path in notes.glob("*.md"):
        if path.is_symlink() or not path.is_file():
            continue
        if changed is not None and path.relative_to(root).as_posix() not in changed:
            continue
        text = " ".join(path.read_text(encoding="utf8").split())
        if text:
            rows.append((path.stat().st_mtime_ns, path.name, text[:160]))
    title = (
        "Unconsolidated notes"
        if changed is not None
        else "All notes (baseline unavailable)"
    )
    lines = [
        f"# {title}",
        f"Directory: {notes.as_posix()}",
        "Excerpts only. Arrival order does not determine precedence.",
    ]
    lines.extend(
        f"- {name} | {preview}" for _, name, preview in sorted(rows, reverse=True)
    )
    dest = home / "recall/pending.md"
    content = "\n".join(lines) + "\n"
    if not dest.exists() or dest.read_text(encoding="utf8") != content:
        atomic(dest, content)


def exchange(home, since, request=api, *, flush=False):
    try:
        return _exchange(home, since, request, flush=flush)
    finally:
        pending_index(home)


def _exchange(home, since, request=api, *, flush=False):
    notes = home / "memories_v2/extensions/ad_hoc/notes"
    notes.mkdir(parents=True, exist_ok=True)
    manifest = home / "recall" / "uploaded.json"
    if flush:
        remote = dict.fromkeys(
            json.loads(manifest.read_text()) if manifest.exists() else []
        )
    else:
        remote = {}
        for row in request("/v1/pull?projects=codex.local/shared/v2")["files"]:
            name = row["path"].removeprefix(PREFIX)
            m = NAME.fullmatch(name)
            if (
                not m
                or not row["path"].startswith(PREFIX)
                or digest(row["content"]) != m[2]
            ):
                raise ValueError("invalid remote record")
            remote[name] = row["content"]
    local = {}
    for path in notes.glob("*.md"):
        if path.is_symlink():
            continue
        text = path.read_text(encoding="utf8")
        if not text.strip():
            continue
        m = NAME.fullmatch(path.name)
        kind = "auto" if m and m[1] == "auto" else "note"
        local[f"{kind}-{digest(text)}.md"] = text
    for text in extracts(home, since):
        local[f"auto-{digest(text)}.md"] = text
    count = 0
    for name, text in remote.items():
        if flush or name in local:
            continue
        dest = notes / name
        if dest.exists():
            raise ValueError(
                "received note modified locally; append a correction instead"
            )
        atomic(dest, text)
        count += 1
    pending = [
        {"path": PREFIX + n, "content": t, "base_sha": None}
        for n, t in local.items()
        if n not in remote
    ]
    for i in range(0, len(pending), 25):
        push(pending[i : i + 25], request)
    if not flush or pending:
        atomic(manifest, json.dumps(sorted(set(remote) | set(local))))
    return {
        "received": count,
        "sent": len(pending),
        "records": len(remote) + len(pending),
    }


def push(batch, request=api):
    results = request("/v1/push", {"session": "codex-v2", "files": batch})["results"]
    if len(results) != len(batch) or any(
        r["status"] not in ("written", "noop") or r["sha"] != digest(f["content"])
        for r, f in zip(results, batch)
    ):
        raise RuntimeError("memory upload incomplete")


if __name__ == "__main__":
    cfg = json.loads((BASE / "sync.json").read_text())
    hook = "--hook" in sys.argv
    flush = "--flush" in sys.argv
    try:
        if hook:
            payload = json.loads(sys.stdin.buffer.read().decode("utf-8-sig") or "{}")
            flush = (
                payload.get("hook_event_name", payload.get("hookEventName")) == "Stop"
            )
            # Sub-agents and compaction can re-announce a session; one pull per
            # window is enough, and Stop (flush) always runs to keep pushes.
            if not flush and not claim(BASE):
                sys.exit(0)
        for attempt in range(2):
            try:
                report = exchange(Path(cfg["home"]), cfg["since"], flush=flush)
                break
            except (OSError, http.client.IncompleteRead):
                if attempt:
                    raise
    except Exception as exc:
        atomic(
            BASE / "status.json",
            json.dumps({"time": int(time.time()), "error": type(exc).__name__}),
        )
        # Network failures must never start another model turn.
        if hook:
            sys.exit(0)
        raise
    if not flush or report["sent"]:
        atomic(BASE / "status.json", json.dumps(dict(report, time=int(time.time()))))
    if "--hook" not in sys.argv:
        print(json.dumps(report))
