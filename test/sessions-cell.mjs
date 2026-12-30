// The searches of one REPL cell and the messages a busy session received, on made-up Claude Code
// transcripts. Searches end before the cell does and return what they found (each had its own 40 s,
// so a cell with several timed out and lost them all), a transcript that takes too long to read
// does not hold the result back, and a newer search goes ahead of one still reading older sessions.
// A prompt typed while the session was working is a `user` event. No model, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-cell-"));
process.env.ASK_KIT_CONFIG = path.join(tmp, "config");
process.env.ASK_KIT_STATE = path.join(tmp, "state");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
const { makeHistory, endCellAt } = await import("../src/transcripts/index.mjs");
const { filesMayMatch } = await import("../src/transcripts/common.mjs");
const { domain } = await import("../domains/sessions/domain.mjs");

const proj = path.join(tmp, "claude", "projects", "-ankh-morpork-watch");
fs.mkdirSync(proj, { recursive: true });
const user = (text, ts) => ({ type: "user", cwd: "/ankh-morpork/watch", timestamp: ts.toISOString(), message: { role: "user", content: text } });
const write = (name, rows, ts = new Date()) => {
  const f = path.join(proj, `${name}.jsonl`);
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.utimesSync(f, ts, ts);
  return f;
};
const ago = (minutes) => new Date(Date.now() - minutes * 60_000);

// ---- messages that arrived while the session was working ----
const queued = (prompt, origin, extra = {}) => ({ type: "attachment", timestamp: ago(1).toISOString(), attachment: { type: "queued_command", prompt, commandMode: "prompt", origin: { kind: origin }, ...extra } });
write("busy", [
  user("Light the lamps on Treacle Mine Road", ago(2)),
  { type: "assistant", timestamp: ago(2).toISOString(), message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Lighting them." }] } },
  queued("Leave the lamp outside the Mended Drum", "human"),
  queued([{ type: "text", text: "and fetch Detritus" }], "human"),
  queued("Another session sent a message: the oil is late", "peer", { isMeta: true }),
  queued("<task-notification>\n<status>completed</status>", "task-notification", { commandMode: "task-notification" }),
  { type: "attachment", timestamp: ago(1).toISOString(), attachment: { type: "todo_reminder", content: [] } },
]);
const history = makeHistory({ sources: ["claude-code"] });
const ev = await history.events("busy");
assert.deepEqual(ev.map((e) => e.role), ["user", "assistant", "user", "user", "system", "system"]);
assert.deepEqual(ev.map((e) => e.i), [0, 1, 2, 3, 4, 5]);
assert.equal((await history.grep("Mended Drum")).at(0)?.i, 2, "a prompt typed while it was busy is found");
assert.equal((await history.grep("Detritus")).total, 1);

// ---- the cell's time ----
domain.beforeCell({ history }, { timeoutSeconds: 120 });
assert.equal((await history.grep("Treacle")).complete, true);
endCellAt(history, Date.now() + 200);
const none = await history.grep("Treacle");
assert.equal(none.length, 0);
assert.equal(none.complete, false, "a search that was not made does not read as nothing found");
assert.match(none.stoppedEarly, /not searched/);
endCellAt(history, Infinity);
const late = await filesMayMatch([path.join(proj, "busy.jsonl")], ["treacle"], Date.now() - 1);
assert.equal(late.timedOut, true);
assert.equal(late.size, 0);

// ---- a transcript that takes too long ----
// The oldest of 40 sessions holds a text this RegExp needs years for; the other 39 come back.
const files = Array.from({ length: 39 }, (_, k) => write(`lamp${k}`, [user("lantern aaa", ago(10 + k))], ago(10 + k)));
write("endless", [user(`lantern ${"a".repeat(60)}b`, ago(600))], ago(600));
if (os.availableParallelism() >= 3) {
  const started = Date.now();
  const r = await makeHistory({ sources: ["claude-code"] }).grep(/lantern (a+)+$/, { budgetMs: 2000, quickMs: 60_000 });
  assert.equal(r.total, 39);
  assert.equal(r.length, 39);
  assert.equal(r.complete, false);
  assert.match(r.stoppedEarly, /time budget/);
  assert.ok(Date.now() - started < 10_000, "it does not wait for the endless one");
} else console.log("note: too few cores for the search workers, the endless transcript was skipped");

// ---- a newer search goes first ----
const w = new Worker(new URL("../src/transcripts/scan-worker.mjs", import.meta.url));
const sessions = files.map((file, order) => ({ source: "claude-code", id: path.basename(file, ".jsonl"), file, order }));
const job = (id, rank) => ({ id, rank, sessions, spec: { words: ["lantern"], roles: ["user"], max: 100 }, deadline: Date.now() + 60_000 });
const finished = await new Promise((resolve, reject) => {
  const order = [];
  w.on("error", reject);
  w.on("message", (m) => m.result && (assert.equal(m.result.total, 39), order.push(m.id)) && order.length === 2 && resolve(order));
  w.postMessage(job("older", 1));
  w.postMessage(job("newer", 2));
});
assert.deepEqual(finished, ["newer", "older"]);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
