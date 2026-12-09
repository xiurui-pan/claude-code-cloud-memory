# OpenAI Codex

同一个服务端和同一份记忆也支持 OpenAI 的 Codex CLI（`codex`）。如果本机同时装了本地 Claude Code，两者共用同一份本地文件（`~/.claude/CLAUDE.md`、各项目的 `~/.claude/projects/<项目>/memory/` 和 `~/.claude/memsync/`），不会多出一份副本。只依赖 Python 3 标准库；在 `codex-cli 0.175.0` 上实测过。

```bash
curl -fsS https://memory.example.com/client/memsync.py -o memsync.py
printf '%s' "$MEMORY_TOKEN" | python3 memsync.py install --client codex --url https://memory.example.com --token-stdin
```

如果这台机器已经装过本地 Claude Code，可以省略 `--url` 和 `--token-stdin`，直接复用 `~/.claude/memsync/` 里的配置和 token：

```bash
python3 ~/.claude/memsync/memsync.py install --client codex
```

Windows（PowerShell）：先 `Invoke-WebRequest https://memory.example.com/client/memsync.py -OutFile memsync.py`，再 `$env:MEMORY_TOKEN | python memsync.py install --client codex --url https://memory.example.com --token-stdin`。

## install 做了什么

| | 位置 | 作用 |
|---|---|---|
| Hooks | `$CODEX_HOME/hooks.json`（默认 `~/.codex/hooks.json`） | 合并进 `SessionStart`（`pull --client codex`，超时 30 秒）和 `Stop`（`push --client codex`，超时 30 秒），保留其他 hook，改之前存一份 `hooks.json.memsync-bak-<时间>`；不改 `~/.claude/settings.json` |
| Hook 信任 | `$CODEX_HOME/config.toml`（由 `codex app-server` 写入） | 在 `hooks.state` 里信任 `hooks.json` 中属于 memsync 的两条 hook；`memsync.py` 不直接手改 `config.toml` |
| 全局记忆 | `~/.claude/CLAUDE.md` | 与本地 Claude Code 共用同一个文件 |
| 项目记忆 | `~/.claude/projects/<slug>/memory/` | Claude Code 原生的按项目记忆目录，按工作区的 git 根目录定位 |
| 配置、token、状态 | `~/.claude/memsync/` | `memsync.py`、`config.json`、`token`（仅本人可读）、按项目的 `base.json` / `layout.json`、整机锁 `lock`、`sync.log`，与本地 Claude Code 共用 |

`CODEX_HOME` 可以改 `~/.codex` 的位置，`CLAUDE_CONFIG_DIR` 可以改 `~/.claude` 的位置，`MEMSYNC_STATE` 可以改 `~/.claude/memsync` 的位置。

## 对话里怎么用

Codex 不会原生读取 Claude Code 的记忆文件，由 hook 注入：

- **SessionStart**（每个会话一次，在第一次调用模型之前）先拉取，再输出一条包含 `hookSpecificOutput.additionalContext` 的 JSON：里面是完整的全局记忆正文（附 `~/.claude/CLAUDE.md` 路径和写入说明）；如果工作区是带 `origin` 的 git 仓库，还会附上项目的 `MEMORY.md`（前 200 行）、写项目记忆的规则，以及 Claude Code 原文的 “When to access memories” 和 “Before recommending from memory” 两节。末尾有一段说明：记忆文件放在工作区以外是有意的，该存时直接写（没有这段时，即使是 full-access 会话，Codex 模型也常因路径在工作区外而不写）。Codex 会等 `SessionStart` 跑完再发起首轮模型调用，刚拉下的内容第一轮就能看到。
- **保存**：Codex 用文件工具直接编辑 `~/.claude/CLAUDE.md` 和 `~/.claude/projects/<slug>/memory/` 下的文件。
- **Stop**（每次回复结束）不输出任何内容，把本地改动推到服务端。推送失败时，错误信息会暂存下来，在下次 `SessionStart` 的上下文里显示，未推送的文件在下次同步时重试。
- **每次同步前检查格式**：和 Antigravity 相同。没有 frontmatter 的主题文件补上（name 取文件名，description 取第一行）；`MEMORY.md` 没链接到的主题文件补一行索引；全局文件的说明头被改乱时复原。不删除任何内容，修正记录在 `sync.log` 里，以 `lint:` 开头。

