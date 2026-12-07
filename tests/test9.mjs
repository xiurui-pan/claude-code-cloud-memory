// GET /v1/projects and tools/memsync-ls.py: list every project (files, size, last change, member repos) and
// the global file with the bearer token; the script lists, shows file descriptions, exports and rejects bad input.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { start, up, BACKEND } from "./backend.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LS = path.join(HERE, "..", "tools", "memsync-ls.py");
const PORT = 8991, B = `http://127.0.0.1:${PORT}`;
const w = start({ port: PORT, state: path.join(HERE, ".state9"), vars: { TOKEN_SHA256: crypto.createHash("sha256").update("sekret").digest("hex") } });
console.log("backend:", BACKEND);
await up(PORT);
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; console.log("PASS", n); } catch (e) { fail++; console.log("FAIL", n, e.stack.split("\n").slice(0, 4).join(" | ")); } };

const bearer = { authorization: "Bearer sekret", "content-type": "application/json" };
const post = async (p, b) => (await fetch(B + p, { method: "POST", headers: bearer, body: JSON.stringify(b) })).json();
const A = "github.com/acme/one", Z = "github.com/acme/two";
const note = (name, desc) => `---\nname: ${name}\ndescription: ${desc}\nmetadata:\n  type: project\n---\n\nbody of ${name}\n`;

await post("/v1/resolve", { repos: [{ url: "https://github.com/acme/one.git" }] });
const pushed = await post("/v1/push", { session: "t9", files: [
  { path: `projects/${A}/MEMORY.md`, content: "- [alpha](alpha.md) — first\n", base_sha: null },
  { path: `projects/${A}/alpha.md`, content: note("alpha", "the first note"), base_sha: null },
  { path: `projects/${A}/beta.md`, content: note("beta", "the second note"), base_sha: null },
  { path: `projects/${Z}/MEMORY.md`, content: "- [gamma](gamma.md) — only\n", base_sha: null },
  { path: `projects/${Z}/gamma.md`, content: note("gamma", "标题 with unicode"), base_sha: null },
  { path: "global/CLAUDE.md", content: "## Me\n- global line\n", base_sha: null },
] });
assert(pushed.results.every((r) => r.status === "written"), JSON.stringify(pushed.results));
// a deleted file must not be counted
await post("/v1/push", { session: "t9", files: [{ path: `projects/${A}/beta.md`, content: null, base_sha: w.sql("SELECT sha FROM files WHERE path = 'projects/" + A + "/beta.md'")[0].sha }] });

const run = (args, env = {}) => spawnSync("python3", [LS, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: fs.mkdtempSync(path.join(os.tmpdir(), "t9h-")), MEMSYNC_URL: B, MEMSYNC_TOKEN: "sekret", HTTPS_PROXY: "", HTTP_PROXY: "", https_proxy: "", http_proxy: "", NO_PROXY: "*", ...env } });

await t("/v1/projects needs the token", async () => {
  assert.equal((await fetch(B + "/v1/projects")).status, 401);
});

await t("/v1/projects: projects, repos, live file counts, sizes, global", async () => {
  const r = await (await fetch(B + "/v1/projects", { headers: bearer })).json();
  const byPid = Object.fromEntries(r.projects.map((p) => [p.pid, p]));
  assert.deepEqual(Object.keys(byPid).sort(), [A, Z]);
  assert.equal(byPid[A].files, 2); // MEMORY.md + alpha.md; beta.md was deleted
  assert.equal(byPid[Z].files, 2);
  assert.deepEqual(byPid[A].repos, [A]);
  assert.deepEqual(byPid[Z].repos, []);
  const gamma = Buffer.byteLength(note("gamma", "标题 with unicode")) + Buffer.byteLength("- [gamma](gamma.md) — only\n");
  assert.equal(byPid[Z].bytes, gamma); // bytes, not characters
  assert(byPid[A].modified > 0);
  assert.equal(r.global.files, 1);
  assert.equal(r.global.bytes, Buffer.byteLength("## Me\n- global line\n"));
});

await t("script: table of projects and the global file", async () => {
  const r = run([]);
  assert.equal(r.status, 0, r.stderr);
  assert(r.stdout.includes(A) && r.stdout.includes(Z) && r.stdout.includes("(global CLAUDE.md)"), r.stdout);
  assert(!r.stdout.includes("sekret") && !r.stderr.includes("sekret"));
});

await t("script --files: descriptions, no index files; -p limits to one project", async () => {
  let r = run(["--files"]);
  assert.equal(r.status, 0, r.stderr);
  assert(r.stdout.includes("the first note") && r.stdout.includes("标题 with unicode"), r.stdout);
  assert(!r.stdout.includes("beta.md") && !r.stdout.includes("/MEMORY.md"), r.stdout);
  r = run(["--files", "-p", Z]);
  assert(r.stdout.includes("gamma.md") && !r.stdout.includes("alpha.md"), r.stdout);
});

await t("script --export writes every file under its server path, global included", async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "t9x-"));
  const r = run(["--export", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(out, "projects", A, "alpha.md"), "utf8"), note("alpha", "the first note"));
  assert.equal(fs.readFileSync(path.join(out, "global", "CLAUDE.md"), "utf8"), "## Me\n- global line\n");
  assert(!fs.existsSync(path.join(out, "projects", A, "beta.md")));
});

await t("script --json is the server answer; unknown project, wrong token and a missing URL fail cleanly", async () => {
  assert.equal(JSON.parse(run(["--json"]).stdout).projects.length, 2);
  let r = run(["--files", "-p", "github.com/acme/nope"]);
  assert.equal(r.status, 1); assert(r.stderr.includes("unknown project id"), r.stderr);
  r = run([], { MEMSYNC_TOKEN: "badtoken123" });
  assert.equal(r.status, 1); assert(r.stderr.includes("401") && !r.stderr.includes("badtoken123"), r.stderr);
  r = run([], { MEMSYNC_URL: "" });
  assert.equal(r.status, 1); assert(r.stderr.includes("no server URL"), r.stderr);
});

await t("script reads the URL and token from the client state dir", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "t9s-"));
  fs.mkdirSync(path.join(home, ".claude", "memsync"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "memsync", "config.json"), JSON.stringify({ url: B }));
  fs.writeFileSync(path.join(home, ".claude", "memsync", "token"), "﻿sekret\n");
  const r = run([], { HOME: home, MEMSYNC_URL: "", MEMSYNC_TOKEN: "" });
  assert.equal(r.status, 0, r.stderr);
  assert(r.stdout.includes(A), r.stdout);
});

w.stop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
