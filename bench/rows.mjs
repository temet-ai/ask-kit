// What the runners share to record a question's row: the journal rows of an ask, and the caller's
// answer in a `claude -p` stream.
import fs from "node:fs";
import path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every "ask" row this caller session has in the domain servers' journals, oldest first. */
export function askRows(state, session) {
  const rows = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!["warm", "router"].includes(e.name)) walk(full);
      } else if (e.name === `${session}.jsonl`)
        for (const l of fs.readFileSync(full, "utf8").split("\n")) if (l.includes('"type":"ask"')) rows.push(JSON.parse(l));
    }
  };
  walk(state);
  return rows.filter((r) => r.type === "ask").sort((a, b) => a.ts.localeCompare(b.ts));
}

/**
 * The journal row of the newest ask that `match` accepts, once its run is over: an ask that answered
 * early has a first row (`early`, no cost or cells) and, when its run ends, a second with the same
 * `startedAt`. Waits up to waitMs for that one, else returns the early row with an `error`. Either way
 * `earlyMs` is when the early answer went out.
 */
export async function finishedRow(state, session, { match = () => true, waitMs = 0 } = {}) {
  for (const end = Date.now() + waitMs; ; await sleep(200)) {
    const rows = askRows(state, session).filter(match);
    const last = rows.at(-1);
    if (!last) return {};
    const run = rows.filter((r) => r.startedAt === last.startedAt);
    const early = run.find((r) => r.early);
    const final = run.findLast((r) => !r.early);
    if (final) return early ? { earlyMs: early.ms, ...final } : final;
    if (Date.now() >= end) return { ...last, earlyMs: last.ms, ms: null, error: "answered early, and the run's last journal line never came" };
  }
}

/**
 * Everything the caller answered after the question: each message that ended a turn (text and no tool
 * call), in order. The last one alone can be a remark on a late notification, and the first alone can
 * be "still searching", before a subagent reports. A subagent's messages carry parent_tool_use_id.
 */
export function callerAnswer(events) {
  const messages = new Map();
  for (const e of events) if (e.type === "assistant" && !e.parent_tool_use_id) messages.set(e.message?.id, [...(messages.get(e.message?.id) ?? []), ...(e.message?.content ?? [])]);
  return [...messages.values()]
    .filter((blocks) => !blocks.some((b) => b.type === "tool_use"))
    .map((blocks) => blocks.filter((b) => b.type === "text").map((b) => b.text).join("").trim())
    .filter(Boolean)
    .join("\n\n");
}
