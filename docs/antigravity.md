# Google Antigravity (Gemini)

The same server and memory work in [Antigravity](https://antigravity.google/), Google's agent CLI (`agy`), IDE and app. Claude Code (cloud or local) and Antigravity then read and write one set of files: the global `global/CLAUDE.md` and each project's `MEMORY.md` plus topic files. Python 3 standard library only; tested with `agy` 1.5.18 on Windows.

```bash
curl -fsS https://memory.example.com/client/memsync.py -o memsync.py
printf '%s' "$MEMORY_TOKEN" | python3 memsync.py install --client agy --url https://memory.example.com --token-stdin
```

Windows (PowerShell): `Invoke-WebRequest https://memory.example.com/client/memsync.py -OutFile memsync.py`, then `$env:MEMORY_TOKEN | python memsync.py install --client agy --url https://memory.example.com --token-stdin`.

## What install sets up

| | Where | Role |
|---|---|---|
| Plugin | `~/.gemini/config/plugins/claude-memory/` | `hooks.json` (`SessionStart` pull, `Stop` push), a copy of `memsync.py`, and `rules/AGENTS.md`: an always-on rule that inlines the global memory file with `@[...](path)` |
| Global memory | `~/.gemini/claude-memory/memory/CLAUDE.md` | A short header + your global entries, the same body as Claude Code's `~/.claude/CLAUDE.md` |
| Project memory | `~/.gemini/claude-memory/memory/projects/<host>/<owner>/<repo>/` | `MEMORY.md` + topic files, keyed by the workspace's git remote like Claude Code's project memory |
| Write permission | `permissions.allow` in `~/.gemini/antigravity-cli/settings.json` (and the app's / IDE's when installed) | `write_file(<...>/claude-memory/memory)`, so Gemini can save memory without a prompt; a `settings.json.memsync-bak-<time>` is saved first |
| Config, token, state | `~/.gemini/claude-memory/` | `config.json`, `token` (private), `state/`, `sync.log` |

`GEMINI_HOME` moves `~/.gemini`; `MEMSYNC_STATE` moves `~/.gemini/claude-memory`.

## How a conversation uses it

Antigravity has no auto-memory of its own, so the plugin supplies what Claude Code does natively:

- **SessionStart** (once per conversation, before the first model call) pulls, then injects one system message: the project's `MEMORY.md` (first 200 lines), the rules for writing project memory (one fact per file, frontmatter, an index line in `MEMORY.md`), and Claude Code's own "When to access memories" and "Before recommending from memory" sections, word for word. If the pull changed the global file, the message also carries its new body, because Antigravity assembles the first turn's rules before the hook runs.
- **Rules** are reread before every turn, so the global file Gemini sees is always the one on disk.
- **Saving.** Gemini writes and edits the files with its own file tools. "Remember for all projects …" goes into the global file, facts about the repo into the project directory.
- **Stop** (after every reply) pushes. A failed push is retried at the next sync, and its error appears in the next SessionStart message.
- **Lint before every sync.** A topic file without frontmatter gets one (name from the file name, description from its first line), a topic file not linked from `MEMORY.md` gets an index line, and a disturbed header in the global file is put back. Nothing is deleted. Fixes are logged as `lint:` in `sync.log`.

Merging, conflicts, first sync and offline behaviour are the same as for local Claude Code ([local.md](local.md)): the server does a 3-way merge of `MEMORY.md` and the global body, and a new file whose name another client took meanwhile is renamed.

A workspace that is not a git checkout with an `origin` gets only the global memory.

## Check and remove

- `python ~/.gemini/config/plugins/claude-memory/memsync.py where [dir] --client agy` prints the project, memory directory and global file of a directory.
- `... uninstall --client agy` removes the plugin and the write permission and keeps the local memory copy; `--purge` also deletes `~/.gemini/claude-memory/`. The server is not touched.

## Limits

- A change made in Claude Code reaches Antigravity at its next conversation start; a change made in Antigravity reaches Claude Code at its next session start (Claude Code loads `CLAUDE.md` and `MEMORY.md` once per session).
- Topic files are read by Gemini on demand with its file tools, like Claude Code's.
- `agy -p` (headless) sessions get the same hooks; they can only write memory because install added the permission.
