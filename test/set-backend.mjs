// The shell switch persists the requested backend, preserves unrelated config, and a real ask
// uses it. All config, state and kits are temporary; the only model is a scripted local server.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { fakeBackend } from "./fixtures/shot-kit/fake-backend.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-set-backend-"));
process.env.ASK_KIT_CONFIG = path.join(tmp, "config");
process.env.ASK_KIT_STATE = path.join(tmp, "state");
const { planBackend } = await import("../src/setup/set-backend.mjs");
const { CONFIG_FILE, saveConfig, loadConfig } = await import("../src/config.mjs");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin", "ask-kit.mjs");
const run = (args) => promisify(execFile)(process.execPath, [bin, ...args], { env: process.env, cwd: tmp, timeout: 20_000 });
const cli = async (...args) => JSON.parse((await run(["set", "backend", ...args, "--json"])).stdout);
const original = {
  version: 1,
  sources: [],
  clients: [],
  backends: { default: "claude-haiku", list: {
    "claude-haiku": { kind: "claude-cli", model: "haiku", bin: "watch-claude", isolate: false },
    codex: { kind: "codex-cli", bin: "watch-codex" },
    "agy-hydrogen-low": { kind: "agy-cli", model: "gemini-4-hydrogen-low", bin: "watch-agy" },
    guild: { kind: "api", preset: "openrouter", model: "vetinari/flash", key: { env: "WATCH_KEY" } },
  } },
  domains: { watch: { enabled: true, backend: "claude-haiku", settings: { CAPTAIN: "Carrot" } }, guild: { enabled: false, backend: "guild" } },
  router: { backend: "agy-hydrogen-low", timeoutMs: 24000, model: "gemini-4-hydrogen-medium" },
  escalate: { backend: "guild", after: 40 },
  hedge: { backend: "claude-haiku", after: 20 },
  aliases: { guards: "watch" },
  journal: { trajectories: false },
};
let spare;
try {
  // Short and full model names, without mutating the input or losing provider options.
  const before = structuredClone(original);
  const luna = planBackend(original, "codex", "luna");
  assert.equal(luna.name, "codex-gpt-6-luna");
  assert.deepEqual(luna.config.backends.list[luna.name], { kind: "codex-cli", model: "gpt-6-luna", bin: "watch-codex" });
  assert.equal(luna.config.domains.watch.backend, luna.name);
  assert.equal(luna.config.hedge.backend, luna.name);
  assert.deepEqual(luna.config.router, original.router, "a separate router keeps its model and timeout");
  assert.deepEqual(luna.config.domains.guild, original.domains.guild);
  assert.deepEqual(luna.config.escalate, original.escalate);
  assert.deepEqual(luna.config.aliases, original.aliases);
  assert.deepEqual(luna.config.sources, original.sources);
  assert.deepEqual(original, before, "planning does not mutate the original");
  assert.deepEqual(planBackend(original, "codex", "gpt-6-luna"), luna);
  assert.equal(planBackend(original, "claude", "haiku").config.backends.list["claude-haiku"].isolate, false);
  for (const alias of [undefined, "hydrogen", "hydrogen-low", "gemini-4-hydrogen-low"]) {
    const p = planBackend(original, "agy", alias);
    assert.equal(p.name, "agy-hydrogen-low");
    assert.deepEqual(p.config.backends.list[p.name], original.backends.list[p.name]);
  }
  assert.equal(planBackend(original, "agy", "hydrogen-medium").config.backends.list["agy-hydrogen-medium"].model, "gemini-4-hydrogen-medium");
  assert.equal(planBackend(original, "codex", "watch-future-model").config.backends.list["codex-watch-future-model"].model, "watch-future-model");
  assert.equal(planBackend(original, "codex").name, "codex");
  assert.equal(planBackend(original, "claude").name, "claude-haiku");
  assert.equal(planBackend(original, "copilot").name, "copilot");
  assert.equal(planBackend(original, "guild").name, "guild", "configured APIs can be selected without copying keys");
  const named = structuredClone(original);
  named.backends.list.claude = { kind: "claude-cli", model: "sonnet" };
  assert.equal(planBackend(named, "claude").config.backends.default, "claude", "an exact configured name wins without a model");
  assert.equal(planBackend(named, "claude", "haiku").name, "claude-haiku", "an explicit model selects the requested model");

  const follows = structuredClone(original);
  follows.router = { backend: "claude-haiku", model: "haiku", timeoutMs: 31000 };
  assert.deepEqual(planBackend(follows, "codex", "luna").config.router, { backend: "codex-gpt-6-luna", timeoutMs: 31000 });
  follows.router = false;
  assert.equal(planBackend(follows, "codex").config.router, false);
  delete follows.router;
  assert.ok(!Object.hasOwn(planBackend(follows, "codex").config, "router"), "an implicit router continues to follow the default");

  assert.throws(() => planBackend(original, "unknown"), /unknown backend/);
  assert.throws(() => planBackend(original, "constructor"), /unknown backend/);
  assert.throws(() => planBackend(original, "guild", "new-model"), /unknown backend/);
  for (const model of ["", "two words", "--help"]) assert.throws(() => planBackend(original, "codex", model), /model must/);
  const collision = structuredClone(original);
  collision.backends.list["codex-gpt-6-luna"] = { kind: "api", model: "vetinari/flash" };
  assert.throws(() => planBackend(collision, "codex", "luna"), /already has different settings/);

  // Help works before setup; a switch cannot silently create a partial configuration.
  assert.match((await run(["--help"])).stdout, /ask-kit set backend/);
  assert.match((await run(["set", "backend", "--help"])).stdout, /codex luna/);
  assert.ok(!fs.existsSync(CONFIG_FILE));
  await assert.rejects(() => cli("codex"), (e) => /not set up yet/.test(e.stderr));
  assert.ok(!fs.existsSync(CONFIG_FILE));
  saveConfig(original);
  const saved = fs.readFileSync(CONFIG_FILE, "utf8");
  const dry = await cli("codex", "luna", "--dry-run");
  assert.equal(dry.backend, "codex-gpt-6-luna");
  assert.equal(dry.dryRun, true);
  assert.equal(fs.readFileSync(CONFIG_FILE, "utf8"), saved);
  assert.ok(!fs.existsSync(path.join(process.env.ASK_KIT_CONFIG, "AGENTS.md")), "dry run does not write the guide");
  const status = await cli();
  assert.equal(status.backend, "claude-haiku");
  assert.ok(status.available.includes("guild"));
  assert.ok(!JSON.stringify(status).includes("WATCH_KEY"), "status does not print key references");
  for (const args of [["unknown"], ["codex", "luna", "extra"], ["codex", "--model", "luna"], ["codex", "--dryrun"]]) {
    await assert.rejects(() => cli(...args));
    assert.equal(fs.readFileSync(CONFIG_FILE, "utf8"), saved, "bad arguments do not write");
  }
  const result = await cli("codex", "luna");
  assert.equal(result.backend, luna.name);
  assert.deepEqual(result.domains, ["watch"]);
  assert.deepEqual(loadConfig(), luna.config);
  assert.match(fs.readFileSync(path.join(process.env.ASK_KIT_CONFIG, "AGENTS.md"), "utf8"), /codex-gpt-6-luna \(default\)/);
  const once = fs.readFileSync(CONFIG_FILE, "utf8");
  await cli("codex", "luna");
  assert.equal(fs.readFileSync(CONFIG_FILE, "utf8"), once, "repeating the switch is idempotent");
  if (process.platform !== "win32") assert.equal(fs.statSync(CONFIG_FILE).mode & 0o777, 0o600);

  // The persisted choice reaches an ask through a kit that had an explicit old-backend override.
  const answer = "Captain Carrot is on duty at Pseudopolis Yard.";
  spare = await fakeBackend([{ answer }]);
  const live = structuredClone(original);
  live.backends.list.spare = spare.backend;
  live.router = false;
  live.hedge = false;
  live.escalate = false;
  fs.cpSync(path.join(root, "test", "fixtures", "shot-kit"), path.join(process.env.ASK_KIT_CONFIG, "kits", "watch"), { recursive: true });
  saveConfig(live);
  await cli("spare");
  const asked = await run(["ask", "--domain", "watch", "Who is on duty at Pseudopolis Yard?"]);
  assert.equal(asked.stdout.trim(), answer);
  assert.equal(spare.requests.length, 1);
} finally {
  await spare?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ok");
