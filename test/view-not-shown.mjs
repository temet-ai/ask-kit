// `view(path)` on the Antigravity CLI backend. agy saves an image a tool returns to a file and shows
// the model nothing, so the investigator's REPL sends none there and says that it was not shown, in
// view's own result and at the end of the cell. The other backends' REPLs send the image as before.
// Scripted stand-ins for agy and claude start the real REPL as the CLIs do; no network, no model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fakeBackend } from "./fixtures/shot-kit/fake-backend.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-view-not-shown-")));
const config = path.join(tmp, "config");
const state = path.join(tmp, "state");
fs.cpSync(path.join(ROOT, "test", "fixtures", "shot-kit"), path.join(config, "kits", "watch"), { recursive: true });

// A PNG header is all `view` reads: 390x844.
const png = Buffer.alloc(33);
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
png.writeUInt32BE(13, 8);
png.write("IHDR", 12, "latin1");
png.writeUInt32BE(390, 16);
png.writeUInt32BE(844, 20);
const shot = path.join(tmp, "price-list.png");
fs.writeFileSync(shot, png);
// Taller than an image may be where it is shown.
png.writeUInt32BE(9000, 20);
const tall = path.join(tmp, "whole-page.png");
fs.writeFileSync(tall, png);

// The cells each stand-in runs: view as the last value, view before other work, a file that is not
// there, and a plain one. What the REPL sent back goes to <name>.json, with the prompt it was given.
const CELLS = [`view(${JSON.stringify(shot)})`, `view([${JSON.stringify(shot)}, ${JSON.stringify(shot)}]); 6 * 7`, `view(${JSON.stringify(path.join(tmp, "missing.png"))})`, "6 * 7", `view(Array(7).fill(${JSON.stringify(tall)}))`];
const standIn = (name, body) => {
  const file = path.join(tmp, `${name}-fake.mjs`);
  fs.writeFileSync(
    file,
    `#!${process.execPath}
import fs from "node:fs";
const { Client } = await import(${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/client/index.js"))});
const { StdioClientTransport } = await import(${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/client/stdio.js"))});
const a = process.argv.slice(2);
const opt = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : null);
async function dig(mcp, prompt) {
  const c = new Client({ name: "stand-in", version: "0" });
  await c.connect(new StdioClientTransport({ command: mcp.command, args: mcp.args, env: { ...process.env, ...mcp.env }, stderr: "inherit" }));
  const said = [];
  for (const code of ${JSON.stringify(CELLS)}) said.push(await c.callTool({ name: "repl", arguments: { code } }));
  const tool = (await c.listTools()).tools.find((t) => t.name === "repl").description;
  fs.writeFileSync(${JSON.stringify(path.join(tmp, `${name}.json`))}, JSON.stringify({ said, tool, prompt, session: mcp.env.ASK_KIT_SESSION }));
  await c.close();
}
${body}
process.exit(0);
`,
    { mode: 0o755 },
  );
  return file;
};
const agy = standIn(
  "agy",
  `await dig(JSON.parse(fs.readFileSync(".agents/mcp_config.json", "utf8")).mcpServers.repl, fs.readFileSync(".agents/agents/" + opt("--agent") + ".md", "utf8"));
console.log(JSON.stringify({ event: "result", result: { conversation_id: "conv-1", status: "SUCCESS", response: "done" } }));`,
);
const claude = standIn(
  "claude",
  `if (a.includes("--resume")) await dig(JSON.parse(fs.readFileSync(opt("--mcp-config"), "utf8")).mcpServers.repl, "");
console.log(JSON.stringify({ session_id: "s", result: "done", is_error: false, total_cost_usd: 0, num_turns: 1, usage: {} }));`,
);
const chat = await fakeBackend([{ code: CELLS[0] }, { answer: "It cannot be seen here." }, { answer: "Nor here." }]);
fs.writeFileSync(
  path.join(config, "config.json"),
  JSON.stringify({ version: 1, sources: [], backends: { default: "hydrogen", list: { hydrogen: { kind: "agy-cli", bin: agy, model: "gemini-4-hydrogen-low" }, haiku: { kind: "claude-cli", bin: claude, model: "haiku" }, chat: chat.backend } }, domains: { watch: {} } }),
);

async function askOn(backend, extra = {}) {
  const home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, ASK_KIT_CONFIG: config, ASK_KIT_STATE: state, ASK_KIT_DOMAIN: "watch", ASK_KIT_SESSION: "view-not-shown", ...extra };
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src", "server.mjs")], env, stderr: "inherit" }));
  const r = await c.callTool({ name: "ask", arguments: { question: "what does the price list say?", backend, early: false } });
  assert.ok(!r.isError, r.content[0].text);
  await c.close();
}
const heard = (name) => JSON.parse(fs.readFileSync(path.join(tmp, `${name}.json`), "utf8"));
const types = (r) => r.content.map((x) => x.type).join(",");
const NOT_SHOWN = /\[1 image not shown: this backend reads text only\./;

// 1. agy: no image is sent, and every cell that asked for one says so.
await askOn("hydrogen");
const onAgy = heard("agy");
const [last, middle, missing, plain, many] = onAgy.said;
assert.equal(types(last), "text", `agy was sent ${types(last)}, and told: ${last.content[0].text}`);
assert.match(last.content[0].text, NOT_SHOWN);
assert.ok(last.content[0].text.includes(`[not shown: ${shot} (390x844)]`), "view's own result says so too, for a script that reads it");
assert.doesNotMatch(last.content[0].text, /showing/);
assert.equal(types(middle), "text");
assert.match(middle.content[0].text, /^42\n[\s\S]*\[2 images not shown: /, "also when view's result is not the cell's");
assert.ok(missing.isError, "a file that is not there is still an error");
assert.doesNotMatch(plain.content[0].text, /not shown/);
assert.ok(!many.isError && /\[7 images not shown: /.test(many.content[0].text), "no limit sends it off to crop or split what cannot be shown");
assert.match(last.content[0].text, /Use the kit's own way to have an image looked at, if it has one/);
assert.match(onAgy.prompt, /Images: this backend reads text only/, "the prompt says so before the first try");
assert.doesNotMatch(onAgy.prompt, /shows you PNG/);
assert.doesNotMatch(onAgy.tool, /shows you an image/);
const cells = fs.readFileSync(path.join(state, "watch", `${onAgy.session}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
assert.ok(cells.every((c) => !c.viewed), "the journal does not say it viewed them");

// 2. claude: the image is sent, also when an agy investigator's REPL started this ask (ask.kit).
await askOn("haiku", { ASK_KIT_VIEW: "0" });
const onClaude = heard("claude");
assert.equal(types(onClaude.said[0]), "text,image");
assert.match(onClaude.said[0].content[0].text, /showing 1 image/);
assert.doesNotMatch(onClaude.said[0].content[0].text, /not shown/);
assert.match(onClaude.tool, /shows you an image/);
assert.ok(onClaude.said[4].isError, "the limits hold where images are shown");

// 3. The chat API: the image is dropped by ask-kit itself, which says so. The prompt is the same
//    whether an agy investigator started the ask or not.
await askOn("chat");
await askOn("chat", { ASK_KIT_VIEW: "0" });
const [direct, answered, viaAgy] = chat.requests;
assert.match(answered.messages.at(-1).content, NOT_SHOWN);
assert.equal(viaAgy.messages[0].content, direct.messages[0].content);
chat.close();

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
