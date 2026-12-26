// A session that was open before ask-kit was upgraded keeps the server it started with. The next answer
// says so, once for each version: after a plugin update (a folder per version, installed_plugins.json
// names the one in use) and after an npm upgrade (the files are replaced in place). Scripted backend.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fakeBackend } from "./fixtures/shot-kit/fake-backend.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
const { newerInstalled } = await import("../src/installed.mjs");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-installed-")));
const plugins = path.join(tmp, "plugins");
const install = (root, v) => (fs.mkdirSync(root, { recursive: true }), fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: v })), root);
const record = (...entries) => fs.writeFileSync(path.join(plugins, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "ask-kit@temet-ai": entries, "lantern@temet-ai": [{ version: "7.0.0", installPath: "/x" }] } }));
const cached = (v) => path.join(plugins, "cache", "temet-ai", "ask-kit", v);

let fake;
let held = null; // while set, the backend holds its reply until `release`
let release;
try {
  // ---- Which version is installed ----
  const npm = install(path.join(tmp, "npm"), "1.0.0");
  assert.equal(newerInstalled(npm, "1.0.0"), null);
  install(npm, "1.1.0");
  assert.deepEqual(newerInstalled(npm, "1.0.0"), { version: "1.1.0", plugin: false });
  const old = install(cached("1.0.0"), "1.0.0");
  assert.equal(newerInstalled(old, "1.0.0"), null, "no record to read");
  record({ version: "1.0.0", installPath: old });
  assert.equal(newerInstalled(old, "1.0.0"), null);
  record({ version: "1.1.0", installPath: install(cached("1.1.0"), "1.1.0") });
  assert.deepEqual(newerInstalled(old, "1.0.0"), { version: "1.1.0", plugin: true });
  // Other projects can have an install of their own; the session's project comes before the user's.
  const forYard = (v) => ({ scope: "local", projectPath: path.join(tmp, "yard"), version: v, installPath: cached(v) });
  const forUser = (v) => ({ scope: "user", version: v, installPath: cached(v) });
  const yard = path.join(tmp, "yard", "cells");
  record(forYard("0.9.0"), forUser("1.1.0"));
  assert.equal(newerInstalled(old, "1.0.0", tmp).version, "1.1.0", "another project's install is not this session's");
  assert.equal(newerInstalled(old, "1.0.0", yard).version, "0.9.0");
  record(forYard("1.0.0"), forUser("1.1.0"));
  assert.equal(newerInstalled(old, "1.0.0", yard), null, "this project stays on the running version");
  assert.equal(newerInstalled(old, "1.0.0", tmp).version, "1.1.0");
  record(forYard("1.1.0"));
  assert.equal(newerInstalled(old, "1.0.0", tmp), null, "installed for another project only");
  record();
  assert.equal(newerInstalled(old, "1.0.0"), null, "uninstalled");
  fs.rmSync(old, { recursive: true });
  assert.equal(newerInstalled(old, "1.0.0"), null, "its folder is gone");

  // ---- A running server ----
  const root = cached(version);
  fs.mkdirSync(root, { recursive: true });
  for (const f of ["bin", "src", "domains", "kits", "package.json"]) fs.cpSync(path.join(REPO, f), path.join(root, f), { recursive: true });
  fs.symlinkSync(path.join(REPO, "node_modules"), path.join(root, "node_modules"));
  record({ version, installPath: root });
  const config = path.join(tmp, "config");
  fs.cpSync(path.join(REPO, "test", "fixtures", "shot-kit"), path.join(config, "kits", "watch"), { recursive: true });
  fake = await fakeBackend([() => ({ answer: "Angua is on duty.", until: held })]);
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "fake", list: { fake: fake.backend } }, domains: { watch: {} }, router: false }));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, "bin", "ask-kit.mjs"), "serve"], env: { ...process.env, ASK_KIT_CONFIG: config, ASK_KIT_STATE: path.join(tmp, "state"), ASK_KIT_SESSION: "installed" }, stderr: "inherit" }));
  const ask = async (args = { question: "who is on duty?" }) => (await client.callTool({ name: "ask", arguments: args })).content.map((c) => c.text).join("\n");
  assert.equal(await ask(), "Angua is on duty.");
  record({ version: "99.0.0", installPath: cached("99.0.0") });
  // A cancelled ask reaches nobody, so the line waits for the next answer.
  held = new Promise((r) => (release = r));
  const cancel = new AbortController();
  const cancelled = client.callTool({ name: "ask", arguments: { question: "who is on duty?" } }, undefined, { signal: cancel.signal }).catch(() => "cancelled");
  for (const before = fake.requests.length; fake.requests.length === before; ) await new Promise((r) => setTimeout(r, 20));
  cancel.abort();
  assert.equal(await cancelled, "cancelled");
  await new Promise((r) => setTimeout(r, 300));
  release();
  held = null;
  assert.doesNotMatch(await ask({ do: "watch.duty", params: { post: "Cable Street" } }), /99\.0\.0/, "a script's result is passed on as it is");
  assert.equal(await ask(), `Angua is on duty.\n\n[ask-kit 99.0.0 is installed, and this session still runs ${version}: /reload-plugins or a new session loads it]`);
  assert.equal(await ask(), "Angua is on duty.", "said once");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")), version: "99.1.0" }));
  assert.match(await ask(), /\[ask-kit 99\.1\.0 is installed, and this session still runs \S+: restarting the agent loads it\]$/, "and again for the next version");
  await client.close();
} finally {
  await fake?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ok");
process.exit(0);
