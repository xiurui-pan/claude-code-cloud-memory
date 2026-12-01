// Antigravity mode (`--client agy`): install writes the plugin (hooks.json, always-on rule that inlines the global
// memory, client copy) and the write_file permission; SessionStart injects the project memory as an Antigravity
// system message; Gemini-style writes (no frontmatter, no index line, CRLF, a disturbed header) are normalized before
// push; Claude Code and Antigravity read and write the same server files. Real hooks against the server under test;
// every "machine" is its own HOME.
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
const PORT = 8971, B = `http://127.0.0.1:${PORT}`;
const w = start({ port: PORT, state: path.join(HERE, ".state8"), vars: { TOKEN_SHA256: crypto.createHash("sha256").update("sekret").digest("hex") } });
console.log("backend:", BACKEND);
await up(PORT);
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; console.log("PASS", n); } catch (e) { fail++; console.log("FAIL", n, e.stack.split("\n").slice(0, 4).join(" | ")); } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "t8-"));
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" });
function mkrepo(dir, origin) { fs.mkdirSync(dir, { recursive: true }); git(dir, "init", "-q"); if (origin) git(dir, "remote", "add", "origin", origin); return dir; }
const srv = () => Object.fromEntries(w.sql("SELECT path, content FROM files WHERE deleted = 0 ORDER BY path").map((r) => [r.path, r.content]));
const P = "github.com/acme/agyproj", pd = `projects/${P}/`;

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MEMSYNC_|CLAUDE_|GEMINI_)/.test(k)));
cleanEnv.HTTPS_PROXY = cleanEnv.HTTP_PROXY = cleanEnv.https_proxy = cleanEnv.http_proxy = ""; cleanEnv.NO_PROXY = "*";

