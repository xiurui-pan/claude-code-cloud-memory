# Codex memory sync

[中文](README.zh-CN.md)

The `codex` branch shares Codex v2 memory inputs with Antigravity CLI, Claude Code and other trusted devices on one private sync account. Codex performs consolidation locally. There is no Claude native memory runtime dependency. The existing Worker and self-host backend remain compatible with the previous API. The original client documentation and releases remain on `main`.

## Install

Use Python 3.11+, Git and Codex CLI with v2 support. Back up your client configuration first. Use a private HTTPS deployment of the [sync service](docs/selfhost.md). On each device run the following from the repository root, replacing the example URL and token file.

```sh
python3 codex/install.py --url https://memory.example.org --token-file /path/to/private/token --agy-home "$HOME/.gemini"
```

Omit the agy option for Codex alone. Repeat it for each independent Antigravity profile. Use `--rules FILE` to include trusted local rules in both clients. Reapply the same options on upgrade. The installer writes a managed block in the user AGENTS file, enables v2, adds the note directory to writable roots and registers SessionStart and Stop commands. It asks the Codex App Server to trust the installed commands. Start a fresh session after installation. Keep old hook paths available until existing sessions have finished.

Claude Code can join the same shared memory home on a machine already set up for Codex:

```sh
python3 claude/install.py --rules /path/to/local-rules.md
```

It adds SessionStart and Stop hooks, file-tool permissions for the shared memory files, and a managed block in `~/.claude/CLAUDE.md`.

## What is shared

* All Markdown files in `$CODEX_HOME/memories_v2/extensions/ad_hoc/notes`, including pre-existing notes. Clients append corrections. Deleting a local file does not erase it elsewhere.
* Non-empty Codex stage-one memory extracts from conversations updated since installation. The client reads the v2 SQLite table in read-only mode. It does not upload the database, chat transcripts, Git metadata or generated summaries. Notes and extracts may contain personal data. Use only with trusted devices and a private endpoint.
* The installer also downloads any imported historical reference files. Machine-specific rules and access controls stay local.

A session start exchanges records and a stop uploads new records by SHA-256 under the dedicated project `codex.local/shared/v2`. Late extractions are sent on the next sync from that device. For idle devices, schedule `python3 ~/.codex/recall/recall.py --flush` to upload new extracts. Run `python3 ~/.codex/recall/recall.py` manually to sync now. Inspect `~/.codex/recall/status.json` for the last result. Network errors leave local work in place. Every sync reads the active collection. This is intended for personal use.

The native v2 layout, Git baseline and extraction table are version-dependent. Recheck them after upgrades. The agent decides what to record. Keep mandatory instructions in AGENTS.md. For regression tests run `python3 -m unittest discover -s codex`.

[Codex](docs/codex.md) · [Antigravity CLI](docs/antigravity.md) · [Claude Code](docs/claude.md)

## Pending notes and preference changes

The sync process uses the local Codex Git baseline to build `~/.codex/recall/pending.md`. It lists every note if the baseline is unavailable. The index contains filenames and short excerpts, stays local, and refreshes even after network failures. Antigravity reads the index and relevant notes directly without shell access.

Reserve `--rules` for stable instructions such as authorization requirements and project limits. Keep changing preferences such as model choice in memory. Within scope, explicit user corrections take precedence over stale summaries and inferred preferences. File arrival order does not determine precedence. Memories cannot grant permissions.
