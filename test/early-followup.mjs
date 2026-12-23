// A new question sent with continue: true after an early answer: one call returns the answer to that
// question and the rest of the earlier one, in the same conversation. Scripted backend: no network, no model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fakeBackend } from "./fixtures/shot-kit/fake-backend.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-early-followup-"));
const FIRST = "who is on duty at Cable Street, and who else is on duty?";
const EARLY = "Angua is on duty at Cable Street (scripts.run duty).";
const REST = "Angua is on duty at Cable Street; Pseudopolis Yard has Sam Vimes and Carrot Ironfoundersson.";
const NEW = "what is the Watch House door made of?";
const DOOR = "The Watch House door is oak.";
const early = { tool: "early_answer", args: { answer: EARLY } };
const cell = (delayMs) => ({ delayMs, code: '(await scripts.run("duty", { post: "Pseudopolis Yard" })).officers' });
const textOf = (r) => r.content.map((c) => c.text).join("\n");
const opened = [];

// One caller with its own config, state and backends; `router` puts ask-kit's router in front of the kit.
async function setUp(name, backends, { router = false } = {}) {
  const config = path.join(tmp, name, "config");
  const state = path.join(tmp, name, "state");
  fs.cpSync(path.join(ROOT, "test", "fixtures", "shot-kit"), path.join(config, "kits", "watch"), { recursive: true });
  const fakes = {};
  for (const [b, steps] of Object.entries(backends)) fakes[b] = await fakeBackend(steps);
  const list = Object.fromEntries(Object.entries(fakes).map(([b, f]) => [b, f.backend]));
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: Object.keys(list)[0], list }, domains: { watch: {} } }));
  const env = { ...process.env, ASK_KIT_CONFIG: config, ASK_KIT_STATE: state, ASK_KIT_SESSION: name, ...(router ? {} : { ASK_KIT_DOMAIN: "watch" }) };
  delete env.MCP_TOOL_TIMEOUT;
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: router ? [path.join(ROOT, "bin", "ask-kit.mjs"), "serve"] : [path.join(ROOT, "src", "server.mjs")], env, stderr: "inherit" }));
  opened.push(client, ...Object.values(fakes));
  const rows = () => fs.readFileSync(path.join(state, "watch", `${name}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "ask");
  return { fakes, rows, ask: (args, opts) => client.callTool({ name: "ask", arguments: args }, undefined, opts) };
}

// 1. The new question is answered in the call that asks it, first, with the earlier rest after it.
{
  const { fakes, rows, ask } = await setUp("both", { fake: [early, cell(600), { answer: REST }, { answer: DOOR }] });
  assert.match(textOf(await ask({ question: FIRST })), /more is coming/);
  const r = await ask({ question: NEW, continue: true });
  const text = textOf(r);
  assert.ok(!r.isError, text);
  assert.ok(text.includes(DOOR), `the new question was not answered; the reply was: ${text}`);
  assert.ok(text.includes(REST), "the rest of the earlier question comes with it");
  assert.ok(text.indexOf(DOOR) < text.indexOf(REST), "the answer to what was asked comes first");
  assert.match(text, /\[the rest of your earlier question, "who is on duty at Cable Street/);
  const sent = fakes.fake.requests[3].messages;
  assert.equal(sent.at(-2).content, REST, "the investigator has the earlier run's end before the new question");
  assert.ok(sent.at(-1).content.startsWith(NEW));
  assert.equal(fakes.fake.requests.length, 4);
  assert.deepEqual(rows().map((x) => [x.question, !!x.continued]), [[FIRST, false], [FIRST, false], [NEW, true]], "the follow-up has a journal row of its own");
  // The rest is delivered once.
  const next = textOf(await ask({ question: "and its hinges?", continue: true }));
  assert.equal(next, DOOR);
}

// 2. The same question again asks for the rest, and costs no further model call ("the rest": test/early.mjs).
{
  const { fakes, ask } = await setUp("again", { fake: [early, cell(100), { answer: REST }, { answer: "asked again" }] });
  await ask({ question: FIRST });
  const text = textOf(await ask({ question: `  ${FIRST.toUpperCase()} `, continue: true }));
  assert.ok(text.startsWith(REST), text);
  assert.equal(fakes.fake.requests.length, 3);
}

// 3. The earlier run fails after its early answer: the new question is still answered, and its
//    investigator is told what was asked and what the early answer said.
{
  const { fakes, ask } = await setUp("failed", { fake: [early, { delayMs: 300, status: 500, error: { message: "the clacks are down" } }, { answer: DOOR }] });
  await ask({ question: FIRST });
  const r = await ask({ question: NEW, continue: true });
  const text = textOf(r);
  assert.ok(!r.isError && text.startsWith(DOOR), text);
  assert.match(text, /the rest of your earlier question, .* did not come: ask failed \(fake\): .*the clacks are down/);
  const said = fakes.fake.requests[2].messages.at(-1).content;
  assert.ok(said.startsWith(NEW) && said.includes(FIRST) && said.includes(EARLY), said);
}

// 3b. Another ask that ended while the failed one ran is the one the follow-up belongs to.
{
  const { fakes, ask } = await setUp("between", { fake: [early, { delayMs: 800, status: 500, error: { message: "the clacks are down" } }, { answer: "Lord Vetinari rules the city." }, { answer: DOOR }] });
  await ask({ question: FIRST });
  await ask({ question: "who rules the city?" });
  assert.ok(textOf(await ask({ question: NEW, continue: true })).startsWith(DOOR));
  assert.ok(fakes.fake.requests[3].messages.some((m) => m.content === "Lord Vetinari rules the city."), "it carries on the conversation that ended last");
}

// 4. A caller that cancels while the earlier run is still going has lost nothing.
{
  const { fakes, ask } = await setUp("cancel", { fake: [early, cell(1200), { answer: REST }, { answer: DOOR }] });
  await ask({ question: FIRST });
  await assert.rejects(ask({ question: "never mind", continue: true }, { signal: AbortSignal.timeout(200) }));
  const text = textOf(await ask({ question: NEW, continue: true }));
  assert.ok(text.startsWith(DOOR) && text.includes(REST), text);
  assert.equal(fakes.fake.requests.length, 4, "the cancelled question was not put to the model");
}

// 5. Through the router, the backend refuses the new question and another answers it: the rest is kept.
{
  const { fakes, ask } = await setUp("switch", { fake: [early, cell(100), { answer: REST }, { status: 402, error: { message: "out of credit" } }], other: [{ answer: DOOR }] }, { router: true });
  assert.match(textOf(await ask({ question: FIRST })), /more is coming/);
  const r = await ask({ question: NEW, continue: true });
  const text = textOf(r);
  assert.ok(!r.isError && text.startsWith(DOOR), text);
  assert.match(text, /\[fake refused this ask \(out of credit\), so other answered it/);
  assert.ok(text.includes(REST), text);
  assert.equal(fakes.other.requests.length, 1);
}

// 6. What the wait leaves of the limit goes to the new question; too little, and it is not started.
{
  process.env.ASK_KIT_CONFIG = path.join(tmp, "both", "config");
  process.env.ASK_KIT_STATE = path.join(tmp, "both", "state");
  const { followUpMs, onlyTheRest } = await import("../src/ask.mjs");
  assert.equal(followUpMs(300_000, 0), 300_000);
  assert.equal(followUpMs(300_000, 60_000), 240_000);
  assert.equal(followUpMs(300_000, 280_001), 0, "under 20 s left");
  assert.equal(followUpMs(20_000, 5), 19_995, "a run that had already ended takes nothing from a short limit");
  assert.equal(followUpMs(20_000, 10_001), 0);
  for (const q of ["the rest", "The rest, please.", "more", "go on", "Continue", "carry on", "the rest of it", "give me the rest of the answer", FIRST]) assert.ok(onlyTheRest(q, FIRST), q);
  for (const q of [NEW, "the rest of the officers at Pseudopolis Yard?", "more officers?", "continue with the door", "and who else?", "who is on duty at Cable Street?", "restart it"]) assert.ok(!onlyTheRest(q, FIRST), q);
}

for (const x of opened) await x.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
