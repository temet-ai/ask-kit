// An investigator's REPL works in its caller's folder, though the claude CLI that starts it runs in
// the warm folder: the question's REPL is given ASK_KIT_CALLER_CWD and changes to it before the kit
// loads, so `sh` and relative paths reach the caller's files. The warm session works for no caller
// and gets none.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-caller-cwd-")));
const config = path.join(tmp, "config");
const state = path.join(tmp, "state");
const watchHouse = path.join(tmp, "watch-house");
fs.mkdirSync(config);
fs.mkdirSync(watchHouse);
fs.writeFileSync(path.join(watchHouse, "roster.txt"), "Sergeant Colon\n");

// 1. The REPL server itself: given the caller's folder, its shell runs there.
fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "x", list: { x: { kind: "api", preset: "ollama", model: "none" } } }, domains: { sessions: {} } }));
const base = { ...process.env, ASK_KIT_CONFIG: config, ASK_KIT_STATE: state, ASK_KIT_DOMAIN: "sessions" };
const inner = new Client({ name: "test", version: "0" });
await inner.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src/server.mjs")], env: { ...base, ASK_KIT_SESSION: "cwd-inner", ASK_KIT_INNER: "1", ASK_KIT_ACT: "1", ASK_KIT_CALLER_CWD: watchHouse }, cwd: os.tmpdir(), stderr: "inherit" }));
const r = await inner.callTool({ name: "repl", arguments: { code: '(await sh("pwd; cat roster.txt; env | grep -c ^ASK_KIT_CALLER_CWD=")).out' } });
assert.equal(r.content[0].text.split("\n\n")[0].trimEnd(), `${watchHouse}\nSergeant Colon\n0`, "sh runs in the caller's folder, and programs it starts do not see the variable");
await inner.close();

// 2. Through the claude CLI: a stand-in records the REPL environment each call is given.
const calls = path.join(tmp, "calls.jsonl");
const fakeClaude = path.join(tmp, "claude-fake.cjs");
fs.writeFileSync(fakeClaude, `#!${process.execPath}
const fs = require("fs");
const a = process.argv.slice(2);
const mcp = JSON.parse(fs.readFileSync(a[a.indexOf("--mcp-config") + 1], "utf8"));
const warm = !a.includes("--resume");
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ warm, callerCwd: mcp.mcpServers.repl.env.ASK_KIT_CALLER_CWD ?? null, cwd: process.cwd() }) + "\\n");
console.log(JSON.stringify({ session_id: warm ? "warm-vimes" : "fork-carrot", result: warm ? "ready" : "Sergeant Colon keeps the duty roster.", is_error: false, total_cost_usd: 0, num_turns: 1, usage: {} }));
`, { mode: 0o755 });
fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "haiku", list: { haiku: { kind: "claude-cli", bin: fakeClaude, model: "haiku" } } }, domains: { sessions: {} } }));
const outer = new Client({ name: "test", version: "0" });
await outer.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src/server.mjs")], env: { ...base, ASK_KIT_SESSION: "cwd-outer" }, cwd: watchHouse, stderr: "inherit" }));
const answer = await outer.callTool({ name: "ask", arguments: { question: "who keeps the duty roster?", early: false } });
assert.match(answer.content.map((x) => x.text).join("\n"), /Sergeant Colon/);
await outer.close();
const seen = fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const warm = seen.find((c) => c.warm);
const fork = seen.find((c) => !c.warm);
assert.ok(warm && fork, "a warm call and the question");
assert.equal(warm.callerCwd, null, "the warm session works for no caller");
assert.equal(fork.callerCwd, watchHouse, "the question's REPL works in the caller's folder");
assert.notEqual(fork.cwd, watchHouse, "while the CLI itself still runs in the warm folder");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