let mn = 0;
function machine() {
  const home = fs.mkdtempSync(path.join(TMP, `m${++mn}-`));
  const g = path.join(home, ".gemini");
  const m = { home, g, root: path.join(g, "claude-memory"), plugin: path.join(g, "config", "plugins", "claude-memory") };
  m.mem = path.join(m.root, "memory");
  m.env = (extra = {}) => ({ ...cleanEnv, HOME: home, USERPROFILE: home, ...extra });
  m.py = (args, { input = "", env = {} } = {}) => spawnSync("python3", [CLIENT, ...args], { cwd: TMP, encoding: "utf8", input, env: m.env(env) });
  m.install = () => m.py(["install", "--client", "agy", "--url", B, "--token-stdin"], { input: "sekret\n" });
  // Run the hook as Antigravity does: the command from the plugin's hooks.json, camelCase JSON on stdin, cwd = plugin root.
  m.hook = (event, ws, { conv = "c1", extra = {} } = {}) => {
    const hooks = JSON.parse(fs.readFileSync(path.join(m.plugin, "hooks.json"), "utf8"))["claude-memory"];
    const cmd = hooks[event][0].command;
    const input = JSON.stringify({ conversationId: conv, cwd: ws, workspacePaths: ws ? [ws] : [], hookEventName: event, modelName: "gemini", ...extra });
    const r = spawnSync("sh", ["-c", cmd], { cwd: m.plugin, encoding: "utf8", input, env: m.env() });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  m.start = (ws, o) => m.hook("SessionStart", ws, o);
  m.stop = (ws, o) => m.hook("Stop", ws, { ...o, extra: { fullyIdle: true } });
  m.ctx = (out) => (out.injectSteps || []).map((s) => s.systemMessage.systemMessage).join("\n");
  m.pdir = (pid = P) => path.join(m.mem, "projects", ...pid.split("/"));
  m.read = (rel, pid) => fs.readFileSync(path.join(m.pdir(pid), rel), "utf8");
  m.write = (rel, text, pid) => { const f = path.join(m.pdir(pid), rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  m.global = () => fs.readFileSync(path.join(m.mem, "CLAUDE.md"), "utf8");
  m.setGlobal = (t) => fs.writeFileSync(path.join(m.mem, "CLAUDE.md"), t);
  return m;
}
// a Claude Code cloud-style writer: pushes straight to the server like the cloud client does
const push = async (files) => {
  const r = await fetch(`${B}/v1/push`, { method: "POST", headers: { authorization: "Bearer sekret", "content-type": "application/json" }, body: JSON.stringify({ session: "cc", files }) });
  assert.equal(r.status, 200);
  return r.json();
};
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

const repo = mkrepo(path.join(TMP, "ws", "agyproj"), "git@github.com:acme/agyproj.git");
const plain = path.join(TMP, "ws", "plain"); fs.mkdirSync(plain, { recursive: true });

// seed: Claude Code already has global and project memory
await push([
  { path: "global/CLAUDE.md", content: "## Me\n- reply in Chinese\n", base_sha: null },
  { path: pd + "MEMORY.md", content: "- [Deploy](deploy.md) — deploy order\n", base_sha: null },
  { path: pd + "deploy.md", content: "---\nname: deploy\ndescription: deploy order\nmetadata:\n  type: project\n---\n\nbuild, then migrate\n", base_sha: null },
]);

const A = machine();

await t("install writes the plugin, the always-on rule, the permission; keeps existing settings; validates JSON first", async () => {
  fs.mkdirSync(path.join(A.g, "antigravity-cli"), { recursive: true });
  fs.writeFileSync(path.join(A.g, "antigravity-cli", "settings.json"), JSON.stringify({ model: "x", permissions: { allow: ["command(ls)"] } }));
  const r = A.install(); assert.equal(r.status, 0, r.stderr);
  const plugin = JSON.parse(fs.readFileSync(path.join(A.plugin, "plugin.json"), "utf8"));
  assert.equal(plugin.name, "claude-memory");
  const hooks = JSON.parse(fs.readFileSync(path.join(A.plugin, "hooks.json"), "utf8"))["claude-memory"];
  assert.deepEqual(Object.keys(hooks).sort(), ["SessionStart", "Stop"]);
  assert(hooks.SessionStart[0].command.endsWith(" pull --client agy") && hooks.Stop[0].command.endsWith(" push --client agy"));
  assert(hooks.SessionStart[0].command.includes(path.join(A.plugin, "memsync.py")));
  assert(fs.existsSync(path.join(A.plugin, "memsync.py")));
  const rule = fs.readFileSync(path.join(A.plugin, "rules", "AGENTS.md"), "utf8");
  assert.equal(rule, `@[Global memory, shared with Claude Code](${path.join(A.mem, "CLAUDE.md")})\n`);
  assert(A.global().startsWith("# Global memory (shared with Claude Code"), "global file exists before the first pull");
  const s = JSON.parse(fs.readFileSync(path.join(A.g, "antigravity-cli", "settings.json"), "utf8"));
  assert.equal(s.model, "x");
  assert.deepEqual(s.permissions.allow, ["command(ls)", `write_file(${A.mem})`]);
  assert(fs.readdirSync(path.join(A.g, "antigravity-cli")).some((f) => f.startsWith("settings.json.memsync-bak-")));
  const again = A.install(); assert.equal(again.status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(A.g, "antigravity-cli", "settings.json"), "utf8")).permissions.allow.length, 2, "idempotent");
  // invalid settings: nothing written
  const X = machine();
  fs.mkdirSync(path.join(X.g, "antigravity-cli"), { recursive: true });
  fs.writeFileSync(path.join(X.g, "antigravity-cli", "settings.json"), "{bad");
  const bad = X.install(); assert.notEqual(bad.status, 0); assert(!fs.existsSync(X.plugin));
});

await t("SessionStart in a repo: pulls, injects MEMORY.md and the writing rules with the project dir; global file gets the server body", async () => {
  const out = A.start(repo);
  const ctx = A.ctx(out);
  assert(ctx.includes(`This project (${P})`), ctx.slice(0, 200));
  assert(ctx.includes(A.pdir().split(path.sep).join("/")));
  assert(ctx.includes("- [Deploy](deploy.md) — deploy order"));
  assert(ctx.includes(path.join(A.mem, "CLAUDE.md").split(path.sep).join("/")), "names the global file");
  assert.equal(A.read("deploy.md").includes("build, then migrate"), true);
  const g = A.global();
  assert(g.startsWith("# Global memory (shared with Claude Code") && g.endsWith("## Me\n- reply in Chinese\n"));
  // the rules of this first turn were read before the hook filled the global file: the message carries the body
  assert(ctx.includes("# Global memory (just synced") && ctx.includes("- reply in Chinese"));
  const again = A.ctx(A.start(repo, { conv: "c1b" }));
  assert(!again.includes("# Global memory (just synced"), "unchanged global file: the rule copy is current");
});

await t("Stop pushes a Gemini-style file: frontmatter and index line added, CRLF arrives as LF; server copy matches", async () => {
  A.write("ci-notes.md", "# CI needs node 22\r\nThe runner image pins node 22.\r\n");
  const out = A.stop(repo);
  assert.deepEqual(out, {});
  const f = srv();
  const note = f[pd + "ci-notes.md"];
  assert(note, Object.keys(f).join(","));
  assert(note.startsWith('---\nname: ci-notes\ndescription: "CI needs node 22"\nmetadata:\n  type: project\n---\n\n# CI needs node 22\nThe runner image pins node 22.\n'), note);
  assert(!note.includes("\r"));
  assert(f[pd + "MEMORY.md"].includes('- [ci-notes](ci-notes.md) — CI needs node 22'), f[pd + "MEMORY.md"]);
  assert(f[pd + "MEMORY.md"].startsWith("- [Deploy](deploy.md) — deploy order\n"), "existing lines kept in place");
  assert.equal(A.read("ci-notes.md"), note, "local file rewritten to the normalized text");
});

await t("a file with frontmatter and an index line is pushed as written", async () => {
  const text = "---\nname: style\ndescription: code style\nmetadata:\n  type: feedback\n---\n\nuse tabs\n";
  A.write("style.md", text);
  A.write("MEMORY.md", A.read("MEMORY.md") + "- [Style](./style.md) — code style\n");
  A.stop(repo);
  const f = srv();
  assert.equal(f[pd + "style.md"], text);
  assert.equal((f[pd + "MEMORY.md"].match(/style\.md/g) || []).length, 1, "no duplicate index line for a ./ link");
});

await t("global memory: an edit pushes only the body; a disturbed header is repaired; CC's edits show up in the next turn's file", async () => {
  A.setGlobal(A.global() + "- prefer pnpm\n");
  A.stop(repo);
  let g = srv()["global/CLAUDE.md"];
  assert.equal(g, "## Me\n- reply in Chinese\n- prefer pnpm\n");
  // Gemini rewrote the file on Windows: CRLF, the title line of the header gone, the blank line after it gone
  const lines = A.global().split("\n").slice(1).filter((l, i, a) => !(l === "" && a[i - 1] && a[i - 1].endsWith("instead.")));
  A.setGlobal(lines.join("\r\n") + "- no emojis\r\n");
  A.stop(repo);
  g = srv()["global/CLAUDE.md"];
  assert.equal(g, "## Me\n- reply in Chinese\n- prefer pnpm\n- no emojis\n", JSON.stringify(g));
  assert(A.global().startsWith("# Global memory (shared with Claude Code") && A.global().endsWith("instead.\n\n## Me\n- reply in Chinese\n- prefer pnpm\n- no emojis\n"), "header repaired");
  // Claude Code adds a line; the next SessionStart (another conversation) brings it into the inlined file
  await push([{ path: "global/CLAUDE.md", content: g + "- from cloud\n", base_sha: sha(g), added_lines: ["- from cloud"], removed_lines: [] }]);
  A.start(repo, { conv: "c2" });
  assert(A.global().endsWith("- from cloud\n"));
});

await t("concurrent edits to MEMORY.md from Claude Code and Gemini merge without loss", async () => {
  const cur = srv()[pd + "MEMORY.md"];
  await push([{ path: pd + "MEMORY.md", content: cur + "- [Cloud](cloud.md) — from cloud\n", base_sha: sha(cur), added_lines: ["- [Cloud](cloud.md) — from cloud"], removed_lines: [] },
              { path: pd + "cloud.md", content: "---\nname: cloud\ndescription: from cloud\nmetadata:\n  type: project\n---\n\nx\n", base_sha: null }]);
  A.write("gem.md", "---\nname: gem\ndescription: from gemini\nmetadata:\n  type: project\n---\n\ny\n");
  A.write("MEMORY.md", A.read("MEMORY.md") + "- [Gem](gem.md) — from gemini\n");
  A.stop(repo);
  const idx = srv()[pd + "MEMORY.md"];
  assert(idx.includes("cloud.md") && idx.includes("gem.md") && idx.includes("deploy.md"), idx);
  A.start(repo, { conv: "c3" });
  assert(A.read("MEMORY.md").includes("cloud.md") && fs.existsSync(path.join(A.pdir(), "cloud.md")));
});

await t("non-git workspace: no project message, global still syncs; no workspacePaths falls back to cwd", async () => {
  const out = A.start(plain, { conv: "c4" });
  assert.deepEqual(out, {});
  const r = spawnSync("sh", ["-c", JSON.parse(fs.readFileSync(path.join(A.plugin, "hooks.json"), "utf8"))["claude-memory"].SessionStart[0].command],
    { cwd: A.plugin, encoding: "utf8", input: JSON.stringify({ conversationId: "c5", cwd: repo, hookEventName: "SessionStart" }), env: A.env() });
  assert(A.ctx(JSON.parse(r.stdout)).includes(`This project (${P})`));
});

await t("server unreachable: SessionStart still injects the local copy plus the error; Stop stays {} and the error shows next start", async () => {
  const B2 = machine();
  fs.mkdirSync(path.join(B2.g, "antigravity-cli"), { recursive: true });
  assert.equal(B2.install().status, 0);
  B2.start(repo);
  const cfgPath = path.join(B2.root, "config.json");
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, url: "http://127.0.0.1:9" }));
  B2.write("offline.md", "offline note\n");
  assert.deepEqual(B2.stop(repo), {});
  const ctx = B2.ctx(B2.start(repo, { conv: "c9" }));
  assert(/Memory sync|记忆同步/.test(ctx), ctx.slice(0, 300));
  assert(ctx.includes("deploy.md"), "local copy still injected");
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  B2.stop(repo);
  assert(srv()[pd + "offline.md"], "pending file pushed after recovery");
});

