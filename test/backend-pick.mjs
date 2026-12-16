// A backend that refuses an ask for its key or account (402, as OpenRouter past a key's limit; a
// subscription's weekly limit): the next backend on another key or account answers, and the reply says
// so. A backend the caller named is kept. Scripted backends, no model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { backendChoices, refusalOf } from "../src/router.mjs";
import { replaceBackend } from "../src/config.mjs";
import { fakeBackend } from "./fixtures/shot-kit/fake-backend.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVE = [path.join(ROOT, "bin", "ask-kit.mjs"), "serve"];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-pick-"));
const ANSWER = "Carrot is on duty at Pseudopolis Yard.";
const QUESTION = "who is on duty at Pseudopolis Yard?";
const LIMIT = { message: "Key limit exceeded (monthly limit). Manage it using https://example.com/keys/WATCH-12 $20.00 of $20.00 used; resets 2026-12-01T00:00:00.000Z.", code: 403 };

// The parts on their own.
{
  const list = { broke: { kind: "api", preset: "openrouter", model: "vetinari/flash", key: { env: "WATCH_KEY" } }, twin: { kind: "api", preset: "openrouter", model: "vetinari/pro", key: { env: "WATCH_KEY" } }, cli: { kind: "claude-cli", model: "haiku" } };
  const r = refusalOf(`ask failed (broke): openrouter 403: ${JSON.stringify(LIMIT)}`, list);
  assert.equal(r.backend, "broke");
  assert.equal(r.reason, "Key limit exceeded (monthly limit). $20.00 of $20.00 used; resets 2026-12-01T00:00:00.000Z.", "the provider's message, without its link");
  assert.equal(refusalOf("ask failed (broke): the calling client cancelled the ask", list), null, "a cancel is not a refusal");
  assert.equal(refusalOf("ask failed (vimes): openrouter 403: {}", list), null, "a backend the config does not hold");
  for (const said of ["You've hit your weekly limit · resets Dec 15, 3am (Africa/Johannesburg)", "You've hit your 5-hour limit · resets 5:20pm", "You've reached your Opus usage limit"])
    assert.equal(refusalOf(`ask failed (cli): warming failed: ${said}`, list)?.backend, "cli", said);
  assert.equal(refusalOf("ask failed (cli): claude was stopped at the time limit before it answered.", list), null, "the ask's own time limit is not a refusal");
  assert.deepEqual(backendChoices({ ...list, sub: { kind: "codex-cli" } }, "cli").map((x) => x.name), ["sub", "broke", "twin"], "a subscription before an API paid by use");
  const c = backendChoices(list, "broke");
  assert.deepEqual(c.map((x) => x.name), ["cli", "twin"], "another account first, the same key last");
  assert.match(c[1].label, /same key, likely refused too/);
  const cfg = replaceBackend({ backends: { default: "broke" }, router: { backend: "broke" }, hedge: { backend: "twin" }, domains: { watch: { backend: "broke" }, docs: {} } }, "broke", "cli");
  assert.deepEqual([cfg.backends.default, cfg.router.backend, cfg.hedge.backend, cfg.domains.watch.backend], ["cli", "cli", "twin", "cli"]);
}

const broke = await fakeBackend([{ status: 402, error: LIMIT }]);
const broke2 = await fakeBackend([{ status: 402, error: LIMIT }]);
const spare = await fakeBackend([{ answer: ANSWER }]);
const text = (r) => r.content.map((c) => c.text).join("\n");
async function serve(name, list) {
  const config = path.join(tmp, name, "config");
  const state = path.join(tmp, name, "state");
  fs.cpSync(path.join(ROOT, "test", "fixtures", "shot-kit"), path.join(config, "kits", "watch"), { recursive: true });
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "broke", list }, domains: { watch: {} } }));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: SERVE, env: { ...process.env, ASK_KIT_CONFIG: config, ASK_KIT_STATE: state, ASK_KIT_SESSION: `pick-${name}` }, stderr: "inherit" }));
  return {
    ask: (args) => client.callTool({ name: "ask", arguments: { question: QUESTION, ...args } }),
    config: () => JSON.parse(fs.readFileSync(path.join(config, "config.json"), "utf8")),
    rows: () => fs.readFileSync(path.join(state, "router", `pick-${name}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l)),
    close: () => client.close(),
  };
}
const NOTE = "[broke refused this ask (Key limit exceeded (monthly limit). $20.00 of $20.00 used; resets 2026-12-01T00:00:00.000Z.), so spare answered it";

// 1. Two backends refuse, the third answers; the next ask goes straight to it, and so does a follow-up.
{
  const s = await serve("switch", { broke: broke.backend, also: broke2.backend, spare: spare.backend });
  const first = await s.ask();
  assert.ok(!first.isError, text(first));
  assert.ok(text(first).startsWith(`${ANSWER}\n\n[also refused this ask (`) && text(first).endsWith("so spare answered it]"), text(first));
  const asked = broke.requests.length;
  const second = await s.ask();
  assert.equal(text(second), `${ANSWER}\n\n${NOTE}]`);
  assert.equal(broke.requests.length, asked, "a backend that just refused is not asked again");
  const third = await s.ask({ continue: true });
  assert.equal(text(third), ANSWER, "the follow-up goes to the backend that holds the conversation");
  assert.deepEqual(s.rows().filter((r) => r.how === "switched").map((r) => [r.from, r.backend]), [["broke", "also"], ["also", "spare"], ["broke", "spare"]]);
  assert.equal(s.config().backends.default, "broke", "the config is the person's to change");
  await s.close();
}

// 2. A backend the caller named is kept: the refusal comes back with the others it could name.
{
  const s = await serve("named", { broke: broke.backend, spare: spare.backend });
  const res = await s.ask({ backend: "broke" });
  assert.ok(res.isError);
  assert.match(text(res), /^ask failed \(broke\): custom 402:[^]*Other backends in ask-kit's config: spare: fake on custom\. To use one, send the same ask again with backend: "<name>"\.$/);
  await s.close();
}

// 3. Every backend refuses: the last refusal comes back.
{
  const s = await serve("none", { broke: broke.backend, also: broke2.backend });
  const res = await s.ask();
  assert.ok(res.isError);
  assert.match(text(res), /^ask failed \(also\): custom 402:/);
  await s.close();
}

await Promise.all([broke.close(), broke2.close(), spare.close()]);
fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
