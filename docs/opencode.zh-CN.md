# opencode

> 旧版客户端档案。[当前安装说明](../README.zh-CN.md)

同一个服务端和同一份记忆也支持 [opencode](https://opencode.ai) v2。本机同时装了本地 Claude Code 或 Codex 时，它们共用同一份本地文件：`~/.claude/CLAUDE.md`、各项目的 `~/.claude/projects/<项目>/memory/` 和 `~/.claude/memsync/`。在 `opencode v2.5.1` 上实测过 `opencode run` 和 `opencode serve`。

```bash
curl -fsS https://memory.example.com/client/memsync.py -o memsync.py
printf '%s' "$MEMORY_TOKEN" | python3 memsync.py install --client opencode --url https://memory.example.com --token-stdin
```

如果这台机器已经配置过本地 Claude Code，执行 `python3 ~/.claude/memsync/memsync.py install --client opencode` 即可沿用原来的地址和 token。

## install 做了什么

只写一个插件：`~/.config/opencode/plugins/memsync.js`（`OPENCODE_CONFIG_DIR` 或 `XDG_CONFIG_HOME` 可改位置）。正在运行的 `opencode service` 需要重启后才会加载。

## 会话里怎么用

- 每个会话第一次请求模型前，插件执行 `pull`，把项目的 `MEMORY.md` 和写记忆的规则加进系统提示词。该会话之后的每次请求都带同一段内容。
- `~/.claude/CLAUDE.md` 由 opencode 自己读取，只有这次 `pull` 更新了全局记忆时才另外加入。如果存在 `~/.config/opencode/AGENTS.md`，opencode 只读它，插件就把全局记忆完整加入。
- 每个回合结束后，插件以独立进程执行 `push`，`opencode run` 退出也不影响推送。

同步错误记在 `~/.claude/memsync/sync.log`；推送错误还会在下一个会话里告诉模型。

`python3 ~/.claude/memsync/memsync.py uninstall --client opencode` 删除插件，记忆文件保留。
