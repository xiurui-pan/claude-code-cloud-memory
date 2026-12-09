// Codex mode (`--client codex`): shares Claude Code's native memory dir, global ~/.claude/CLAUDE.md and
// ~/.claude/memsync state; installs hooks into $CODEX_HOME/hooks.json and trusts them via `codex app-server`;
// SessionStart emits hookSpecificOutput.additionalContext with global + project memory; Stop prints nothing and
// normalizes model-written files before push. Real hooks against the server under test; every "machine" is its own HOME.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { start, up, BACKEND } from "./backend.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.join(HERE, "..", "worker", "memsync.py");
const PORT = 8981, B = `http://127.0.0.1:${PORT}`;
const w = start({ port: PORT, state: path.join(HERE, ".state10"), vars: { TOKEN_SHA256: crypto.createHash("sha256").update("sekret").digest("hex") } });
console.log("backend:", BACKEND);
await up(PORT);
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; console.log("PASS", n); } catch (e) { fail++; console.log("FAIL", n, e.stack.split("\n").slice(0, 4).join(" | ")); } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "t10-"));
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" });
function mkrepo(dir, origin) { fs.mkdirSync(dir, { recursive: true }); git(dir, "init", "-q"); if (origin) git(dir, "remote", "add", "origin", origin); return dir; }
const srv = () => Object.fromEntries(w.sql("SELECT path, content FROM files WHERE deleted = 0 ORDER BY path").map((r) => [r.path, r.content]));
const P = "github.com/acme/codexproj", pd = `projects/${P}/`;

// Fake `codex` binary: answers `--version` and speaks the 4 app-server JSON-RPC methods, emitting
// unrelated notification lines too, building hooks/list from the real $CODEX_HOME/hooks.json, and
// logging config/batchWrite params to FAKE_CODEX_LOG.
const FAKE_CODEX = path.join(TMP, "fake-codex");
fs.writeFileSync(FAKE_CODEX, `#!/usr/bin/env python3
import json, os, sys

if sys.argv[1:] == ["--version"]:
    print("codex-cli 0.175.0")
    sys.exit(0)

if sys.argv[1:] != ["app-server"]:
    sys.exit(2)

def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

EV_SNAKE = {"SessionStart": "session_start", "Stop": "stop", "PreToolUse": "pre_tool_use"}
EV_CAMEL = {"SessionStart": "sessionStart", "Stop": "stop", "PreToolUse": "preToolUse"}

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method = msg.get("method")
    rid = msg.get("id")
    if method == "initialize":
        emit({"jsonrpc": "2.0", "method": "server/banner", "params": {"ok": True}})
        emit({"jsonrpc": "2.0", "id": rid, "result": {"userAgent": "codex-fake/0.175.0"}})
    elif method == "initialized":
        emit({"jsonrpc": "2.0", "method": "account/updated", "params": {}})
    elif method == "hooks/list":
        ch = os.path.expanduser(os.environ.get("CODEX_HOME") or "~/.codex")
        hp = os.path.realpath(os.path.join(ch, "hooks.json"))
        hooks = []
        if os.path.isfile(hp):
            data = json.load(open(hp, encoding="utf-8")).get("hooks") or {}
            for ev, groups in data.items():
                sn = EV_SNAKE.get(ev, ev.lower())
                cm = EV_CAMEL.get(ev, ev.lower())
                for gi, g in enumerate(groups):
                    for hi, h in enumerate(g.get("hooks") or []):
                        hooks.append({
                            "key": f"{hp}:{sn}:{gi}:{hi}",
                            "eventName": cm,
                            "command": h.get("command", ""),
                            "sourcePath": hp,
                            "currentHash": f"sha256:fake-{sn}-{gi}-{hi}",
                            "trustStatus": "untrusted",
                            "enabled": True,
                        })
        # Foreign-source hook mentioning memsync.py: must NOT be trusted.
        hooks.append({
            "key": "/other/hooks.json:stop:0:0",
            "eventName": "stop",
            "command": "python3 /other/memsync.py push --client codex",
            "sourcePath": "/other/hooks.json",
            "currentHash": "sha256:other-source",
            "trustStatus": "untrusted",
            "enabled": True,
        })
        emit({"jsonrpc": "2.0", "method": "hooks/scanned", "params": {"count": len(hooks)}})
        emit({"jsonrpc": "2.0", "id": rid, "result": {"data": [{"cwd": (msg.get("params") or {}).get("cwds", [""])[0], "hooks": hooks}]}})
    elif method == "config/batchWrite":
        log = os.environ.get("FAKE_CODEX_LOG")
        if log:
            with open(log, "a", encoding="utf-8") as f:
                f.write(json.dumps(msg.get("params")) + "\\n")
        emit({"jsonrpc": "2.0", "id": rid, "result": {"status": "ok", "version": "sha256:cfg1"}})
`, { mode: 0o755 });

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MEMSYNC_|CLAUDE_|CODEX_|GEMINI_)/.test(k)));
cleanEnv.HTTPS_PROXY = cleanEnv.HTTP_PROXY = cleanEnv.https_proxy = cleanEnv.http_proxy = ""; cleanEnv.NO_PROXY = "*";

