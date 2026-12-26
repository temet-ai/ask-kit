// The benchmark runners record a question's whole run: an ask that answered early gets the cost, cells
// and answer its run ended with, beside the time the early answer took, and a follow-up's answer holds
// nothing of its parent's. The baseline records everything the caller answered, whether a remark or the
// answer itself came last. Scripted backend and a scripted `claude`: no network, no model.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeBackend } from "./fixtures/shot-kit/fake-backend.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-bench-rows-")));
const repo = path.join(tmp, "watch");
fs.mkdirSync(repo);
fs.writeFileSync(path.join(repo, "rota.js"), "export const NIGHT_SHIFT = 12;\n");
const questions = path.join(tmp, "questions.json");
fs.writeFileSync(questions, JSON.stringify({ questions: [
  { id: "w01", domain: "code", repo: "watch", question: "How long is the night shift, and who works it?" },
  { id: "w01f", domain: "code", repo: "watch", followupOf: "w01", question: "And the day shift?" },
  { id: "w02", domain: "code", repo: "watch", question: "Where is the rota kept, and who edits it?" },
] }));
const run = (script, args, env) =>
  new Promise((ok) => execFile(process.execPath, [path.join(ROOT, "bench", script), ...args], { env: { ...process.env, BENCH_QUESTIONS: questions, ...env }, cwd: tmp, timeout: 90_000 }, (e, out, err) => ok({ code: e ? (e.code ?? 1) : 0, out, err })));
const rowsOf = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));

const cell = (delayMs) => ({ code: "1 + 1", cost: 0.25, ...(delayMs ? { delayMs } : {}) });
const early = (answer) => ({ tool: "early_answer", args: { answer }, cost: 0.25 });
const STEPS = [
  early("Twelve hours."), cell(1200), { answer: "Twelve hours; Carrot and Angua work it.", cost: 0.5 },
  { answer: "Eight hours.", cost: 0.125 },
  // The last question of the set answers early too: its run goes on when nothing more is asked.
  early("In rota.js."), cell(1200), { answer: "In rota.js; Sam Vimes edits it.", cost: 0.5 },
];
const setUp = async (name, steps = STEPS) => {
  // The OpenRouter preset is the one whose replies carry their cost; its address is the scripted backend's.
  const fake = await fakeBackend(steps);
  const config = path.join(tmp, name, "config");
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "fake", list: { fake: { ...fake.backend, preset: "openrouter" } } }, domains: { code: {} }, router: false }));
  return { fake, env: { ASK_KIT_CONFIG: config, ASK_KIT_STATE: path.join(tmp, name, "state") }, out: path.join(tmp, `${name}.jsonl`) };
};

