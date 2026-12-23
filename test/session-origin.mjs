// Every claude-cli investigator run names the session that asked, the kit and the ask in one header,
// x-session-origin, which Claude Code sends from ANTHROPIC_CUSTOM_HEADERS. It takes the place of any
// value the run would inherit, from the environment or from the env block of Claude Code's settings.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { originEnv } from "../src/claude-cli.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-session-origin-"));
const claudeDir = path.join(tmp, "claude");
fs.mkdirSync(claudeDir);
fs.writeFileSync(path.join(claudeDir, "settings.json"), JSON.stringify({ env: { ANTHROPIC_CUSTOM_HEADERS: "x-session-origin: launcher=settings" } }));

// A stand-in for the claude CLI that records the headers each run would send.
const calls = path.join(tmp, "calls.jsonl");
const fakeClaude = path.join(tmp, "claude-fake.cjs");
fs.writeFileSync(fakeClaude, `#!${process.execPath}
const fs = require("fs");
const a = process.argv.slice(2);
// As Claude Code does: --settings, then the person's settings file unless it is left out, then the environment.
const settings = [a.includes("--settings") ? a[a.indexOf("--settings") + 1] : "{}", a.includes("--setting-sources") ? "{}" : fs.readFileSync(process.env.CLAUDE_CONFIG_DIR + "/settings.json", "utf8")];
const headers = [...settings.map((s) => JSON.parse(s).env), process.env].map((e) => e?.ANTHROPIC_CUSTOM_HEADERS).find(Boolean) ?? null;
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ headers, resumed: a[a.indexOf("--resume") + 1], fork: a.includes("--fork-session") }) + "\\n");
const warm = !a.includes("--resume");
console.log(JSON.stringify({ session_id: warm ? "warm-vimes" : "fork-carrot", result: "Sergeant Colon keeps the duty roster.", is_error: false, total_cost_usd: 0, num_turns: 1, usage: {} }));
`, { mode: 0o755 });

for (const isolate of [true, false]) {
  const config = path.join(tmp, `config-${isolate}`);
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "haiku", list: { haiku: { kind: "claude-cli", bin: fakeClaude, model: "haiku", isolate } } }, domains: { sessions: {} } }));
  const start = async (session) => {
    const c = new Client({ name: "test", version: "0" });
    const env = { ...process.env, ASK_KIT_CONFIG: config, ASK_KIT_STATE: path.join(tmp, `state-${isolate}`), ASK_KIT_DOMAIN: "sessions", ASK_KIT_SESSION: session, CLAUDE_CONFIG_DIR: claudeDir, ANTHROPIC_CUSTOM_HEADERS: "x-session-origin: launcher=clacks; stage=build\nx-guild: assassins" };
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src/server.mjs")], env, stderr: "inherit" }));
    return c;
  };
  const ask = async (c, args) => {
    const r = await c.callTool({ name: "ask", arguments: args });
    assert.ok(!r.isError, r.content[0].text);
  };
  fs.rmSync(calls, { force: true });
  const vimes = await start("sam-vimes-1");
  await ask(vimes, { question: "who keeps the duty roster?" });
  await ask(vimes, { question: "and on Tuesdays?", continue: true });
  await ask(vimes, { question: "who guards the gate?" });
  await vimes.close();
  const seen = fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(seen.length, 4, "a warm run, a question, its follow-up and a new question");
  const [warm, first, followUp, other] = seen.map((s) => s.headers);
  assert.equal(warm, "x-session-origin: launcher=ask_kit; kit=sessions; ask=warm; asker=sam-vimes-1", "the warm-up says it is one, and nothing inherited is left");
  const id = /^x-session-origin: launcher=ask_kit; kit=sessions; ask=([0-9a-f-]{36}); asker=sam-vimes-1$/;
  assert.match(first, id);
  assert.equal(followUp, first, "a follow-up belongs to the same ask");
  assert.equal(seen[2].resumed, "fork-carrot");
  assert.match(other, id);
  assert.notEqual(other, first, "another question is another ask");

  // An odd session id stays inside its own field and cannot add a header.
  fs.rmSync(calls);
  const nobby = await start("nobby; launcher=me\nx-guild: thieves é");
  await ask(nobby, { question: "who keeps the duty roster?" });
  await nobby.close();
  assert.match(JSON.parse(fs.readFileSync(calls, "utf8").trim().split("\n").at(-1)).headers, /^x-session-origin: launcher=ask_kit; kit=sessions; ask=[0-9a-f-]{36}; asker=nobby-launcher=me-x-guild:-thieves-$/);
}

// What an investigator starts from its REPL is not the investigator: it does not get the header. A
// header of the person's own, for a gateway, stays.
for (const [value, left] of [[originEnv({ kit: "sessions", ask: "warm", asker: "sam-vimes-1" }).ANTHROPIC_CUSTOM_HEADERS, ""], ["x-guild: assassins", "x-guild: assassins"]]) {
  const c = new Client({ name: "test", version: "0" });
  const env = { ...process.env, ASK_KIT_CONFIG: path.join(tmp, "config-true"), ASK_KIT_STATE: path.join(tmp, "state-repl"), ASK_KIT_DOMAIN: "sessions", ASK_KIT_SESSION: "repl", ASK_KIT_INNER: "1", ASK_KIT_ACT: "1", ANTHROPIC_CUSTOM_HEADERS: value };
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src/server.mjs")], env, stderr: "inherit" }));
  const r = await c.callTool({ name: "repl", arguments: { code: '(await sh("echo \\"<$ANTHROPIC_CUSTOM_HEADERS>\\"")).out' } });
  await c.close();
  assert.ok(r.content[0].text.includes(`<${left}>`), r.content[0].text);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
