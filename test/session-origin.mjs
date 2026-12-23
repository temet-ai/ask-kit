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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-session-origin-"));
const claudeDir = path.join(tmp, "claude");
fs.mkdirSync(claudeDir);
fs.writeFileSync(path.join(claudeDir, "settings.json"), JSON.stringify({ env: { ANTHROPIC_CUSTOM_HEADERS: "x-session-origin: launcher=settings" } }));

// A stand-in for the claude CLI that records the headers each run would send.
const calls = path.join(tmp, "calls.jsonl");
const fakeClaude = path.join(tmp, "claude-fake.cjs");
fs.writeFileSync(fakeClaude, `#!${process.execPath}
const a = process.argv.slice(2);
require("fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ headers: process.env.ANTHROPIC_CUSTOM_HEADERS ?? null, resumed: a[a.indexOf("--resume") + 1], fork: a.includes("--fork-session") }) + "\\n");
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
  const vimes = await start("683aa521-vimes");
  await ask(vimes, { question: "who keeps the duty roster?" });
  await ask(vimes, { question: "and on Tuesdays?", continue: true });
  await ask(vimes, { question: "who guards the gate?" });
  await vimes.close();
  const seen = fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(seen.length, 4, "a warm run, a question, its follow-up and a new question");
  const [warm, first, followUp, other] = seen.map((s) => s.headers);
  assert.equal(warm, "x-session-origin: launcher=ask_kit; kit=sessions; ask=warm; asker=683aa521-vimes", "the warm-up says it is one, and nothing inherited is left");
  const id = /^x-session-origin: launcher=ask_kit; kit=sessions; ask=([0-9a-f-]{36}); asker=683aa521-vimes$/;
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

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
