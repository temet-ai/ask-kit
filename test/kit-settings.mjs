// A kit that needs a setting before it can run is asked about, not left out without a word: setup
// asks for it, apply writes it (an empty answer turns the kit off), kit link and doctor name it,
// and AGENTS.md lists it. A secret is never asked for. No model, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-kit-settings-"));
process.env.ASK_KIT_CONFIG = path.join(tmp, "cfg");
process.env.ASK_KIT_STATE = path.join(tmp, "state");
process.env.HOME = tmp;
process.env.WATCH_NIGHT_DIR = "/srv/watch/night";
delete process.env.ROTA_DIR;
delete process.env.VAULT_URL;

const kit = (name, settings, at = path.join(process.env.ASK_KIT_CONFIG, "kits", name)) => {
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, "m.mjs"), "export default () => ({});\n");
  const s = settings.map((x) => `[[settings]]\nkey = "${x.key}"\nabout = "${x.about}"\n${x.required ? "required = true\n" : ""}${x.secret ? "secret = true\n" : ""}`).join("\n");
  fs.writeFileSync(path.join(at, "ask-kit.toml"), `name = "${name}"\nversion = "0.1.0"\nsays = "${name} of the Watch"\n\n${s}\n[[sources]]\nkind = "module"\nname = "m"\nmodule = "m.mjs"\n`);
  return at;
};
kit("rota", [{ key: "ROTA_DIR", about: "the folder that holds the rota", required: true }]);
kit("vault", [{ key: "VAULT_URL", about: "the vault to read, as https://user:password@vault.example.com", required: true, secret: true }]);
kit("clock", [{ key: "CLOCK_TZ", about: "the time zone", required: true }]); // set in the config
kit("night", [{ key: "WATCH_NIGHT_DIR", about: "the night watch folder", required: true }]); // set in the environment
kit("closed", [{ key: "CLOSED_DIR", about: "a folder", required: true }]); // turned off
const config = { version: 1, backends: { default: "claude-haiku", list: { "claude-haiku": { kind: "claude-cli", model: "haiku" } } }, router: false, domains: { code: { enabled: true }, rota: { enabled: true }, vault: { enabled: true }, clock: { enabled: true, settings: { CLOCK_TZ: "Ankh-Morpork" } }, night: { enabled: true }, closed: { enabled: false } } };
fs.writeFileSync(path.join(process.env.ASK_KIT_CONFIG, "config.json"), JSON.stringify(config));

const { settingQuestions, questions } = await import("../src/setup/questions.mjs");
const { plan } = await import("../src/setup/apply.mjs");
const { kitsLeftOut, missingSettings, needsLine, findKit } = await import("../src/kits.mjs");
const { agentsMd } = await import("../src/agentsmd.mjs");

// Setup asks for the one setting a turned-on kit lacks; never for a secret, one already given, or a kit turned off.
const qs = settingQuestions(config);
assert.deepEqual(qs.map((q) => q.id), ["settings.rota.ROTA_DIR"]);
assert.equal(qs[0].type, "text");
assert.match(qs[0].question, /rota kit needs ROTA_DIR: the folder that holds the rota/);
assert.match(qs[0].why, /leaves rota out until ROTA_DIR is set\. An empty answer turns rota off/);
const d = { agents: {}, clis: {}, apis: { openrouter: { label: "OpenRouter", keyFound: true, keyRefs: [{ env: "OPENROUTER_API_KEY" }] } }, local: {}, existing: { config } };
assert.ok(questions(d).questions.some((q) => q.id === "settings.rota.ROTA_DIR"), "the setup conversation includes it");

// apply writes the answer into the kit's settings; an empty answer turns the kit off; the rest stays.
const base = { investigator: "openrouter:z-ai/glm-5.3-flash", keys: { openrouter: { env: "OPENROUTER_API_KEY" } } };
const given = plan({ ...base, settings: { rota: { ROTA_DIR: " /srv/watch/rota " } } }, d, { dry: true }).config.domains;
assert.deepEqual(given.rota, { enabled: true, settings: { ROTA_DIR: "/srv/watch/rota" } });
assert.deepEqual(given.clock, config.domains.clock);
assert.deepEqual(plan({ ...base, settings: { rota: { ROTA_DIR: "" } } }, d, { dry: true }).config.domains.rota, { enabled: false });

// What the installing agent is told: ask for a plain setting, leave a secret to the environment.
assert.deepEqual(missingSettings(findKit("vault"), config), [{ key: "VAULT_URL", about: "the vault to read, as https://user:password@vault.example.com", secret: true }]);
assert.match(needsLine("rota", missingSettings(findKit("rota"), config)), /leaves rota out until it has ROTA_DIR\. Ask the user for ROTA_DIR .* domains\.rota\.settings/);
assert.match(needsLine("vault", missingSettings(findKit("vault"), config)), /VAULT_URL is a secret: the user sets it in the environment/);
assert.doesNotMatch(needsLine("vault", missingSettings(findKit("vault"), config)), /Ask the user/);

// The kits left out here, and AGENTS.md names them with why.
assert.deepEqual(Object.keys(kitsLeftOut(config)).sort(), ["rota", "vault"]);
const md = agentsMd();
assert.match(md, /- Left out of `ask` here: rota \(needs ROTA_DIR \(the folder that holds the rota\)/);
assert.match(md, /- Left out of `ask` here: vault \(needs VAULT_URL/);
assert.doesNotMatch(md, /Left out of `ask` here: (clock|night|closed)/);

// kit link of a kit that needs a setting says so, and what to do.
const env = { ...process.env };
const linked = spawnSync(process.execPath, [path.join(ROOT, "bin", "ask-kit.mjs"), "kit", "link", kit("watch-house", [{ key: "HOUSE_DIR", about: "the watch house folder", required: true }], path.join(tmp, "src", "watch-house"))], { env, encoding: "utf8" });
assert.equal(linked.status, 0, linked.stderr);
const out = JSON.parse(linked.stdout);
assert.deepEqual(out.needs, [{ key: "HOUSE_DIR", about: "the watch house folder" }]);
assert.match(out.next, /leaves watch-house out until it has HOUSE_DIR\. Ask the user for HOUSE_DIR/);

// doctor names each kit left out.
const doc = spawnSync(process.execPath, [path.join(ROOT, "bin", "ask-kit.mjs"), "doctor"], { env, encoding: "utf8", timeout: 60_000 });
assert.match(doc.stdout, /✗ left out rota: needs ROTA_DIR/);
assert.match(doc.stdout, /✗ left out watch-house: needs HOUSE_DIR/);
console.log("ok");
