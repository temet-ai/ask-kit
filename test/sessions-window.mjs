// The sessions domain's ids and windows, on made-up transcripts. Codex subagent and fork rollouts
// repeat their parent's session_meta after their own, and a resumed thread's new file carries the
// thread's id: each file still gets its own id, so a short id finds one session and its citations
// resolve. The grep, find-sessions and recent scripts take `since` as history.grep does (it was
// ignored), and find-sessions' searches share one time budget. No model, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-window-"));
process.env.ASK_KIT_CONFIG = path.join(tmp, "config");
process.env.ASK_KIT_STATE = path.join(tmp, "state");
process.env.CODEX_HOME = path.join(tmp, "codex");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
const { makeHistory } = await import("../src/transcripts/index.mjs");
const { default: grep } = await import("../domains/sessions/scripts/grep.mjs");
const { default: recent } = await import("../domains/sessions/scripts/recent.mjs");
const { default: findSessions, BUDGET_MS } = await import("../domains/sessions/scripts/find-sessions.mjs");

// ---- Codex ids ----
const PARENT = "0a1b2c3d-1111-7111-8111-111111111111";
const REVIEWER = "0a1b2c4e-2222-7222-8222-222222222222";
const SEGMENT = "0a1b2c5f-3333-7333-8333-333333333333";
const day = path.join(tmp, "codex", "sessions", "2026", "11", "12");
fs.mkdirSync(day, { recursive: true });
const meta = (id, ts) => JSON.stringify({ timestamp: ts, type: "session_meta", payload: { id, session_id: PARENT, timestamp: ts, cwd: "/ankh-morpork/clacks", originator: "codex-tui" } });
const said = (role, text, ts) => JSON.stringify({ timestamp: ts, type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } });
const rollout = (name, lines) => fs.writeFileSync(path.join(day, `rollout-${name}.jsonl`), lines.join("\n") + "\n");
rollout(`2026-11-12T11-42-10-${PARENT}`, [meta(PARENT, "2026-11-12T09:42:10Z"), said("user", "Wire the clacks tower to the Grand Trunk", "2026-11-12T09:42:11Z"), said("assistant", "Reading the semaphore code.", "2026-11-12T09:42:12Z")]);
// A subagent: its own session_meta, then the parent's, then the parent's history it was forked from.
rollout(`2026-11-12T12-38-58-${REVIEWER}`, [meta(REVIEWER, "2026-11-12T10:38:58Z"), meta(PARENT, "2026-11-12T09:42:10Z"), said("user", "Wire the clacks tower to the Grand Trunk", "2026-11-12T10:38:59Z"), said("assistant", "Reviewing the slice.", "2026-11-12T10:39:00Z"), said("assistant", "The overhead header is lost.", "2026-11-12T10:39:01Z")]);
// The thread resumed into a new file: the thread's id inside, the segment's id in the file name.
rollout(`2026-11-12T12-29-09-${PARENT}_${SEGMENT}`, [meta(PARENT, "2026-11-12T10:29:09Z"), said("user", "continue please", "2026-11-12T10:29:10Z"), ...Array.from({ length: 6 }, (_, i) => said("assistant", `Tower step ${i}`, "2026-11-12T10:29:11Z"))]);

// An index written before the fix holds the parent's id for the subagent's file: it is read again.
const files = fs.readdirSync(day).map((f) => path.join(day, f));
fs.mkdirSync(path.join(tmp, "state", "index"), { recursive: true });
fs.writeFileSync(path.join(tmp, "state", "index", "codex.json"), JSON.stringify(Object.fromEntries(files.map((f) => {
  const st = fs.statSync(f);
  return [f, { mtimeMs: st.mtimeMs, size: st.size, meta: { id: PARENT, cwd: "/ankh-morpork/clacks", project: "clacks", startedAt: "2026-11-12T09:42:10Z", title: null } }];
}))));

const codex = makeHistory({ sources: ["codex"] });
const ids = (await codex.sessions({ limit: 100 })).map((s) => s.id).sort();
assert.deepEqual(ids, [PARENT, REVIEWER, SEGMENT].sort(), "one id per rollout file");
for (const [id, events] of [[PARENT, 2], [REVIEWER, 3], [SEGMENT, 7]]) {
  const ev = await codex.events(`codex:${id.slice(0, 8)}`);
  assert.equal(ev.length, events, `codex ${id.slice(0, 8)} is one session`);
}
// The citation an answer gives for the segment's event resolves (it failed: "matches 3 sessions").
const hit = (await codex.grep("Tower step 5")).at(0);
assert.equal(hit.session, SEGMENT);
assert.equal((await codex.events(`codex:${hit.session.slice(0, 8)}`)).some((e) => e.i === hit.i), true);

// ---- since in the scripts ----
const proj = path.join(tmp, "claude", "projects", "-ankh-morpork-watch");
fs.mkdirSync(proj, { recursive: true });
const note = (name, text, daysAgo) => {
  const ts = new Date(Date.now() - daysAgo * 86400_000);
  const f = path.join(proj, `${name}.jsonl`);
  fs.writeFileSync(f, JSON.stringify({ type: "user", cwd: "/ankh-morpork/watch", timestamp: ts.toISOString(), message: { role: "user", content: text } }) + "\n");
  fs.utimesSync(f, ts, ts);
};
note("vimes-today", "the lantern on Treacle Mine Road", 0);
note("vimes-last-week", "the lantern on Treacle Mine Road", 5);
const claude = makeHistory({ sources: ["claude-code"] });
const found = async (o) => (await grep({ history: claude }, { query: "lantern", ...o })).hits.map((h) => h.session).sort();
assert.deepEqual(await found({}), ["vimes-last-week", "vimes-today"], "default window: 30 days");
assert.deepEqual(await found({ since: 24 }), ["vimes-today"], "since in hours");
assert.deepEqual(await found({ since: new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10) }), ["vimes-today"], "since as a date");
assert.deepEqual(await found({ hours: 24 }), ["vimes-today"], "hours still read");
assert.equal((await grep({ history: claude }, { query: "lantern", since: "2026-11-28" })).window.since, "2026-11-28");
assert.deepEqual((await findSessions({ history: claude }, { topic: "lantern", since: 24 })).sessions.map((s) => s.id), ["vimes-today"]);
assert.deepEqual((await recent({ history: claude }, { since: 24 })).sessions.map((s) => s.id), ["vimes-today"]);

// ---- find-sessions' searches share one budget ----
// A topic no event holds whole ran its fallbacks in a row, each with its own 40 s: past the cell's 60 s.
const now = Date.now;
let clock = now();
Date.now = () => clock;
const budgets = [];
const slow = { grep: async (q, o) => (budgets.push(o.budgetMs), (clock += 30_000), Object.assign([], { total: 0, complete: true })) };
const r = await findSessions({ history: slow }, { topic: "temet-work#255 pull request review" });
Date.now = now;
assert.deepEqual(budgets, [BUDGET_MS, BUDGET_MS - 30_000], "the second search gets what the first left, and no third starts");
assert.equal(r.complete, false);
assert.match(r.stoppedEarly, /budget ran out.*narrow with since/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
