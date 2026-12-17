# OpenAI Codex

[安装和升级](../README.zh-CN.md) · [自部署服务](selfhost.zh-CN.md)

Codex 使用原生 v2 记忆。安装后在新会话里确认用户 AGENTS.md 已加载，并在 /hooks 中查看 SessionStart 和 Stop。首次整理需要时间，可以先在用户 Codex 目录的 memories_v2/extensions/ad_hoc/notes 下核对新增笔记。

启动时交换笔记，每轮结束只上传新增内容。后台提取的经验可由定时执行的 `python3 ~/.codex/recall/recall.py --flush` 上传。

同步失败时查看 Codex 用户目录下的 recall/status.json。旧版客户端仅见 [main 分支](https://github.com/xiurui-pan/claude-code-cloud-memory/tree/main)。
