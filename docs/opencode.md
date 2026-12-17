# opencode

> Legacy client archive. [Current setup](../README.md)

The same server and memory work in [opencode](https://opencode.ai) v2. On a machine that also runs local Claude Code or Codex, they share one local copy: `~/.claude/CLAUDE.md`, each project's `~/.claude/projects/<project>/memory/`, and `~/.claude/memsync/`. Verified on `opencode v2.5.1` (`opencode run` and `opencode serve`).

```bash
curl -fsS https://memory.example.com/client/memsync.py -o memsync.py
printf '%s' "$MEMORY_TOKEN" | python3 memsync.py install --client opencode --url https://memory.example.com --token-stdin
```

If local Claude Code is already set up on the machine, `python3 ~/.claude/memsync/memsync.py install --client opencode` reuses its URL and token.

## What install sets up

A single plugin, `~/.config/opencode/plugins/memsync.js` (`OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME` move it). Restart a running `opencode service` so it loads.

## How a session uses it

- Before the first model request of a session the plugin runs `pull` and adds the project's `MEMORY.md` and the rules for writing memory to the system prompt. The same text goes into every later request of that session.
- opencode loads `~/.claude/CLAUDE.md` itself, so global memory is added only when this pull changed it. If `~/.config/opencode/AGENTS.md` exists, opencode reads that instead, and the plugin adds the whole global memory.
- After every turn the plugin starts `push` as a detached process, so it finishes even when `opencode run` exits.

Sync errors are written to `~/.claude/memsync/sync.log`; a push error is also shown to the model in the next session.

`python3 ~/.claude/memsync/memsync.py uninstall --client opencode` removes the plugin and keeps the memory files.