let mn = 0;
function machine() {
  const home = fs.mkdtempSync(path.join(TMP, `m${++mn}-`));
  const codex = path.join(home, ".codex");
  const claude = path.join(home, ".claude");
  const trustLog = path.join(home, "trust.jsonl");
  const m = { home, codex, claude, hooksFile: path.join(codex, "hooks.json"), stateRoot: path.join(claude, "memsync"), trustLog };
  m.env = (extra = {}) => ({ ...cleanEnv, HOME: home, USERPROFILE: home, CODEX_HOME: codex, MEMSYNC_CODEX_BIN: FAKE_CODEX, FAKE_CODEX_LOG: trustLog, ...extra });
  m.py = (args, { input = "", env = {}, script = CLIENT } = {}) => spawnSync("python3", [script, ...args], { cwd: TMP, encoding: "utf8", input, env: m.env(env) });
  m.install = (extra = ["--url", B, "--token-stdin"], opts = { input: "sekret\n" }) => m.py(["install", "--client", "codex", ...extra], opts);
  m.hooks = () => JSON.parse(fs.readFileSync(m.hooksFile, "utf8"));
  m.trustCalls = () => fs.existsSync(trustLog) ? fs.readFileSync(trustLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  // Run Codex hooks exactly as codex does: command string from $CODEX_HOME/hooks.json through `sh -c`,
  // snake_case JSON on stdin, NO CLAUDE_PROJECT_DIR.
  m.hook = (event, cwd, { session = "cx1", extra = {}, env = {} } = {}) => {
    const groups = m.hooks().hooks[event];
    const cmd = groups.flatMap((g) => g.hooks).find((h) => h.command.includes("memsync.py")).command;
    const payload = event === "SessionStart"
      ? { cwd, hook_event_name: event, model: "gpt-5", permission_mode: "danger-full-access", session_id: session, source: "startup", transcript_path: path.join(home, "rollout.jsonl"), ...extra }
      : { cwd, hook_event_name: event, last_assistant_message: "ok", model: "gpt-5", permission_mode: "danger-full-access", session_id: session, stop_hook_active: false, transcript_path: path.join(home, "rollout.jsonl"), turn_id: "t1", ...extra };
    const r = spawnSync("sh", ["-c", cmd], { cwd: TMP, encoding: "utf8", input: JSON.stringify(payload), env: m.env(env) });
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  m.start = (cwd, o) => {
    const r = m.hook("SessionStart", cwd, o);
    assert(r.stdout.trim(), "SessionStart should emit one JSON object");
    return JSON.parse(r.stdout);
  };
  m.stop = (cwd, o) => m.hook("Stop", cwd, o);
  m.ctx = (out) => {
    assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
    return out.hookSpecificOutput.additionalContext;
  };
  m.where = (dir) => JSON.parse(m.py(["where", "--client", "codex", dir]).stdout);
  m.mem = (dir) => m.where(dir).memory_dir;
  m.read = (dir, rel) => fs.readFileSync(path.join(m.mem(dir), rel), "utf8");
  m.write = (dir, rel, text) => { const f = path.join(m.mem(dir), rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  m.files = (dir) => { const d = m.mem(dir); return fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).filter((f) => f.endsWith(".md")).sort() : []; };
  m.global = () => fs.readFileSync(path.join(claude, "CLAUDE.md"), "utf8");
  m.setGlobal = (text) => fs.writeFileSync(path.join(claude, "CLAUDE.md"), text);
  return m;
}

const push = async (files) => {
  const r = await fetch(`${B}/v1/push`, { method: "POST", headers: { authorization: "Bearer sekret", "content-type": "application/json" }, body: JSON.stringify({ session: "seed", files }) });
  assert.equal(r.status, 200);
  return r.json();
};

const repo = mkrepo(path.join(TMP, "ws", "codexproj"), "git@github.com:acme/codexproj.git");
const otherRepo = mkrepo(path.join(TMP, "ws", "otherproj"), "git@github.com:acme/otherproj.git");
const plain = path.join(TMP, "ws", "plain"); fs.mkdirSync(plain, { recursive: true });

// Seed global + project memory on the server
await push([
  { path: "global/CLAUDE.md", content: "## Me\n- reply in Chinese\n", base_sha: null },
  { path: pd + "MEMORY.md", content: "- [Deploy](deploy.md) — deploy order\n", base_sha: null },
  { path: pd + "deploy.md", content: "---\nname: deploy\ndescription: deploy order\nmetadata:\n  type: project\n---\n\nbuild, then migrate\n", base_sha: null },
]);

const A = machine();

await t("install merges into existing hooks.json, keeps foreign hooks, is idempotent, writes backup + config/token, leaves ~/.claude/settings.json untouched, and trusts only our hooks", async () => {
  fs.mkdirSync(A.codex, { recursive: true });
  const existing = {
    hooks: {
      SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo foreign" }] }],
      PreToolUse: [{ hooks: [{ type: "command", command: "lint" }] }],
    },
  };
  fs.writeFileSync(A.hooksFile, JSON.stringify(existing));
  const r = A.install();
  assert.equal(r.status, 0, r.stderr);
  assert(!r.stdout.includes("sekret") && !r.stderr.includes("sekret"));
  assert(r.stdout.includes("trusted 2 Codex hook(s)"), r.stdout);

  const h = A.hooks();
  assert.equal(h.hooks.PreToolUse[0].hooks[0].command, "lint");
  assert.equal(h.hooks.SessionStart.length, 2);
  assert.equal(h.hooks.SessionStart[0].hooks[0].command, "echo foreign");
  assert(h.hooks.SessionStart[1].hooks[0].command.endsWith(" pull --client codex"));
  assert(h.hooks.Stop[0].hooks[0].command.endsWith(" push --client codex"));
  assert(fs.readdirSync(A.codex).some((f) => f.startsWith("hooks.json.memsync-bak-")));

  assert(fs.existsSync(path.join(A.stateRoot, "memsync.py")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(A.stateRoot, "config.json"), "utf8")).url, B);
  const tok = path.join(A.stateRoot, "token");
  assert.equal(fs.readFileSync(tok, "utf8").trim(), "sekret");
  if (process.platform !== "win32") assert.equal(fs.statSync(tok).mode & 0o777, 0o600);
  assert(!fs.existsSync(path.join(A.claude, "settings.json")), "codex install must not create ~/.claude/settings.json");

  const calls = A.trustCalls();
  assert.equal(calls.length, 1);
  const edit = calls[0].edits[0];
  assert.equal(edit.keyPath, "hooks.state");
  assert.equal(edit.mergeStrategy, "upsert");
  const realHooks = fs.realpathSync(A.hooksFile);
  assert.deepEqual(Object.keys(edit.value).sort(), [`${realHooks}:session_start:1:0`, `${realHooks}:stop:0:0`]);
  assert.equal(edit.value[`${realHooks}:session_start:1:0`].trusted_hash, "sha256:fake-session_start-1-0");
  assert.equal(edit.value[`${realHooks}:stop:0:0`].trusted_hash, "sha256:fake-stop-0-0");

  // Idempotent re-run without --url / --token-stdin reuses existing config and token
  const again = A.install([], { input: "" });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(A.hooks().hooks.SessionStart.length, 2);
  assert.equal(A.hooks().hooks.Stop.length, 1);
});

await t("install rejects invalid hooks.json or non-object hooks with nothing written; missing codex exits 0 with trust instructions", async () => {
  const X = machine();
  fs.mkdirSync(X.codex, { recursive: true });
  fs.writeFileSync(X.hooksFile, "{ bad json");
  assert.notEqual(X.install().status, 0);
  assert.equal(fs.readFileSync(X.hooksFile, "utf8"), "{ bad json");
  assert(!fs.existsSync(X.stateRoot), "nothing written on invalid JSON");

  fs.writeFileSync(X.hooksFile, JSON.stringify({ hooks: ["not-an-object"] }));
  assert.notEqual(X.install().status, 0);
  assert(!fs.existsSync(X.stateRoot), "nothing written on non-object hooks");

  // Missing codex binary: hooks written, exit 0, clear not-trusted message
  const Y = machine();
  const r = Y.install(["--url", B, "--token-stdin"], { input: "sekret\n", env: { MEMSYNC_CODEX_BIN: path.join(TMP, "no-such-codex") } });
  assert.equal(r.status, 0, r.stderr);
  assert(fs.existsSync(Y.hooksFile));
  assert(r.stdout.includes("not trusted yet") && r.stdout.includes("/hooks"), r.stdout);
});

await t("SessionStart in a repo: pulls into Claude native dir, injects global body + project MEMORY.md + paths; status reports codex 0.175.0", async () => {
  const out = A.start(repo, { session: "cx-start" });
  const ctx = A.ctx(out);
  const memPosix = A.mem(repo).split(path.sep).join("/");
  const globalPosix = path.join(A.claude, "CLAUDE.md").split(path.sep).join("/");
  assert(ctx.includes("# Global memory (shared with Claude Code"), ctx.slice(0, 200));
  assert(ctx.includes("- reply in Chinese"), "global body injected");
  assert(ctx.includes(globalPosix), "global file path named");
  assert(!ctx.includes("# Global memory (shared by every project"), "local header stripped from injected body");
  assert(ctx.includes(`This project (${P})`), "project id named");
  assert(ctx.includes(memPosix), "native memory dir named");
  assert(ctx.includes("- [Deploy](deploy.md) — deploy order"), "MEMORY.md injected");
  assert(ctx.trimEnd().endsWith("tell the user the memory was not saved."), "write note closes the context");
  assert(A.read(repo, "deploy.md").includes("build, then migrate"), "files land in Claude native dir");
  assert(A.global().includes("- reply in Chinese"));

  // Check status event recorded cli_version "codex 0.175.0" and auto_memory "n/a"
  const ev = w.sql("SELECT cli_version, auto_memory, event, ok FROM sync_events WHERE session = 'cx-start' ORDER BY id DESC LIMIT 1")[0];
  assert(ev, "status event recorded");
  assert.equal(ev.cli_version, "codex 0.175.0");
  assert.equal(ev.auto_memory, "n/a");
  assert.equal(ev.event, "pull");
  assert.equal(ev.ok, 1);
});

await t("Stop normalizes model-written file (frontmatter + index line + LF) and pushes global edit; Stop prints nothing", async () => {
  A.write(repo, "ci-notes.md", "# CI needs node 22\r\nThe runner image pins node 22.\r\n");
  A.setGlobal(A.global() + "- prefer pnpm\n");
  const r = A.stop(repo, { session: "cx-stop" });
  assert.equal(r.stdout, "", "Stop must print nothing");
  const f = srv();
  const note = f[pd + "ci-notes.md"];
  assert(note, Object.keys(f).join(","));
  assert(note.startsWith('---\nname: ci-notes\ndescription: "CI needs node 22"\nmetadata:\n  type: project\n---\n\n# CI needs node 22\nThe runner image pins node 22.\n'), note);
  assert(!note.includes("\r"));
  assert(f[pd + "MEMORY.md"].includes("- [ci-notes](ci-notes.md) — CI needs node 22"), f[pd + "MEMORY.md"]);
  assert.equal(A.read(repo, "ci-notes.md"), note, "local copy updated to normalized text");
  assert.equal(f["global/CLAUDE.md"], "## Me\n- reply in Chinese\n- prefer pnpm\n");
});

await t("Claude Code and Codex on the same machine share native dir and base with no first-sync renames", async () => {
  // Install local Claude Code mode on the SAME machine (reusing config + token already in ~/.claude/memsync)
  const r = A.py(["install"], { input: "" });
  assert.equal(r.status, 0, r.stderr);
  const claudeWhere = JSON.parse(A.py(["where", repo]).stdout);
  const codexWhere = A.where(repo);
  assert.equal(claudeWhere.memory_dir, codexWhere.memory_dir);
  assert.equal(claudeWhere.state_dir, codexWhere.state_dir);

  // Run Claude Code SessionStart hook from ~/.claude/settings.json with CLAUDE_PROJECT_DIR
  const settings = JSON.parse(fs.readFileSync(path.join(A.claude, "settings.json"), "utf8"));
  const ccPullCmd = settings.hooks.SessionStart.flatMap((g) => g.hooks).find((h) => h.command.includes("memsync.py")).command;
  const ccPushCmd = settings.hooks.Stop.flatMap((g) => g.hooks).find((h) => h.command.includes("memsync.py")).command;
  const ccPull = spawnSync("sh", ["-c", ccPullCmd], {
    cwd: TMP, encoding: "utf8",
    input: JSON.stringify({ cwd: repo, session_id: "cc1", hook_event_name: "SessionStart" }),
    env: A.env({ CLAUDE_PROJECT_DIR: repo }),
  });
  assert.equal(ccPull.status, 0, ccPull.stderr);
  assert.equal(ccPull.stdout, "");
  assert(!A.files(repo).some((f) => f.includes(".local.")), "no first-sync renames: " + A.files(repo).join(","));
  assert(!Object.keys(srv()).some((k) => k.includes(".local.")));

  // Claude Code writes a file and pushes; Codex sees it immediately on next SessionStart
  A.write(repo, "cc-fact.md", "---\nname: cc-fact\ndescription: written by claude\ntype: project\n---\n\nfrom claude\n");
  A.write(repo, "MEMORY.md", A.read(repo, "MEMORY.md") + "- [cc-fact](cc-fact.md) — written by claude\n");
  const ccPush = spawnSync("sh", ["-c", ccPushCmd], {
    cwd: TMP, encoding: "utf8",
    input: JSON.stringify({ cwd: repo, session_id: "cc1", hook_event_name: "Stop" }),
    env: A.env({ CLAUDE_PROJECT_DIR: repo }),
  });
  assert.equal(ccPush.status, 0, ccPush.stderr);
  assert(srv()[pd + "cc-fact.md"]);

  // Codex SessionStart ignores a stray CLAUDE_PROJECT_DIR env var pointing elsewhere and uses hook_in.cwd
  const ctx = A.ctx(A.start(repo, { session: "cx-after-cc", env: { CLAUDE_PROJECT_DIR: otherRepo } }));
  assert(ctx.includes(`This project (${P})`), "used hook cwd, not stray CLAUDE_PROJECT_DIR");
  assert(ctx.includes("cc-fact.md"), "Codex sees Claude Code's memory");

  // Codex adds a global line; reaches server body without header
  A.setGlobal(A.global() + "- added by codex\n");
  assert.equal(A.stop(repo, { session: "cx-g" }).stdout, "");
  assert(srv()["global/CLAUDE.md"].endsWith("- added by codex\n"));
});

await t("non-git workspace: SessionStart has global block and no project block", async () => {
  const ctx = A.ctx(A.start(plain, { session: "cx-plain" }));
  assert(ctx.includes("# Global memory (shared with Claude Code"));
  assert(ctx.includes("- reply in Chinese"));
  assert(!ctx.includes("# Project memory"), "no project block outside git");
});

await t("server unreachable: Stop prints nothing, next SessionStart shows error and local copy; after recovery pending file pushes", async () => {
  const B2 = machine();
  assert.equal(B2.install().status, 0);
  B2.start(repo, { session: "b2-1" });
  const cfgPath = path.join(B2.stateRoot, "config.json");
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, url: "http://127.0.0.1:9" }));

  B2.write(repo, "offline.md", "offline note from codex\n");
  assert.equal(B2.stop(repo, { session: "b2-1" }).stdout, "");
  const ctx = B2.ctx(B2.start(repo, { session: "b2-2" }));
  assert(/Memory sync|记忆同步/.test(ctx), ctx.slice(0, 300));
  assert(ctx.includes("- reply in Chinese"), "local global copy still injected");
  assert(ctx.includes("deploy.md"), "local project copy still injected");

  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  assert.equal(B2.stop(repo, { session: "b2-2" }).stdout, "");
  assert(srv()[pd + "offline.md"], "pending file pushed after recovery");
  assert(srv()[pd + "offline.md"].startsWith("---\nname: offline\n"), "pending file normalized");
});

