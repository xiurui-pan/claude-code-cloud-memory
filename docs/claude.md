# Claude Code

[Install and upgrade](../README.md) · [Self-hosted service](selfhost.md)

Claude Code can use the shared Codex v2 memory as a client alongside Codex and Antigravity, sharing the same long-term notes. Native auto memory stays disabled.

```sh
python3 claude/install.py --url https://memory.example.org --token-file /path/to/private/token --rules /path/to/local-rules.md
```

The installer makes three changes:

- Adds `SessionStart` and `Stop` hooks to `~/.claude/settings.json`, running `python3 ~/.codex/recall/recall.py --hook`, while keeping existing env, model and other hooks.
- Adds read-only allow rules for `recall/pending.md`, `memory_summary.md`, `rollout_summaries`, `extensions/ad_hoc/notes` and `recall-library`, an edit allow rule for `extensions/ad_hoc/notes`, and adds the notes and `recall-library` paths to `additionalDirectories`. `recall/token` is not allowed.
- Writes a managed `<!-- recall-v2 -->` block into `~/.claude/CLAUDE.md` with the `--rules` directives and the rules to read `memory_summary.md`, then `pending.md` and relevant notes.

## Usage

A new Claude Code session first reads `~/.codex/memories_v2/memory_summary.md` and `~/.codex/recall/pending.md`, then opens relevant notes by name. When the model finds a lasting preference, decision, correction or revocation, it appends a new Markdown note under `~/.codex/memories_v2/extensions/ad_hoc/notes/`.

Claude Code does not run Codex's background memory extraction. Its conversations do not automatically become new memory entries; the model writes notes during the session. Notes upload on the `Stop` hook; run `python3 ~/.codex/recall/recall.py` to sync manually or at session start.

## Rollback

The installer backs up the previous `settings.json` beside it as `settings.json.recall-bak-<time>`. To stop using the integration, remove the hooks and permission entries it added from `~/.claude/settings.json` and remove the `<!-- recall-v2 -->` block from `~/.claude/CLAUDE.md`. Shared Codex and Antigravity notes are not changed.
