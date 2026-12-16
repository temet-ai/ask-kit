// Session ids in the sessions domain, on made-up transcripts. Two Codex sessions started in the
// same minute share their first 8 hex digits (UUIDv7): cite() keeps 18 characters so the citation
// resolves to one session ("01a26ed5 matches 2 sessions" failed citations and digests). A prefix that
// matches several sessions names them; an id that is not on this machine says so; a caller's own
// label before the id is dropped; grep takes a PCRE-style leading "(?i)". No model, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-ids-"));
process.env.ASK_KIT_CONFIG = path.join(tmp, "config");
process.env.ASK_KIT_STATE = path.join(tmp, "state");
process.env.CODEX_HOME = path.join(tmp, "codex");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
const { makeHistory, cite } = await import("../src/transcripts/index.mjs");
const { default: grep } = await import("../domains/sessions/scripts/grep.mjs");

// Started 20 s apart: the same first 8 hex digits, different milliseconds.
const VIMES = "01a26ed5-e429-7111-8111-111111111111";
const CARROT = "01a26ed5-f1b0-7222-8222-222222222222";
const day = path.join(tmp, "codex", "sessions", "2026", "12", "14");
fs.mkdirSync(day, { recursive: true });
const meta = (id, ts) => JSON.stringify({ timestamp: ts, type: "session_meta", payload: { id, timestamp: ts, cwd: "/ankh-morpork/watch", originator: "codex-tui" } });
const said = (role, text, ts) => JSON.stringify({ timestamp: ts, type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } });
const rollout = (id, ts, lines) => fs.writeFileSync(path.join(day, `rollout-2026-12-14T19-00-00-${id}.jsonl`), [meta(id, ts), ...lines].join("\n") + "\n");
rollout(VIMES, "2026-12-14T17:00:00Z", [said("user", "Check the Watch House rota", "2026-12-14T17:00:01Z"), said("assistant", "The rota has Nobby on nights.", "2026-12-14T17:00:02Z")]);
rollout(CARROT, "2026-12-14T17:00:20Z", [said("user", "Patrol the Shades", "2026-12-14T17:00:21Z"), ...Array.from({ length: 5 }, (_, i) => said("assistant", `Patrol step ${i}`, "2026-12-14T17:00:22Z"))]);

const h = makeHistory({ sources: ["codex"] });

// cite() of a UUIDv7 keeps the time and the first random digits; other ids keep 8 characters.
const hit = (await h.grep("Patrol step 4")).at(0);
assert.equal(hit.session, CARROT);
const ref = cite(hit);
assert.equal(ref, `codex 01a26ed5-f1b0-7222 #${hit.i}`);
assert.equal(cite({ source: "claude-code", session: "5ca1ab1e-0000-4000-8000-000000000000", i: 3 }), "claude-code 5ca1ab1e #3");
const [, short] = ref.split(" ");
assert.equal((await h.events(`codex:${short}`)).session.id, CARROT, "the cited prefix is one session");

// The citation checker reads the same form.
const { eventCitations } = await import("../src/citations.mjs");
assert.deepEqual(eventCitations(`Patrolled (${ref}).`).map((c) => c.session), ["01a26ed5-f1b0-7222"]);

// Eight characters match both: the error names each full id, so the next cell can pick one.
await assert.rejects(h.events("01a26ed5"), (e) => e.message.includes(`codex:${VIMES}`) && e.message.includes(`codex:${CARROT}`) && /matches 2 sessions/.test(e.message));

// An id from another machine: the error says it is not on this one.
await assert.rejects(h.session("98202eb8-5fdb-4cb5-a533-75de8ea05ec5"), (e) => /no session .* on this machine/.test(e.message) && e.message.includes(os.hostname()));

// A caller's own label before the id ("author-mac-142:<id>") is dropped like "codex:".
assert.equal((await h.session(`author-mac-142:${VIMES}`)).id, VIMES);

// grep with a leading (?i) (ripgrep and PCRE take it; JavaScript throws "Invalid group").
const g = await grep({ history: h }, { regex: "(?i)nobby|shades", since: "2026-12-01" });
assert.equal(g.total >= 2, true, "both sessions match");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