await t("where, migrate, and uninstall --client codex: only Codex hooks removed, foreign hooks + config.toml + shared state/memory kept", async () => {
  const wh = A.where(repo);
  assert.equal(wh.project, P);
  assert.equal(wh.hooks_file, A.hooksFile);
  assert.equal(wh.synced, true);

  const mig = A.py(["migrate", "--client", "codex"]);
  assert.equal(mig.status, 2);
  assert(mig.stderr.includes("not needed"), mig.stderr);

  const configToml = path.join(A.codex, "config.toml");
  fs.writeFileSync(configToml, '[hooks.state."foo"]\ntrusted_hash = "sha256:abc"\n');
  const ccSettingsBefore = fs.readFileSync(path.join(A.claude, "settings.json"), "utf8");

  const r = A.py(["uninstall", "--client", "codex"]);
  assert.equal(r.status, 0, r.stderr);
  assert(r.stdout.includes("config.toml") && r.stdout.includes("uninstall"), r.stdout);
  assert.deepEqual(A.hooks(), {
    hooks: {
      SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo foreign" }] }],
      PreToolUse: [{ hooks: [{ type: "command", command: "lint" }] }],
    },
  });
  assert.equal(fs.readFileSync(configToml, "utf8"), '[hooks.state."foo"]\ntrusted_hash = "sha256:abc"\n');
  assert.equal(fs.readFileSync(path.join(A.claude, "settings.json"), "utf8"), ccSettingsBefore);
  assert(fs.existsSync(path.join(A.stateRoot, "config.json")), "shared ~/.claude/memsync state kept");
  assert(fs.existsSync(path.join(A.mem(repo), "deploy.md")), "memory files kept");
});

w.stop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
