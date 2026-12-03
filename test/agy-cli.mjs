// The agy-cli investigator: `agy -p` runs with a HOME of ask-kit's own, in a workspace whose agent
// file holds the instructions and whose mcp_config.json starts the REPL (with the real HOME back).
// Its usage is the sum of this run's steps, not the result's running total for the conversation;
// a follow-up resumes the conversation in the same REPL; the workspace is removed after each run,
// and what agy keeps is pruned after a day. A scripted stand-in for agy starts the real inner REPL
// from the workspace it is run in; no network, no model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-agy-")));
const config = path.join(tmp, "config");
const state = path.join(tmp, "state");
const agyHome = path.join(state, "agy-home");
fs.cpSync(path.join(ROOT, "test", "fixtures", "shot-kit"), path.join(config, "kits", "watch"), { recursive: true });

// The person's sign-in file, as agy keeps it where there is no keyring: ask-kit's agy folder links to it.
const realHome = path.join(tmp, "home");
fs.mkdirSync(path.join(realHome, ".gemini", "antigravity-cli"), { recursive: true });
fs.writeFileSync(path.join(realHome, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "token");

// A conversation agy kept two days ago goes; one from today stays.
const convs = path.join(agyHome, ".gemini", "antigravity-cli", "conversations");
fs.mkdirSync(convs, { recursive: true });
fs.writeFileSync(path.join(convs, "old.db"), "");
fs.writeFileSync(path.join(convs, "today.db"), "");
const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
fs.utimesSync(path.join(convs, "old.db"), twoDaysAgo, twoDaysAgo);

// The stand-in: a new conversation runs one cell that quotes the duty book; a resumed one answers
// from what it holds. Each call's arguments, folder, HOME and workspace files go to calls.jsonl.
const calls = path.join(tmp, "calls.jsonl");
const fakeAgy = path.join(tmp, "agy-fake.mjs");
fs.writeFileSync(
  fakeAgy,
  `#!${process.execPath}
import fs from "node:fs";
const { Client } = await import(${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/client/index.js"))});
const { StdioClientTransport } = await import(${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/client/stdio.js"))});
const a = process.argv.slice(2);
const opt = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : null);
const mcp = JSON.parse(fs.readFileSync(".agents/mcp_config.json", "utf8")).mcpServers.repl;
const record = { args: a, cwd: process.cwd(), home: process.env.HOME, xdgConfig: process.env.XDG_CONFIG_HOME, xdgData: process.env.XDG_DATA_HOME, agent: fs.readFileSync(".agents/agents/" + opt("--agent") + ".md", "utf8"), mcp, conversation: opt("--conversation") };
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(record) + "\\n");
const step = (i, type, extra) => console.log(JSON.stringify({ event: "step_update", step_update: { step_index: i, step_type: type, state: "DONE", ...extra } }));
const usage = (input, cache, output) => ({ usage: { input_tokens: input, cache_read_tokens: cache, output_tokens: output, thinking_tokens: 5 } });
let response;
if (!record.conversation) {
  const c = new Client({ name: "fake-agy", version: "0" });
  await c.connect(new StdioClientTransport({ command: mcp.command, args: mcp.args, env: { ...process.env, ...mcp.env }, stderr: "inherit" }));
  const code = 'const book = (await scripts.run("duty", {})).officers.map((name, i) => ({ id: "w" + (i + 1), text: name + " signed the duty book" }));\\nquote(book)';
  const r = await c.callTool({ name: "repl", arguments: { code } });
  if (r.isError) throw new Error(JSON.stringify(r.content));
  // agy saves a long result whole under brain/<conversation>/; the REPL reads it there and nowhere else.
  const text = (x) => x.content.map((y) => y.text).join("\\n");
  const big = text(await c.callTool({ name: "repl", arguments: { code: "'v'.repeat(50000)", maxChars: 50000 } }));
  const saved = mcp.env.ASK_KIT_FULL_OUTPUT_DIR + "/conv-1/.system_generated/steps/2/output.txt";
  fs.mkdirSync(saved.replace(/\\/[^/]*$/, ""), { recursive: true });
  fs.writeFileSync(saved, "row 1\\nrow 300: MIDDLE\\nrow 600");
  const read = text(await c.callTool({ name: "repl", arguments: { code: "fullOutput(" + JSON.stringify("file://" + saved) + ").split('\\\\n')[1]" } }));
  const outside = text(await c.callTool({ name: "repl", arguments: { code: "fullOutput(" + JSON.stringify(${JSON.stringify(path.join(tmp, "home", ".gemini", "antigravity-cli", "antigravity-oauth-token"))}) + ")" } }));
  const climb = text(await c.callTool({ name: "repl", arguments: { code: "fullOutput('../../../../../home/.gemini/antigravity-cli/antigravity-oauth-token')" } }));
  const help = text(await c.callTool({ name: "help", arguments: {} }));
  fs.writeFileSync(${JSON.stringify(path.join(tmp, "probe.json"))}, JSON.stringify({ big, read, outside, climb, help }));
  await c.close();
  step(0, "user_input", {});
  step(1, "agent_response", usage(1000, 0, 50));
  step(2, "tool", { tool_name: "mcp_repl_repl" });
  step(3, "agent_response", usage(300, 900, 20));
  response = "On duty:\\n- {{quote:w1}}";
} else {
  step(4, "user_input", {});
  step(5, "agent_response", usage(200, 1200, 10));
  response = "Carrot: {{quote:w2}}";
}
// The result's usage is the conversation's running total.
console.log(JSON.stringify({ event: "result", result: { conversation_id: record.conversation ?? "conv-1", status: "SUCCESS", response, usage: { input_tokens: 99999, cache_read_tokens: 99999, output_tokens: 99999 } } }));
process.exit(0);
`,
  { mode: 0o755 },
);
fs.writeFileSync(
  path.join(config, "config.json"),
  JSON.stringify({ version: 1, sources: [], backends: { default: "hydrogen", list: { hydrogen: { kind: "agy-cli", bin: fakeAgy, model: "gemini-4-hydrogen-low" } } }, domains: { watch: {} } }),
);

// As on a machine that leaves the XDG folders unset (infra, deus).
const { XDG_CONFIG_HOME, XDG_DATA_HOME, ...bare } = process.env;
const env = { ...bare, HOME: realHome, ASK_KIT_CONFIG: config, ASK_KIT_STATE: state, ASK_KIT_DOMAIN: "watch", ASK_KIT_SESSION: "agy-test" };
const textOf = (r) => r.content.map((c) => c.text).join("\n");
const client = new Client({ name: "test", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src", "server.mjs")], env, stderr: "inherit" }));

const first = await client.callTool({ name: "ask", arguments: { question: "list word for word who is on duty", early: false } });
assert.ok(!first.isError, textOf(first));
assert.equal(textOf(first), "On duty:\n- Sam Vimes signed the duty book");

const [run1] = fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l));
assert.equal(run1.home, agyHome, "agy runs with ask-kit's own HOME, so none of the person's agy setup loads");
assert.equal(run1.mcp.env.HOME, realHome, "the REPL gets the real HOME back");
assert.equal(run1.xdgConfig, path.join(realHome, ".config"), "agy's sign-in and mise's config stay at the real home");
assert.equal(run1.xdgData, path.join(realHome, ".local", "share"), "and mise's installs");
const token = path.join(agyHome, ".gemini", "antigravity-cli", "antigravity-oauth-token");
assert.equal(fs.readlinkSync(token), path.join(realHome, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "agy's sign-in file is linked to the person's");
assert.match(run1.mcp.env.ASK_KIT_SESSION, /^ask-[0-9a-f-]{36}$/, "the REPL is named after the ask");
assert.deepEqual(run1.mcp.tools.repl, { eager: true }, "the REPL's tools are listed up front");
assert.equal(path.dirname(run1.cwd), path.join(state, "watch", "warm", "agy"), "each ask has a workspace of its own");
assert.ok(!fs.existsSync(run1.cwd), "the workspace is removed after the run");
assert.match(run1.agent, /^---\nname: ask-kit\n[\s\S]*\ntools: \[\]\n---\n/, "the agent has no built-in tools");
assert.match(run1.agent, /quote\(rows, \{ id, text \}\)/, "the agent's prompt tells the investigator about quote");
assert.match(run1.agent, /Typed API:/, "the scripts and the typed API are in the prompt");
assert.match(run1.agent, /duty/, "with the kit's scripts");
assert.doesNotMatch(run1.agent, /call its `help` first/);
assert.match(run1.agent, /fullOutput\(file\)/, "the prompt says how to read a result agy showed only in part");
assert.equal(run1.mcp.env.ASK_KIT_FULL_OUTPUT_DIR, path.join(agyHome, ".gemini", "antigravity-cli", "brain"));
assert.ok(run1.mcp.timeoutSeconds >= 180, "agy waits for a cell as long as the ask may take");
const probe = JSON.parse(fs.readFileSync(path.join(tmp, "probe.json"), "utf8"));
assert.match(probe.big, /^v{50000}\n/, "the REPL returns a result asked for whole, whole");
assert.equal(probe.read.split("\n")[0], "row 300: MIDDLE", "fullOutput reads what agy saved");
assert.match(probe.outside, /^Error: Error: fullOutput reads only the files under /, "and nothing outside that folder");
assert.match(probe.climb, /^Error: Error: fullOutput reads only the files under /, "not even by climbing out of it");
assert.match(probe.help, /^The scripts and the typed API are in your instructions\.\n\nVariables: /, "help lists only the variables");
assert.equal(run1.args[run1.args.indexOf("--model") + 1], "gemini-4-hydrogen-low");
assert.equal(run1.args[run1.args.indexOf("--output-format") + 1], "stream-json");
const settings = JSON.parse(run1.args[run1.args.indexOf("--settings") + 1]);
assert.ok(settings.permissions.deny.includes("command(*)") && settings.permissions.allow.includes("mcp(repl/*)"), "shell denied, the REPL allowed");
assert.equal(settings.useG1Credits, false, "no AI credits once the quota runs out");
assert.ok(settings.permissions.deny.includes("read_file(*)"), "agy's own file tools read nothing");
assert.deepEqual(settings.trustedWorkspaces, [run1.cwd]);
assert.match(run1.args[run1.args.indexOf("-p") + 1], /^The question:\nlist word for word who is on duty/);
assert.equal(run1.conversation, null);

assert.ok(!fs.existsSync(path.join(convs, "old.db")), "a conversation older than a day is pruned");
assert.ok(fs.existsSync(path.join(convs, "today.db")), "today's is kept");

const second = await client.callTool({ name: "ask", arguments: { question: "and Carrot?", continue: true, early: false } });
assert.equal(textOf(second), "Carrot: Carrot Ironfoundersson signed the duty book", "a follow-up quotes rows the first ask kept");
const run2 = fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l))[1];
assert.equal(run2.conversation, "conv-1", "a follow-up resumes the conversation");
assert.equal(run2.mcp.env.ASK_KIT_SESSION, run1.mcp.env.ASK_KIT_SESSION, "in the same REPL");
assert.equal(run2.cwd, run1.cwd, "in the same workspace");
assert.doesNotMatch(run2.args[run2.args.indexOf("-p") + 1], /The question:/);

const rows = fs.readFileSync(path.join(state, "watch", "agy-test.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "ask");
assert.equal(rows[0].kind, "agy-cli");
assert.equal(rows[0].cells, 1);
assert.deepEqual(rows[0].usage, { input: 1300, cacheRead: 900, output: 80 }, "usage is this run's steps, not the conversation's total");
assert.deepEqual(rows[1].usage, { input: 200, cacheRead: 1200, output: 15 });
assert.equal(rows[1].continued, true);

await client.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