合并、冲突、首次同步和离线行为和本地 Claude Code 相同（见 [local.zh-CN.md](local.zh-CN.md)）。不是 git 仓库（或没有 `origin`）的工作区只加载和同步全局记忆。

## 与本机 Claude Code 共用记忆

Codex 模式直接使用本地 Claude Code 的目录和状态（`~/.claude/CLAUDE.md`、`~/.claude/projects/<slug>/memory/`、`~/.claude/memsync/projects/<key>/base.json` 以及整机文件锁）。Codex 写下的记忆直接落在 Claude Code 原生目录里，并且更新同一份 `base.json`。同一台机器上在 Codex 和 Claude Code 之间切换时，双方立即看到彼此的改动，不会触发首次同步的 `.local.md` 重命名。

## Hook 信任与重新信任

Codex 里的 hook 只有在 `$CODEX_HOME/config.toml` 的 `[hooks.state."<key>"]` 中被信任后才会执行。

- `install --client codex` 会拉起 `codex app-server`，通过 `hooks/list` 和 `config/batchWrite` 信任 `hooks.json` 里命令包含 `memsync.py` 的两条 hook。
- 如果安装时找不到 `codex` 可执行文件，或信任步骤失败，`install` 仍会写好 `hooks.json` 并返回 0，同时提示未信任。之后打开 Codex 用 `/hooks` 批准，或重新运行 `install --client codex` 即可。
- Codex 按 hook 在 `hooks.json` 里的序号生成 key（如 `<路径>/hooks.json:session_start:0:0`）。如果在我们的条目之前增删了其他 hook，序号变化会导致信任失效；重新运行 `python3 ~/.claude/memsync/memsync.py install --client codex`（或在 `/hooks` 里重新批准）即可恢复。

## 沙箱说明

Codex 默认的 `workspace-write` 沙箱禁止写当前工作区以外的路径，在这种模式下写入 `~/.claude/CLAUDE.md` 或 `~/.claude/projects/<slug>/memory/` 会失败（读取 `SessionStart` 注入的记忆不受影响）。

- 全权限模式（例如 `--dangerously-bypass-approvals-and-sandbox`）可以直接写记忆文件。
- 如果使用 `workspace-write`，可以在 `$CODEX_HOME/config.toml` 的 `[sandbox_workspace_write]` 下把记忆路径加入 `writable_roots`，例如：

  ```toml
  [sandbox_workspace_write]
  writable_roots = ["/home/<user>/.claude"]
  ```

## 检查和卸载

- `python3 ~/.claude/memsync/memsync.py where [dir] --client codex` 输出某个目录对应的项目、记忆目录、状态目录和 `hooks_file`。
- `python3 ~/.claude/memsync/memsync.py uninstall --client codex` 只删除 `$CODEX_HOME/hooks.json` 里属于 memsync 的条目，保留其他 hook。`$CODEX_HOME/config.toml` 保持不动（残留的信任记录无害），记忆文件和共用的 `~/.claude/memsync/` 状态也不动。要清理 Claude Code 的 hook 和共用状态，运行 `python3 ~/.claude/memsync/memsync.py uninstall [--purge]`。

## 限制

- 在 Codex 里写记忆需要全权限模式，或在 `[sandbox_workspace_write].writable_roots` 中放行 `~/.claude`（或具体记忆路径）。
- 记忆只在 `SessionStart` 时注入一次；会话打开期间其他机器推送的改动会在下一个会话看到。
- 主题文件由 Codex 按需用文件工具读取，与 Claude Code 相同。
- 如果 `~/.claude/settings.json` 配置了用户级 `autoMemoryDirectory`，项目记忆不会同步（与本地 Claude Code 规则一致），只同步全局记忆。
