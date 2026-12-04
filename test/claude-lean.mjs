// The claude-cli investigator runs lean: its own system prompt (the domain's instructions and how to
// work the REPL), no built-in tools, no skills, none of the person's settings files, and only the
// settings' env block passed on (without plugin folders). `isolate: false` keeps the old call.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLAUDE_LEAN, claudeSettingsEnv } from "../src/claude-cli.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-claude-lean-"));
const config = path.join(tmp, "config");
const state = path.join(tmp, "state");
fs.mkdirSync(config);

// The person's Claude Code settings: hooks and plugins that must stay out, an env block that must not.
const claudeDir = path.join(tmp, "claude");
fs.mkdirSync(claudeDir);
fs.writeFileSync(path.join(claudeDir, "settings.json"), JSON.stringify({
  env: { HTTPS_PROXY: "http://proxy.ankh-morpork.invalid:3128", NODE_EXTRA_CA_CERTS: "/etc/watch-house/ca.pem", CLAUDE_CODE_PLUGIN_DIRS: "/opt/unseen-university/plugins", PORT: 8080 },
  hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo the Patrician is watching" }] }] },
  enabledPlugins: { "clacks@guild": true },
}));

assert.deepEqual(claudeSettingsEnv(claudeDir), { HTTPS_PROXY: "http://proxy.ankh-morpork.invalid:3128", NODE_EXTRA_CA_CERTS: "/etc/watch-house/ca.pem" }, "the env block without plugin folders or non-strings");
assert.deepEqual(claudeSettingsEnv(path.join(tmp, "nowhere")), {}, "no settings file, no env");

// A stand-in for the claude CLI that records each call's arguments and environment.
const calls = path.join(tmp, "calls.jsonl");
const fakeClaude = path.join(tmp, "claude-fake.cjs");
fs.writeFileSync(fakeClaude, `#!${process.execPath}
const fs = require("fs");
const a = process.argv.slice(2);
const at = (f) => a[a.indexOf(f) + 1];
const sys = a.includes("--system-prompt-file") ? fs.readFileSync(at("--system-prompt-file"), "utf8") : null;
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: a, sys, proxy: process.env.HTTPS_PROXY ?? null, plugins: process.env.CLAUDE_CODE_PLUGIN_DIRS ?? null }) + "\\n");
const warm = !a.includes("--resume");
console.log(JSON.stringify({ session_id: warm ? "warm-vimes" : "fork-carrot", result: warm ? "ready" : "Sergeant Colon keeps the duty roster.", is_error: false, total_cost_usd: 0, num_turns: 1, usage: {} }));
`, { mode: 0o755 });

const writeConfig = (isolate) => fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({
  version: 1,
  sources: [],
  backends: { default: "haiku", list: { haiku: { kind: "claude-cli", bin: fakeClaude, model: "haiku", ...(isolate === false ? { isolate: false } : {}) } } },
  domains: { sessions: {} },
}));
const env = { ...process.env, ASK_KIT_CONFIG: config, ASK_KIT_STATE: state, ASK_KIT_DOMAIN: "sessions", ASK_KIT_SESSION: "claude-lean-test", CLAUDE_CONFIG_DIR: claudeDir };
delete env.HTTPS_PROXY;
delete env.CLAUDE_CODE_PLUGIN_DIRS;
async function askOnce(question) {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src/server.mjs")], env, stderr: "inherit" }));
  const r = await c.callTool({ name: "ask", arguments: { question, early: false } });
  await c.close();
  return r.content.map((x) => x.text).join("\n");
}
const read = () => fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l));

// 1. Lean: the warm call and the fork both get the lean flags, the system prompt file and the env.
writeConfig();
assert.match(await askOnce("who keeps the duty roster at the Watch House?"), /Sergeant Colon/);
let seen = read();
assert.equal(seen.length, 2, "a warm call and the question");
for (const c of seen) {
  for (let i = 0; i < CLAUDE_LEAN.length; i += 2) assert.equal(c.args[c.args.indexOf(CLAUDE_LEAN[i]) + 1], CLAUDE_LEAN[i + 1], `${CLAUDE_LEAN[i]} ${JSON.stringify(CLAUDE_LEAN[i + 1])}`);
  assert.ok(c.args.includes("--disable-slash-commands"));
  assert.ok(c.args.includes("--strict-mcp-config"));
  assert.ok(!c.args.includes("--append-system-prompt-file"), "Claude Code's own system prompt is replaced, not added to");
  assert.ok(!c.args.includes("--disallowedTools"), "no built-in tools to deny");
  assert.match(c.sys, /You work by calling the `repl` tool/, "the system prompt says how to work the REPL");
  assert.ok(c.sys.startsWith(fs.readFileSync(path.join(ROOT, "domains/sessions/instructions.md"), "utf8")), "and starts with the domain's instructions");
  assert.equal(c.proxy, "http://proxy.ankh-morpork.invalid:3128", "the settings' proxy reaches the CLI");
  assert.equal(c.plugins, null, "plugin folders do not");
}
assert.ok(seen[1].args.includes("--fork-session") && seen[1].args.includes("warm-vimes"), "the question forks the warm session");

// 2. `isolate: false` keeps the person's Claude Code setup: the old flags, re-warmed.
fs.rmSync(calls);
writeConfig(false);
await askOnce("who keeps the duty roster at the Watch House?");
seen = read();
assert.equal(seen.length, 2, "a changed backend re-warms");
for (const c of seen) {
  assert.ok(c.args.includes("--append-system-prompt-file") && c.args.includes("--disallowedTools"));
  for (const f of ["--system-prompt-file", "--tools", "--setting-sources", "--disable-slash-commands"]) assert.ok(!c.args.includes(f), `no ${f}`);
  assert.equal(c.proxy, null, "the CLI reads the settings itself");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
