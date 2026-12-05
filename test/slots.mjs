// Investigator slots (src/slots.mjs): at most `limit` held at once across processes, a waiting ask
// gets the next free one, a dead server's slot is taken over, and an abort stops the wait.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { investigatorLimit, takeSlot } from "../src/slots.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-slots-"));
try {
  // Two slots: two asks take them, the third waits until one is given back.
  const a = await takeSlot({ limit: 2, dir, pollMs: 20 });
  const b = await takeSlot({ limit: 2, dir, pollMs: 20 });
  let third = null;
  const waiting = takeSlot({ limit: 2, dir, pollMs: 20 }).then((s) => (third = s));
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(third, null, "a third ask waits while both slots are held");
  a.release();
  await waiting;
  assert.ok(third.waitedMs >= 100, `the third waited (${third.waitedMs} ms)`);
  b.release();
  third.release();
  third.release(); // releasing twice is harmless
  assert.deepEqual(fs.readdirSync(dir), [], "every slot is given back");

  // A slot whose server has died is taken over.
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
  fs.mkdirSync(path.join(dir, "slot.0"));
  fs.writeFileSync(path.join(dir, "slot.0", "pid"), dead);
  const taken = await takeSlot({ limit: 1, dir, pollMs: 20 });
  assert.ok(taken.waitedMs < 100, "a dead server's slot is free at once");
  assert.equal(fs.readFileSync(path.join(dir, "slot.0", "pid"), "utf8"), String(process.pid));

  // An abort stops a wait.
  const ac = new AbortController();
  const stopped = takeSlot({ limit: 1, dir, pollMs: 20, signal: ac.signal });
  setTimeout(() => ac.abort(new Error("asker gone")), 50);
  await assert.rejects(stopped, /asker gone/);
  taken.release();

  // A folder that cannot be written never blocks an ask.
  const blocked = path.join(dir, "file");
  fs.writeFileSync(blocked, "");
  const free = await takeSlot({ limit: 1, dir: path.join(blocked, "investigators"), pollMs: 20 });
  assert.ok(free.waitedMs < 100);
  free.release();

  // The limit: the environment, then config, then one per 6 GB of memory (at least 2).
  assert.equal(investigatorLimit({ investigators: 3 }), 3);
  process.env.ASK_KIT_MAX_INVESTIGATORS = "5";
  assert.equal(investigatorLimit({ investigators: 3 }), 5);
  delete process.env.ASK_KIT_MAX_INVESTIGATORS;
  assert.equal(investigatorLimit({}), Math.max(2, Math.floor(os.totalmem() / (6 * 2 ** 30))));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("ok");
