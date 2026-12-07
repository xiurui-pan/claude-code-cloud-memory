#!/usr/bin/env python3
"""List everything a memory server holds: all projects, their files, or a full export.

  python3 tools/memsync-ls.py                    # one line per project (needs GET /v1/projects)
  python3 tools/memsync-ls.py --files            # plus every file with its description
  python3 tools/memsync-ls.py --files -p github.com/owner/repo
  python3 tools/memsync-ls.py --export ./dump    # write all files under ./dump/<server path>
  python3 tools/memsync-ls.py --json             # the raw /v1/projects answer

Server URL: --url, else MEMSYNC_URL, else the `url` in the client config (<state>/config.json).
Token: MEMSYNC_TOKEN, else --token-file / MEMSYNC_TOKEN_FILE, else the config's token_file, else <state>/token.
<state> is the first of $MEMSYNC_STATE, ~/.claude/memsync, ~/.gemini/claude-memory that exists.
Behind a Cloudflare Access network secret the token is injected by the proxy and none is needed.
The token is never printed. Python 3.8+, standard library only.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

CHUNK = 40  # /v1/pull accepts at most 50 projects per request


def state_dir():
    for cand in (os.environ.get("MEMSYNC_STATE"), "~/.claude/memsync", "~/.gemini/claude-memory"):
        if cand and Path(cand).expanduser().is_dir():
            return Path(cand).expanduser()
    return Path("~/.claude/memsync").expanduser()


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def resolve_settings(args):
    root = state_dir()
    cfg = read_json(root / "config.json")
    url = (args.url or os.environ.get("MEMSYNC_URL") or cfg.get("url") or "").strip().rstrip("/")
    token = (os.environ.get("MEMSYNC_TOKEN") or "").strip()
    if not token:
        for cand in (args.token_file, os.environ.get("MEMSYNC_TOKEN_FILE"), cfg.get("token_file"), str(root / "token")):
            if cand and Path(cand).expanduser().is_file():
                token = Path(cand).expanduser().read_text(encoding="utf-8").strip()
                break
    return url, token.lstrip("﻿")


def get(url, path, token):
    req = urllib.request.Request(url + path, headers={"user-agent": "memsync-ls/1"})
    if token:
        req.add_header("authorization", "Bearer " + token)
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fail(msg):
    print("memsync-ls: " + msg, file=sys.stderr)
    sys.exit(1)


def fetch(url, path, token):
    try:
        return get(url, path, token)
    except urllib.error.HTTPError as e:
        if e.code == 401:
            fail("401 unauthorized: no token found, or it is wrong (MEMSYNC_TOKEN / --token-file)")
        if e.code == 404 and path.startswith("/v1/projects"):
            fail("404: this server has no GET /v1/projects yet. Deploy the current worker, or list projects in the admin UI.")
        fail(f"HTTP {e.code} for {path.split('?')[0]}")
    except (urllib.error.URLError, OSError, ValueError) as e:
        fail(f"cannot reach {url}: {getattr(e, 'reason', e)}")


def pull_projects(url, token, pids, with_global=True):
    files = []
    for i in range(0, max(len(pids), 1), CHUNK):
        part = pids[i:i + CHUNK]
        q = "global=1" if with_global and i == 0 else ""
        if part:
            q += ("&" if q else "") + "projects=" + ",".join(urllib.parse.quote(p, safe="/._-") for p in part)
        if not q:
            break
        files += fetch(url, "/v1/pull?" + q, token)["files"]
    return files


def describe(content):
    m = re.match(r"---\n(.*?)\n---", content, re.S)
    if m:
        for line in m.group(1).split("\n"):
            if line.startswith("description:"):
                return line.split(":", 1)[1].strip().strip('"')
    return ""


def when(ms):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ms / 1000)) if ms else "-"


def main():
    ap = argparse.ArgumentParser(description="List projects and files on a memory server.")
    ap.add_argument("--url")
    ap.add_argument("--token-file")
    ap.add_argument("-p", "--project", action="append", help="limit --files/--export to this project id (repeatable)")
    ap.add_argument("--files", action="store_true", help="list every file with its description")
    ap.add_argument("--export", metavar="DIR", help="write every file to DIR/<server path>")
    ap.add_argument("--json", action="store_true", help="print the raw /v1/projects answer")
    args = ap.parse_args()

    url, token = resolve_settings(args)
    if not url:
        fail("no server URL: pass --url, set MEMSYNC_URL, or install the client first")
    ov = fetch(url, "/v1/projects", token)
    if args.json:
        print(json.dumps(ov, ensure_ascii=False, indent=2))
        return
    projects = ov["projects"]
    if args.project:
        known = {p["pid"] for p in projects}
        missing = [p for p in args.project if p not in known]
        if missing:
            fail("unknown project id: " + ", ".join(missing))
        projects = [p for p in projects if p["pid"] in set(args.project)]

    width = max([len(p["pid"]) for p in projects] + [7])
    print(f"{'project':<{width}}  {'files':>5}  {'KiB':>7}  {'last change':<16}  repos")
    for p in projects:
        repos = ", ".join(p["repos"]) or "-"
        print(f"{p['pid']:<{width}}  {p['files']:>5}  {p['bytes'] / 1024:>7.1f}  {when(p['modified']):<16}  {repos}")
    g = ov["global"]
    print(f"{'(global CLAUDE.md)':<{width}}  {g['files']:>5}  {g['bytes'] / 1024:>7.1f}  {when(g['modified']):<16}")

    if not (args.files or args.export):
        return
    files = pull_projects(url, token, [p["pid"] for p in projects], with_global=not args.project)
    if args.files:
        for f in sorted(files, key=lambda x: x["path"]):
            if f["path"].endswith("/MEMORY.md"):
                continue
            print(f"\n{f['path']}  ({len(f['content'].encode('utf-8'))} B)")
            d = describe(f["content"])
            if d:
                print("  " + d)
    if args.export:
        out = Path(args.export).resolve()
        for f in files:
            dest = (out / f["path"]).resolve()
            if out != dest and out not in dest.parents:
                fail("refusing to write outside the export directory: " + f["path"])
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(f["content"], encoding="utf-8")
        print(f"\nexported {len(files)} file(s) to {out}")


if __name__ == "__main__":
    main()
