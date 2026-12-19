# Codex 跨设备记忆同步

Codex、Antigravity CLI 和 Claude Code 使用同一份长期笔记。各设备交换新增笔记、纠正记录和 Codex 后台提取的经验，由本机 Codex 整理摘要。保留原有云端 API，运行客户端无需 Claude 原生记忆。旧版本见 main 分支。

## 安装

准备 Python 3.11 以上版本、Git、支持 v2 的 Codex CLI 和私有 HTTPS 同步服务。先备份配置，在各台设备的仓库根目录运行下列命令，替换地址和凭据文件路径。

```sh
python3 codex/install.py --url https://memory.example.org --token-file /path/to/private/token --agy-home "$HOME/.gemini"
```

仅使用 Codex 时省略最后一个选项。多个 agy 配置目录可重复传入。使用 `--rules FILE` 同时安装本机明确指令。安装程序配置用户 AGENTS.md、v2、笔记写权限和启动与结束钩子，并通过 Codex App Server 信任对应命令。打开新会话生效，旧会话退出前保留其脚本入口。

Claude Code 使用同一个共享记忆目录，只需在已有 Codex 记忆的机器上运行下面的命令，把 `SessionStart`/`Stop` 钩子、文件工具权限和 `~/.claude/CLAUDE.md` 指引接入：

```sh
python3 claude/install.py --rules /path/to/local-rules.md
```

## 日常使用

启动会话时交换记忆，每轮结束时仅上传增量。可定期运行 `python3 ~/.codex/recall/recall.py --flush` 上传空闲期间产生的经验。后台稍后提取的经验在本机下次同步时上传。可运行 `python3 ~/.codex/recall/recall.py` 立即同步，在同目录 status.json 查看最近结果。

现有新增笔记目录下的 Markdown、安装后有更新的对话所产生的非空记忆提取结果会上传。请只在可信设备间使用。纠正和撤销追加新记录，本地删除文件不会清除其他副本。安装时另行下载历史资料。完整会话、摘要、数据库、Git 状态和本机权限配置均不复制。

当前实现读取 Codex v2 的内部目录和提取表，升级后应复测。运行 `python3 -m unittest discover -s codex` 执行回归测试。

[Codex](docs/codex.zh-CN.md) · [Antigravity CLI](docs/antigravity.zh-CN.md) · [Claude Code](docs/claude.zh-CN.md)

## 待整理笔记和规则优先级

同步脚本依据 Codex 本机 Git 基线生成 `~/.codex/recall/pending.md`。本机还没有基线或无法读取基线时，索引列出全部笔记。索引只含文件名和短摘录，不参与跨设备同步。即使网络请求失败，脚本也会更新本机索引。agy 通过文件读取工具查看索引和相关正文，不需要运行 Git，也无需开放命令权限。

`--rules` 只放长期不变的要求，例如操作授权和明确的项目限制。模型选择等会变化的偏好保存在记忆中。适用范围内最新的用户明确纠正优先于旧摘要和模型推断。文件到达本机的先后顺序不代表决定的先后。记忆不会授予操作权限。
