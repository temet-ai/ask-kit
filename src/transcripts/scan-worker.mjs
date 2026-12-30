// A search worker: parses the sessions it is given and returns their matching events. Each worker
// keeps its own parse cache, and a session always goes to the same worker (index.mjs), so a later
// search over the same sessions parses nothing here either. Between two sessions the search with the
// highest rank goes on (the newest search, and its newest sessions first), so one still reading old
// transcripts does not hold up the next. What each session added is sent as it is found, for a
// search that reaches its deadline while a large transcript is being parsed.
import { parentPort } from "node:worker_threads";
import { scanSessions } from "./index.mjs";

const active = new Map(); // rank by job id
const breathe = () => new Promise((r) => setImmediate(r)); // lets a waiting message in

parentPort.on("message", async ({ id, sessions, spec, deadline, rank = 0 }) => {
  active.set(id, rank);
  const turn = async () => {
    do await breathe();
    while (Date.now() < deadline && [...active.values()].some((r) => r > rank));
  };
  try {
    parentPort.postMessage({ id, result: await scanSessions(sessions, spec, deadline, { turn, progress: (part) => parentPort.postMessage({ id, part }) }) });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message ?? e) });
  } finally {
    active.delete(id);
  }
});
