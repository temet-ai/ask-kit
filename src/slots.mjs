// How many investigator processes (claude -p, codex exec, copilot -p, agy) run at once on a machine,
// across every session's ask-kit server. Each holds about 275 MB, and sessions send asks with
// `wait: false` in bursts: on 5 Dec 2026 single sessions sent six or seven within two minutes, and
// 69 in ten minutes took a 46 GB machine into the memory pressure that made Claude Code stop a
// deploy. An investigator takes a slot before it starts and gives it back when it ends; an ask that
// finds every slot taken waits for one.
//
// A slot is a folder `investigators/slot.N` in the state root holding the pid of the server that
// took it. mkdir is atomic on Linux, macOS and Windows, and a slot whose server has died is taken
// over, so a crashed server frees its slots. The limit: ASK_KIT_MAX_INVESTIGATORS, else config
// `investigators`, else one per 6 GB of memory, at least 2.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STATE_ROOT } from "./config.mjs";

export function investigatorLimit(config = {}) {
  const env = Number(process.env.ASK_KIT_MAX_INVESTIGATORS);
  if (Number.isInteger(env) && env > 0) return env;
  if (Number.isInteger(config.investigators) && config.investigators > 0) return config.investigators;
  return Math.max(2, Math.floor(os.totalmem() / (6 * 2 ** 30)));
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

// tryTake(dir, limit): the slot folder this process took, or null when all are held by live servers.
function tryTake(dir, limit) {
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < limit; i++) {
    const slot = path.join(dir, `slot.${i}`);
    try {
      fs.mkdirSync(slot);
      fs.writeFileSync(path.join(slot, "pid"), String(process.pid));
      return slot;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let pid = NaN;
      try {
        pid = Number(fs.readFileSync(path.join(slot, "pid"), "utf8"));
      } catch {}
      // No pid yet is a slot being taken this moment: leave it. A dead pid is a crashed server's.
      if (Number.isInteger(pid) && pid > 0 && !alive(pid)) {
        fs.rmSync(slot, { recursive: true, force: true });
        i--;
      }
    }
  }
  return null;
}

// takeSlot({limit, signal, dir, pollMs}): resolves to { release, waitedMs } once this process holds a
// slot; rejects when `signal` aborts first. release() is safe to call more than once.
export async function takeSlot({ limit = investigatorLimit(), signal, dir = path.join(STATE_ROOT, "investigators"), pollMs = 500 } = {}) {
  const started = Date.now();
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    let slot = null;
    try {
      slot = tryTake(dir, limit);
    } catch {
      return { release: () => {}, waitedMs: Date.now() - started }; // a slot folder that cannot be written never blocks an ask
    }
    if (slot) {
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        fs.rmSync(slot, { recursive: true, force: true });
      };
      return { release, waitedMs: Date.now() - started };
    }
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, pollMs);
      signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason ?? new Error("aborted"))), { once: true });
    });
  }
}