await t("a token piped with a BOM (Windows PowerShell 5.1) works; a bad token file never lands in the log", async () => {
  const C = machine();
  fs.mkdirSync(path.join(C.g, "antigravity-cli"), { recursive: true });
  const r = C.py(["install", "--client", "agy", "--url", B, "--token-stdin"], { input: "\ufeffsekret\r\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(C.root, "token"), "utf8"), "sekret\n");
  assert(C.ctx(C.start(repo)).includes("deploy.md"));
  fs.writeFileSync(path.join(C.root, "token"), "\ufeffsekret\n");  // a BOM written by an editor
  C.write("bom.md", "x\n"); C.stop(repo);
  assert(srv()[pd + "bom.md"]);
  fs.writeFileSync(path.join(C.root, "token"), "sekrét-ü\n");
  const ctx = C.ctx(C.start(repo, { conv: "c7" }));
  assert(/Memory sync|记忆同步/.test(ctx));
  const logText = fs.readFileSync(path.join(C.root, "sync.log"), "utf8");
  assert(!logText.includes("sekr"), logText);
});

await t("where and uninstall: plugin and permission removed, memory copy kept unless --purge", async () => {
  const wh = JSON.parse(A.py(["where", repo, "--client", "agy"]).stdout);
  assert.equal(wh.project, P); assert.equal(wh.memory_dir, A.pdir());
  let r = A.py(["uninstall", "--client", "agy"]); assert.equal(r.status, 0, r.stderr);
  assert(!fs.existsSync(A.plugin));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(A.g, "antigravity-cli", "settings.json"), "utf8")).permissions.allow, ["command(ls)"]);
  assert(fs.existsSync(path.join(A.pdir(), "deploy.md")));
  r = A.py(["uninstall", "--client", "agy", "--purge"]); assert.equal(r.status, 0);
  assert(!fs.existsSync(A.root));
});

w.stop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
