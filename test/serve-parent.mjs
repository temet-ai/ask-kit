// `ask-kit serve` ends when its parent process has gone, even while its input stays open (a serve
// started from a shell that ended, its input held by another process). Two such serves once ran on.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-serve-parent-"));
const env = {
  PATH: process.env.PATH,
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, ".config"),
  XDG_STATE_HOME: path.join(home, ".local", "state"),
  XDG_DATA_HOME: path.join(home, ".local", "share"),
  ASK_KIT_CONFIG: path.join(home, "no-config"),
  ASK_KIT_STATE: path.join(home, "state"),
};

// The parent: starts a holder whose output pipe becomes serve's input, waits until serve runs, prints both pids and exits.
const parent = path.join(home, "parent.mjs");
fs.writeFileSync(parent, `
import { spawn } from "node:child_process";
const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: ["ignore", "pipe", "ignore"] });
const serve = spawn(process.execPath, [${JSON.stringify(path.join(ROOT, "bin", "ask-kit.mjs"))}, "serve"], { stdio: [holder.stdout, "ignore", "ignore"], cwd: ${JSON.stringify(home)} });
await new Promise((r) => setTimeout(r, 1000));
process.kill(serve.pid, 0);
console.log(JSON.stringify({ serve: serve.pid, holder: holder.pid }));
process.exit(0);
`);
const p = spawn(process.execPath, [parent], { env, stdio: ["ignore", "pipe", "inherit"] });
let out = "";
p.stdout.on("data", (d) => (out += d));
const code = await new Promise((r) => p.on("exit", r));
assert.equal(code, 0, "serve was running when its parent exited");
const pids = JSON.parse(out);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const end = Date.now() + 6000;
while (alive(pids.serve) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
const serveAlive = alive(pids.serve);
const holderAlive = alive(pids.holder);
for (const pid of [pids.serve, pids.holder]) if (alive(pid)) process.kill(pid);
assert.ok(holderAlive, "serve's input was still open");
assert.ok(!serveAlive, "and serve ended once its parent had gone");
fs.rmSync(home, { recursive: true, force: true });
console.log("ok");
