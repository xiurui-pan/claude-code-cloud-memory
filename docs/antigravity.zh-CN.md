# Google Antigravity（Gemini）

同一个服务端和同一份记忆也能用在 Google 的 [Antigravity](https://antigravity.google/) 上（CLI `agy`、IDE 和 app）。Claude Code（cloud 或本地）和 Antigravity 读写的是同一套文件：全局的 `global/CLAUDE.md`，以及每个项目的 `MEMORY.md` 和主题文件。只依赖 Python 3 标准库；在 Windows 上用 `agy` 1.5.18 实测过。

```bash
curl -fsS https://memory.example.com/client/memsync.py -o memsync.py
printf '%s' "$MEMORY_TOKEN" | python3 memsync.py install --client agy --url https://memory.example.com --token-stdin
```

Windows（PowerShell）：先 `Invoke-WebRequest https://memory.example.com/client/memsync.py -OutFile memsync.py`，再 `$env:MEMORY_TOKEN | python memsync.py install --client agy --url https://memory.example.com --token-stdin`。

## install 做了什么

| | 位置 | 作用 |
|---|---|---|
| 插件 | `~/.gemini/config/plugins/claude-memory/` | `hooks.json`（`SessionStart` 拉取、`Stop` 推送）、`memsync.py` 副本、`rules/AGENTS.md`：一条常驻规则，用 `@[...](path)` 内联全局记忆文件 |
| 全局记忆 | `~/.gemini/claude-memory/memory/CLAUDE.md` | 一段简短说明头 + 全局条目，正文和 Claude Code 的 `~/.claude/CLAUDE.md` 相同 |
| 项目记忆 | `~/.gemini/claude-memory/memory/projects/<host>/<owner>/<repo>/` | `MEMORY.md` + 主题文件，和 Claude Code 一样按工作区的 git remote 区分项目 |
| 写权限 | `~/.gemini/antigravity-cli/settings.json`（装了 app / IDE 时也写它们的）里的 `permissions.allow` | `write_file(<...>/claude-memory/memory)`，Gemini 保存记忆时不用弹确认；改之前先存一份 `settings.json.memsync-bak-<时间>` |
| 配置、token、状态 | `~/.gemini/claude-memory/` | `config.json`、`token`（仅本人可读）、`state/`、`sync.log` |

`GEMINI_HOME` 可以改 `~/.gemini` 的位置，`MEMSYNC_STATE` 可以改 `~/.gemini/claude-memory` 的位置。

## 对话里怎么用

Antigravity 没有自己的自动记忆，插件补上 Claude Code 原生的那部分：

- **SessionStart**（每个对话一次，在第一次调用模型之前）先拉取，再注入一条系统消息：项目的 `MEMORY.md`（前 200 行）、写项目记忆的规则（一个文件一条事实、带 frontmatter、在 `MEMORY.md` 加索引行），以及 Claude Code 原文的 “When to access memories” 和 “Before recommending from memory” 两节。如果这次拉取改了全局文件，消息里也带上新的全局正文，因为 Antigravity 在 hook 运行之前就组装好了第一轮的规则。
- **规则**每轮都重新读取，所以 Gemini 看到的全局记忆始终是磁盘上的那份。
- **保存**：Gemini 用自己的文件工具写和改这些文件。“所有项目都记住……”写进全局文件，关于仓库的事实写进项目目录。
- **Stop**（每次回复结束）推送。推送失败会在下次同步时重试，错误信息出现在下一次 SessionStart 的消息里。
- **每次同步前检查格式**：没有 frontmatter 的主题文件补上（name 取文件名，description 取第一行）；`MEMORY.md` 没链接到的主题文件补一行索引；全局文件的说明头被改乱时复原。不删除任何内容。修正记录在 `sync.log` 里，以 `lint:` 开头。

合并、冲突、首次同步和离线行为和本地 Claude Code 相同（见 [local.zh-CN.md](local.zh-CN.md)）：服务端对 `MEMORY.md` 和全局正文做三方合并，新文件的名字如果在此期间被别的客户端占了，会自动改名。

不是 git 仓库（或没有 `origin`）的工作区只加载全局记忆。

## 检查和卸载

- `python ~/.gemini/config/plugins/claude-memory/memsync.py where [dir] --client agy` 输出某个目录对应的项目、记忆目录和全局文件。
- `... uninstall --client agy` 删除插件和写权限，保留本地记忆副本；加 `--purge` 同时删除 `~/.gemini/claude-memory/`。服务端不受影响。

## 限制

- Claude Code 里的改动，Antigravity 在下一个对话开始时看到；Antigravity 里的改动，Claude Code 在下一个会话开始时看到（Claude Code 每个会话只加载一次 `CLAUDE.md` 和 `MEMORY.md`）。
- 主题文件由 Gemini 按需用文件工具读取，和 Claude Code 相同。
- `agy -p`（无界面模式）同样会触发 hooks；它能写记忆，靠的是 install 加的那条权限。
