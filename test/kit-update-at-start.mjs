// The plugin's SessionStart hook brings linked kits to their upstream (src/warm.mjs, src/update.mjs):
// when the last fetch is over an hour old, before the kits' warm-ups run, in or outside a git
// repository; not within the hour. A remote that is gone or a checkout with its own changes does not
// stop the hook, and with no kit fetched the next session start tries again. Local git only.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-start-update-")));
const CONFIG = path.join(tmp, "config");
const STATE = path.join(tmp, "state");
const KITS = path.join(CONFIG, "kits");
const stamp = path.join(STATE, "kits-updated.json");
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=Sam Vimes", "-c", "user.email=vimes@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });

const yard = path.join(tmp, "pseudopolis-yard");
fs.mkdirSync(yard);
git(yard, "init", "-q");
const toml = (name, v) => `name = "${name}"\nversion = "${v}"\nsays = "x"\n[[sources]]\nkind = "folder"\nname = "${name}"\npath = "${yard}"\n[warm]\nscript = "ready"\nnotice = "${name} ${v} is ready"\n`;
const upstream = (name) => path.join(tmp, "upstream", name);
const release = (name, v) => {
  fs.writeFileSync(path.join(upstream(name), "ask-kit.toml"), toml(name, v));
  git(upstream(name), "add", ".");
  git(upstream(name), "commit", "-qm", v);
};
fs.mkdirSync(KITS, { recursive: true });
for (const name of ["rota", "bells"]) {
  fs.mkdirSync(path.join(upstream(name), "scripts"), { recursive: true });
  fs.writeFileSync(path.join(upstream(name), "scripts", "ready.mjs"), 'export const meta = { purpose: "x" };\nexport default async () => ({});\n');
  git(upstream(name), "init", "-q", "-b", "main");
  release(name, "0.1.0");
  git(KITS, "clone", "-q", upstream(name), name);
}
fs.writeFileSync(path.join(CONFIG, "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "x", list: { x: { kind: "api", preset: "ollama", model: "none" } } }, domains: { rota: {}, bells: {} } }));

const env = { ...process.env, ASK_KIT_CONFIG: CONFIG, ASK_KIT_STATE: STATE };
const start = (cwd) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "bin", "ask-kit.mjs"), "plugin", "warm"], { cwd: tmp, env, input: JSON.stringify({ hook_event_name: "SessionStart", cwd }), encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "";
};
const lastFetch = (minutesAgo) => fs.writeFileSync(stamp, JSON.stringify({ at: new Date(Date.now() - minutesAgo * 60_000).toISOString() }));
const until = async (what, fn) => {
  for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (fn()) return;
  assert.fail(`did not happen: ${what}`);
};
const versionOf = (name) => /version = "(.*)"/.exec(fs.readFileSync(path.join(KITS, name, "ask-kit.toml"), "utf8"))[1];

try {
  // Never fetched: the kits are updated, and their warm-ups run on the updated kits.
  release("rota", "0.2.0");
  assert.equal(start(yard), "ask-kit: rota 0.2.0 is ready; bells 0.1.0 is ready.");
  assert.ok(Date.now() - Date.parse(JSON.parse(fs.readFileSync(stamp, "utf8")).at) < 60_000);

  // Fetched within the hour: left as they are.
  release("rota", "0.3.0");
  lastFetch(59);
  assert.equal(start(yard), "ask-kit: rota 0.2.0 is ready; bells 0.1.0 is ready.");

  // Over an hour ago, in a session outside git: updated, and the hook says nothing.
  lastFetch(61);
  const loose = fs.mkdtempSync(path.join(tmp, "loose-"));
  assert.equal(start(loose), "");
  await until("rota 0.3.0 outside git", () => versionOf("rota") === "0.3.0");

  // One kit has its own changes and the other's remote is gone: both stay, and the warm-ups run.
  release("rota", "0.4.0");
  fs.appendFileSync(path.join(KITS, "rota", "ask-kit.toml"), "# mine\n");
  fs.renameSync(upstream("bells"), `${upstream("bells")}-gone`);
  lastFetch(61);
  assert.equal(start(yard), "ask-kit: rota 0.3.0 is ready; bells 0.1.0 is ready.");
  assert.match(fs.readFileSync(path.join(KITS, "rota", "ask-kit.toml"), "utf8"), /0\.3\.0[\s\S]*# mine\n$/);
  assert.ok(fs.existsSync(stamp), "one kit was fetched");

  // No remote answers: the warm-ups run, and the next session start tries again.
  fs.renameSync(upstream("rota"), `${upstream("rota")}-gone`);
  lastFetch(61);
  assert.equal(start(yard), "ask-kit: rota 0.3.0 is ready; bells 0.1.0 is ready.");
  assert.ok(!fs.existsSync(stamp));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ok");
