# Google Antigravity（Gemini）

[安装和升级](../README.zh-CN.md) · [自部署服务](selfhost.zh-CN.md)

安装时为每个独立配置目录传入一次 `--agy-home`。确认该目录的 config/plugins/recall 存在。新会话按插件规则读取 Codex 摘要和待整理的笔记。模型识别到长期约定或纠正时会追加笔记，是否记录取决于模型判断。

验证时，在 agy 中更新一个项目约定，再开 Codex 新会话询问当前值。反向重复一次。

同步失败时查看 Codex 用户目录下的 recall/status.json。旧版客户端仅见 [main 分支](https://github.com/xiurui-pan/claude-code-cloud-memory/tree/main)。
