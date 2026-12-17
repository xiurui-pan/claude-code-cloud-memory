# OpenAI Codex

[Installation and upgrades](../README.md) · [Self-hosting](selfhost.md)

Codex uses native v2 memory. Start a fresh session and check SessionStart and Stop in /hooks. Before consolidation, inspect memories_v2/extensions/ad_hoc/notes under the Codex home directory.

SessionStart exchanges records. Stop uploads new records only. Schedule `python3 ~/.codex/recall/recall.py --flush` for extracts produced after a turn.

Check recall/status.json under the Codex home directory for sync failures. See [main](https://github.com/xiurui-pan/claude-code-cloud-memory/tree/main) for the legacy client.
