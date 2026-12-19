# Claude Code

[安装和升级](../README.zh-CN.md) · [自部署服务](selfhost.zh-CN.md)

Claude Code 作为共享 Codex v2 记忆的客户端，与 Codex、Antigravity 读写同一份长期笔记。它不启用原生自动记忆。

```sh
python3 claude/install.py --url https://memory.example.org --token-file /path/to/private/token --rules /path/to/local-rules.md
```

安装程序做三件事：

- 在 `~/.claude/settings.json` 的 `hooks` 中加入 `SessionStart` 和 `Stop`，命令为 `python3 ~/.codex/recall/recall.py --hook`，并保留原有 env、模型和其它 hook。
- 在 `permissions.allow` 中只读放行 `recall/pending.md`、`memory_summary.md`、`rollout_summaries`、`extensions/ad_hoc/notes` 和 `recall-library`，只写放行 `extensions/ad_hoc/notes`，同时把 notes 和 `recall-library` 加入 `additionalDirectories`。不会放行 `recall/token`。
- 在 `~/.claude/CLAUDE.md` 写入 `<!-- recall-v2 -->` 管理块，包含 `--rules` 的固定指令，以及先读 `memory_summary.md`、再读 `pending.md` 和相关笔记的规则。

## 使用方法

打开新的 Claude Code 会话后，模型会先读 `~/.codex/memories_v2/memory_summary.md` 和 `~/.codex/recall/pending.md`，再按文件名打开相关笔记。模型判断有长期偏好、决定、纠正或撤销时，直接向 `~/.codex/memories_v2/extensions/ad_hoc/notes/` 写入新的 Markdown 笔记。

Claude Code 不参与 Codex 的后台自动记忆提取；它的对话内容不会自动生成新的记忆库条目，需要由模型在会话中主动写笔记。笔记随 `Stop` hook 上传，启动和手动同步可运行 `python3 ~/.codex/recall/recall.py`。

## 回退

安装时修改前的 `settings.json` 会在同目录备份为 `settings.json.recall-bak-<时间>`。要停用 Claude Code 的接入，删除 `~/.claude/settings.json` 中本安装程序写入的 hooks 条目和权限条目，并删除 `~/.claude/CLAUDE.md` 的 `<!-- recall-v2 -->` 块。Codex 和 Antigravity 的共享笔记不受影响。
