// opencode mode (`--client opencode`): install writes a plugin into opencode's config dir; the plugin is driven here
// with a fake plugin context (context hook + session events) in its own node process, against the server under test.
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
const PORT = 8983, B = `http://127.0.0.1:${PORT}`;
const w = start({ port: PORT, state: path.join(HERE, ".state11"), vars: { TOKEN_SHA256: crypto.createHash("sha256").update("sekret").digest("hex") } });
console.log("backend:", BACKEND);
await up(PORT);
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; console.log("PASS", n); } catch (e) { fail++; console.log("FAIL", n, e.stack.split("\n").slice(0, 4).join(" | ")); } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "t11-"));
const home = path.join(TMP, "home");
const repo = path.join(TMP, "ws", "ocproj");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(repo, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: repo });
spawnSync("git", ["remote", "add", "origin", "git@github.com:acme/ocproj.git"], { cwd: repo });
const srv = () => Object.fromEntries(w.sql("SELECT path, content FROM files WHERE deleted = 0 ORDER BY path").map((r) => [r.path, r.content]));
const pd = "projects/github.com/acme/ocproj/";

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MEMSYNC_|CLAUDE_|CODEX_|GEMINI_|OPENCODE_|XDG_)/.test(k)));
Object.assign(env, { HOME: home, USERPROFILE: home, HTTP_PROXY: "", HTTPS_PROXY: "", http_proxy: "", https_proxy: "", NO_PROXY: "*" });
const py = (args, input = "") => spawnSync("python3", [CLIENT, ...args], { cwd: TMP, encoding: "utf8", input, env });
const plugin = path.join(home, ".config", "opencode", "plugins", "memsync.js");

const seed = await fetch(`${B}/v1/push`, {
  method: "POST", headers: { authorization: "Bearer sekret", "content-type": "application/json" },
  body: JSON.stringify({ session: "seed", files: [
    { path: "global/CLAUDE.md", content: "## Me\n- reply in Chinese\n", base_sha: null },
    { path: pd + "MEMORY.md", content: "- [Deploy](deploy.md) — deploy order\n", base_sha: null },
    { path: pd + "deploy.md", content: "---\nname: deploy\ndescription: deploy order\nmetadata:\n  type: project\n---\n\nbuild, then migrate\n", base_sha: null },
  ] }),
});
assert.equal(seed.status, 200);

await t("install writes the plugin, config and private token; no other client's settings are touched", async () => {
  const r = py(["install", "--client", "opencode", "--url", B, "--token-stdin"], "sekret\n");
  assert.equal(r.status, 0, r.stderr);
  assert(!r.stdout.includes("sekret"));
  assert(fs.readFileSync(plugin, "utf8").includes('id: "memsync"'));
  assert.equal(fs.readFileSync(path.join(home, ".claude", "memsync", "token"), "utf8").trim(), "sekret");
  assert(!fs.existsSync(path.join(home, ".claude", "settings.json")));
  assert(!fs.existsSync(path.join(home, ".codex")));
});

// Two model requests in one session, then the end of the turn; a second, unknown session's event is ignored.
const driver = path.join(TMP, "driver.mjs");
fs.writeFileSync(driver, `
import fs from "node:fs";
const plugin = (await import("./plugin.mjs")).default;
let hook, gets = 0, emit;
const events = new Promise((r) => (emit = r));
await plugin.setup({
  session: { hook: async (_, f) => (hook = f), get: async () => (gets++, { location: { directory: ${JSON.stringify(repo)} } }) },
  event: { subscribe: async function* () { yield* await events; } },
});
const ask = async () => { const e = { sessionID: "ses_a", system: [] }; await hook(e); return e.system.map((p) => p.text).join("\\n"); };
const first = await ask(), second = await ask();
const index = first.match(/memory directory, shared with Claude Code and synced after every reply: (.*)\\/\\n/)[1];
fs.writeFileSync(index + "/port.md", "the staging port is 4471\\n");
emit([{ type: "session.execution.succeeded", data: { sessionID: "ses_other" } }, { type: "session.execution.succeeded", data: { sessionID: "ses_a" } }]);
console.log(JSON.stringify({ first, second, gets }));
`);

await t("plugin: one pull per session injects global + project memory on every request; turn end pushes", async () => {
  fs.copyFileSync(plugin, path.join(TMP, "plugin.mjs"));
  const r = spawnSync(process.execPath, [driver], { cwd: TMP, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.gets, 1);
  assert.equal(out.first, out.second);
  assert(out.first.includes("reply in Chinese"), "global memory changed by this pull is included");
  assert(out.first.includes("[Deploy](deploy.md)"), out.first);
  // The push is detached and outlives the plugin's process.
  for (let i = 0; i < 100 && !srv()[pd + "port.md"]; i++) await new Promise((res) => setTimeout(res, 100));
  assert(srv()[pd + "port.md"]?.includes("4471"), Object.keys(srv()).join(","));
  assert(srv()[pd + "MEMORY.md"].includes("port.md"), "index line added for the model-written file");
  const log = fs.readFileSync(path.join(home, ".claude", "memsync", "sync.log"), "utf8");
  assert.equal(log.match(/push ok/g).length, 1, log);
});

await t("pull output leaves out global memory that opencode already loaded from CLAUDE.md", async () => {
  const r = py(["pull", "--client", "opencode"], JSON.stringify({ session_id: "ses_b", cwd: repo }));
  const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  assert(ctx.includes("[Deploy](deploy.md)") && !ctx.includes("reply in Chinese"), ctx);
});

await t("a global AGENTS.md replaces CLAUDE.md in opencode, so pull hands back the whole global memory", async () => {
  fs.writeFileSync(path.join(home, ".config", "opencode", "AGENTS.md"), "my opencode rules\n");
  const r = py(["pull", "--client", "opencode"], JSON.stringify({ session_id: "ses_c", cwd: repo }));
  const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  assert(ctx.includes("reply in Chinese") && ctx.includes("# Global memory"), ctx);
});

await t("uninstall removes the plugin only", async () => {
  const r = py(["uninstall", "--client", "opencode"]);
  assert.equal(r.status, 0, r.stderr);
  assert(!fs.existsSync(plugin));
  assert(fs.existsSync(path.join(home, ".claude", "memsync", "token")));
});

w.stop();
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
