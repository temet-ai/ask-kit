// `ask-kit kit update`: brings each linked kit that is a git checkout to its upstream, fast-forward
// only, and installs its packages when they changed. A checkout with changes, its own commits or no
// upstream is left alone and named. With --machines, each machine in the config does the same.
// A session start does the same in the background (startKitUpdate, from src/warm.mjs) when the
// kits here were last fetched more than an hour ago; STATE_ROOT/kits-updated.json holds when.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CONFIG_DIR, ROOT, STATE_ROOT } from "./config.mjs";
import { findKit, listKits, readManifest } from "./kits.mjs";
import { machinesOf, runThere } from "./machines.mjs";

export const UPDATE_EVERY_MS = 3_600_000;
// A fetch waits on the network, so kits are updated several at a time, and one that hangs is stopped.
const AT_ONCE = 8;
const FETCH_MS = 60_000;
export const updatedFile = () => path.join(STATE_ROOT, "kits-updated.json");

const run = (cmd, args, cwd, timeout = 180_000) =>
  new Promise((ok) => execFile(cmd, args, { cwd, timeout }, (e, out, err) => ok({ ok: !e, out: String(out).trim(), err: (String(err).trim().split("\n").at(-1) || e?.message || "").slice(0, 200) })));

export async function updateKit(name) {
  const dir = fs.realpathSync(findKit(name));
  const git = (...a) => run("git", a, dir);
  const row = (state, more = {}) => ({ kit: name, version: readManifest(dir).version ?? null, state, ...more });
  if (!(await git("rev-parse", "--show-toplevel")).ok || !fs.existsSync(`${dir}/.git`)) return row("not a checkout");
  const fetched = await run("git", ["fetch", "-q"], dir, FETCH_MS);
  if (!fetched.ok) return row("not fetched", { why: fetched.err });
  const counts = await git("rev-list", "--left-right", "--count", "HEAD...@{u}");
  if (!counts.ok) return row("no upstream");
  const [ahead, behind] = counts.out.split(/\s+/).map(Number);
  if (ahead && behind) return row("diverged", { ahead, behind });
  if (!behind) return row(ahead ? "unpushed" : "current", ahead ? { ahead } : {});
  const from = readManifest(dir).version ?? null;
  const before = (await git("rev-parse", "HEAD")).out;
  const merged = await git("merge", "-q", "--ff-only", "@{u}");
  if (!merged.ok) return row("has changes", { behind, why: merged.err });
  const packages = (await git("diff", "--name-only", before, "HEAD", "--", "package.json", "package-lock.json")).out;
  if (packages && fs.existsSync(`${dir}/package.json`)) {
    const npm = await run("npm", ["install", "--no-audit", "--no-fund", "--no-save"], dir);
    if (!npm.ok) return row("updated, packages not installed", { from, why: npm.err });
  }
  return row("updated", { from, commits: behind });
}

const kitsHere = () => listKits().filter((k) => findKit(k)?.startsWith(path.join(CONFIG_DIR, "kits") + path.sep));
const markUpdated = () => {
  fs.mkdirSync(STATE_ROOT, { recursive: true, mode: 0o700 });
  fs.writeFileSync(updatedFile(), JSON.stringify({ at: new Date().toISOString() }) + "\n", { mode: 0o600 });
};
const updateDue = () => {
  try {
    return !(Math.abs(Date.now() - Date.parse(JSON.parse(fs.readFileSync(updatedFile(), "utf8")).at)) < UPDATE_EVERY_MS);
  } catch {
    return true;
  }
};

export async function updateKits() {
  const kits = kitsHere();
  const out = [];
  try {
    markUpdated();
  } catch {}
  let i = 0;
  const worker = async () => {
    for (let n; (n = i++) < kits.length; ) out[n] = await updateKit(kits[n]).catch((e) => ({ kit: kits[n], state: "failed", why: e.message.slice(0, 200) }));
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  // With no kit fetched (the network is down), the next session start tries again.
  const tried = out.filter((r) => !["not a checkout", "failed"].includes(r.state));
  if (tried.length && tried.every((r) => r.state === "not fetched")) fs.rmSync(updatedFile(), { force: true });
  return out;
}

/**
 * Start `ask-kit kit update` as a process of its own when a kit here is a git checkout and the last
 * fetch is over an hour old. Returns a promise that settles when it ends, or null when nothing was
 * started. git asks nobody for a password there: a remote that needs one is not fetched.
 */
export function startKitUpdate() {
  if (!updateDue() || !kitsHere().some((k) => fs.existsSync(path.join(findKit(k), ".git")))) return null;
  markUpdated(); // before the process starts, so sessions that start together start one update
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true", SSH_ASKPASS_REQUIRE: "never" };
  const child = spawn(process.execPath, [path.join(ROOT, "bin", "ask-kit.mjs"), "kit", "update", "--json"], { cwd: CONFIG_DIR, env, detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return new Promise((done) => {
    child.on("exit", done);
    child.on("error", done);
  });
}

export async function updateMachines(config) {
  return Promise.all(
    machinesOf(config).map(async (m) => {
      try {
        return { host: m.host, kits: JSON.parse(String(await runThere(m, "kit update --json", 600_000))) };
      } catch (e) {
        return { host: m.host, error: /JSON/.test(e.message) ? "its ask-kit is older than 0.8.0" : e.message };
      }
    }),
  );
}