try {
  // run-ask: one domain server, one question after the other.
  {
    const { fake, env, out } = await setUp("ask");
    const r = await run("run-ask.mjs", ["--backend", "fake", "--set", "code", "--out", out, "--repos", `watch=${repo}`, "--timeout", "60"], env);
    assert.equal(r.code, 0, r.err);
    const [first, follow, last] = rowsOf(out);
    for (const [row, answer, earlyAnswer] of [[first, "Twelve hours; Carrot and Angua work it.", "Twelve hours."], [last, "In rota.js; Sam Vimes edits it.", "In rota.js."]]) {
      assert.equal(row.answer, answer, `${row.id}: the answer the run ended with`);
      assert.equal(row.earlyAnswer, earlyAnswer);
      assert.equal(row.costUsd, 1, `${row.id}: the whole run's cost`);
      assert.equal(row.cells, 1);
      assert.equal(row.partial, false);
      assert.ok(row.earlyMs > 0 && row.earlyMs + 1000 < row.wallMs, `${row.id}: early at ${row.earlyMs} ms, whole at ${row.wallMs} ms`);
      assert.ok(row.ms >= 1200);
    }
    assert.equal(follow.answer, "Eight hours.");
    assert.equal(follow.costUsd, 0.125);
    assert.equal(follow.earlyMs, null);
    assert.equal(fake.requests.length, STEPS.length, "nothing more was asked of the model");
    assert.ok(fake.requests[3].messages.some((m) => m.role === "assistant" && /Carrot and Angua/.test(m.content ?? "")), "the follow-up went on from the whole answer");
    await fake.close();
  }
  // run-tasks: the router, in its serial mode; the caller goes on from the early answer.
  {
    const { fake, env, out } = await setUp("tasks");
    const r = await run("run-tasks.mjs", ["--mode", "serial", "--set", "code", "--out", out, "--repos", `watch=${repo}`, "--timeout", "60"], env);
    assert.equal(r.code, 0, r.err);
    const rows = Object.fromEntries(rowsOf(out).map((x) => [x.id, x]));
    for (const id of ["w01", "w02"]) {
      assert.equal(rows[id].costUsd, 1, `${id}: the whole run's cost`);
      assert.equal(rows[id].cells, 1);
      assert.ok(rows[id].earlyMs > 0 && rows[id].earlyMs < rows[id].ms, `${id}: early at ${rows[id].earlyMs} ms, the run took ${rows[id].ms} ms`);
    }
    assert.equal(rows.w01f.costUsd, 0.125);
    assert.equal(rows.w01f.answer, "Eight hours.", "without the rest of its parent, which came in the same reply");
    await fake.close();
  }
  // A run that fails after its early answer keeps the early time, and its row has the error.
  for (const [script, args] of [["run-ask.mjs", ["--backend", "fake"]], ["run-tasks.mjs", ["--mode", "serial"]]]) {
    const { fake, env, out } = await setUp(`failed-${script}`, [early("In rota.js."), { status: 400, error: { message: "bad request" }, delayMs: 300 }]);
    const r = await run(script, [...args, "--only", "w02", "--out", out, "--repos", `watch=${repo}`, "--timeout", "60"], env);
    assert.equal(r.code, 0, r.err);
    const [row] = rowsOf(out);
    assert.match(row.error, /bad request/, script);
    assert.ok(row.earlyMs > 0, `${script}: ${row.earlyMs}`);
    await fake.close();
  }
  // run-baseline: `claude -p`, whose last message is a remark on a late notification (w01) or the answer
  // that came after a subagent reported (w02).
  {
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin);
    const say = (id, ...content) => ({ type: "assistant", message: { id, content } });
    const text = (t) => ({ type: "text", text: t });
    const tool = { type: "tool_use", id: "t1", name: "Grep", input: {} };
    const done = (result) => ({ type: "result", subtype: "success", session_id: "s", result, usage: {}, num_turns: 1 });
    const streams = {
      remark: [say("m1", text("Let me look.")), say("m1", tool), say("m2", text("Twelve hours; Carrot works it.")), done("Twelve hours; Carrot works it."), say("m3", text("The search has finished too.")), done("The search has finished too.")],
      subagent: [say("m1", text("Still searching.")), done("Still searching."), { ...say("s1", text("rota.js, I think")), parent_tool_use_id: "t1" }, say("m2", text("In rota.js.")), done("In rota.js.")],
    };
    fs.writeFileSync(path.join(tmp, "streams.json"), JSON.stringify(streams));
    fs.writeFileSync(path.join(bin, "claude"), `#!${process.execPath}\nconst s = JSON.parse(require("fs").readFileSync(${JSON.stringify(path.join(tmp, "streams.json"))}, "utf8"));\nfor (const e of s[/night shift/.test(process.argv[3]) ? "remark" : "subagent"]) console.log(JSON.stringify(e));\n`, { mode: 0o755 });
    const out = path.join(tmp, "baseline.jsonl");
    const r = await run("run-baseline.mjs", ["--set", "code", "--only", "w01,w02", "--out", out, "--repos", `watch=${repo}`], { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
    assert.equal(r.code, 0, r.err);
    const rows = Object.fromEntries(rowsOf(out).map((x) => [x.id, x]));
    assert.equal(rows.w01.answer, "Twelve hours; Carrot works it.\n\nThe search has finished too.");
    assert.equal(rows.w02.answer, "Still searching.\n\nIn rota.js.", "the caller's own answers, without the subagent's");
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ok");
process.exit(0);
