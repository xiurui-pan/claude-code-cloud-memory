# OpenAI Codex

The same server and memory work in OpenAI's Codex CLI (`codex`). On a machine that also runs local Claude Code, both share one local copy — `~/.claude/CLAUDE.md`, each project's `~/.claude/projects/<project>/memory/`, and `~/.claude/memsync/` — with no second replica. Python 3 standard library only; verified on `codex-cli 0.175.0`.

```bash
curl -fsS https://memory.example.com/client/memsync.py -o memsync.py
printf '%s' "$MEMORY_TOKEN" | python3 memsync.py install --client codex --url https://memory.example.com --token-stdin
```

If local Claude Code is already installed on the same machine, `--url` and `--token-stdin` are optional and reused from `~/.claude/memsync/`:

```bash
python3 ~/.claude/memsync/memsync.py install --client codex
```

Windows (PowerShell): `Invoke-WebRequest https://memory.example.com/client/memsync.py -OutFile memsync.py`, then `$env:MEMORY_TOKEN | python memsync.py install --client codex --url https://memory.example.com --token-stdin`.

## What install sets up

| | Where | Role |
|---|---|---|
| Hooks | `$CODEX_HOME/hooks.json` (`~/.codex/hooks.json` by default) | Merges `SessionStart` (`pull --client codex`, 30 s) and `Stop` (`push --client codex`, 30 s), keeps other hooks, saves `hooks.json.memsync-bak-<time>` first; never touches `~/.claude/settings.json` |
| Hook trust | `$CODEX_HOME/config.toml` (written by `codex app-server`) | Trusts only our two entries in `hooks.json` under `hooks.state`; `memsync.py` never hand-edits `config.toml` |
| Global memory | `~/.claude/CLAUDE.md` | Shared directly with local Claude Code |
| Project memory | `~/.claude/projects/<slug>/memory/` | Claude Code's native per-project memory directory, keyed by the workspace's git root |
| Config, token, state | `~/.claude/memsync/` | `memsync.py`, `config.json`, `token` (private), per-project `base.json` / `layout.json`, machine-wide `lock`, `sync.log` — shared with local Claude Code |

`CODEX_HOME` moves `~/.codex`; `CLAUDE_CONFIG_DIR` moves `~/.claude`; `MEMSYNC_STATE` moves `~/.claude/memsync`.

## How a conversation uses it

Codex does not read Claude Code's memory files natively, so the hooks supply them:

- **SessionStart** (once per session, before the first model call) pulls, then prints one JSON object with `hookSpecificOutput.additionalContext`: the full global memory body (with the path to `~/.claude/CLAUDE.md` and what belongs there), plus — when inside a git checkout with an `origin` — the project's `MEMORY.md` (first 200 lines), the rules for writing project memory, and Claude Code's "When to access memories" and "Before recommending from memory" sections. A closing note says the memory files sit outside the workspace on purpose and should be written directly (without it, Codex models tend to skip saves to paths outside the workspace even in full-access sessions). Codex injects this before the first model call, so fresh pulls take effect on turn 1.
- **Saving.** Codex edits `~/.claude/CLAUDE.md` and files in `~/.claude/projects/<slug>/memory/` with its file tools.
- **Stop** (after every reply) prints nothing and pushes changes. If a push fails, the error is stored and included in the next `SessionStart` context, and pending files are retried on the next sync.
- **Lint before every sync.** Same checks as Antigravity: a topic file without frontmatter gets one (name from the file name, description from its first line), a topic file missing from `MEMORY.md` gets an index line, and a disturbed header in `CLAUDE.md` is repaired. Nothing is deleted; fixes are logged as `lint:` in `sync.log`.

Merging, conflicts, first sync and offline behaviour are the same as for local Claude Code ([local.md](local.md)). A workspace that is not a git checkout with an `origin` gets only the global memory.

## Sharing with Claude Code on the same machine

Codex mode reuses local Claude Code's exact directories and state (`~/.claude/CLAUDE.md`, `~/.claude/projects/<slug>/memory/`, `~/.claude/memsync/projects/<key>/base.json`, and the machine-wide lock). A memory saved in Codex is already in Claude Code's native directory on disk and already tracked in `base.json`, so switching between Codex and Claude Code on the same machine triggers no second replica and no first-sync `.local.md` renames.

## Hook trust

Codex only runs hooks once they are trusted in `$CODEX_HOME/config.toml` under `[hooks.state."<key>"]`.

- `install --client codex` spawns `codex app-server` and trusts our hooks via its `hooks/list` and `config/batchWrite` RPCs (only hooks in our `hooks.json` whose command contains `memsync.py`).
- If `codex` is missing from `PATH` or the trust RPC fails, `install` still writes `hooks.json` and exits 0; open Codex and approve the hooks via `/hooks`, or rerun `install --client codex`.
- Codex keys trust entries by position in `hooks.json` (for example `<path>/hooks.json:session_start:0:0`). If you add or remove another hook ahead of ours in `hooks.json`, our hook's index changes and Codex treats it as untrusted; rerun `python3 ~/.claude/memsync/memsync.py install --client codex` (or approve in `/hooks`) to re-trust.

## Sandbox

Codex's default `workspace-write` sandbox blocks writes outside the current workspace, so Codex cannot edit `~/.claude/CLAUDE.md` or `~/.claude/projects/<slug>/memory/` under that mode (reading memory injected by `SessionStart` still works).

- Full-access sessions (such as `--dangerously-bypass-approvals-and-sandbox`) can write memory files directly.
- Under `workspace-write`, add the memory paths to `writable_roots` under `[sandbox_workspace_write]` in `$CODEX_HOME/config.toml`, for example:

  ```toml
  [sandbox_workspace_write]
  writable_roots = ["/home/<user>/.claude"]
  ```

## Check and remove

- `python3 ~/.claude/memsync/memsync.py where [dir] --client codex` prints the project, memory directory, state directory, and `hooks_file`.
- `python3 ~/.claude/memsync/memsync.py uninstall --client codex` removes only our entries from `$CODEX_HOME/hooks.json` (other hooks stay). It leaves `$CODEX_HOME/config.toml` alone (stale trust entries are harmless) and does not touch memory files or the shared `~/.claude/memsync/` state. To remove Claude Code's hooks and the shared state, run `python3 ~/.claude/memsync/memsync.py uninstall [--purge]`.

## Limits

- Writing memory from inside Codex requires either full-access mode or adding `~/.claude` (or the specific memory paths) to `[sandbox_workspace_write].writable_roots`.
- Memory is injected once at `SessionStart`; edits pushed from another machine while a Codex session is open appear in the next session.
- Topic files are read on demand by Codex with its file tools, like Claude Code.
- If `~/.claude/settings.json` sets a user-level `autoMemoryDirectory`, project memory is skipped (same rule as local Claude Code) and only global memory syncs.
