// Another agent's `ask` registration that names a program that is gone: what happened on a machine
// when the package was renamed from ask-kit to @temet-ai/ask-kit and Codex, Copilot CLI and opencode
// kept the old path. checkRegistrations finds it and writes it again, the plugin's SessionStart hook
// does that and says so, an `ask` another program owns is left alone, and new registrations name
// paths that outlive a node patch upgrade and a rename of the package.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-registrations-")));
const at = (...p) => path.join(tmp, ...p);
const env = {
  HOME: at("home"),
  XDG_CONFIG_HOME: at("home", ".config"),
  XDG_DATA_HOME: at("home", ".local", "share"),
  XDG_STATE_HOME: at("home", ".local", "state"),
  ASK_KIT_CONFIG: at("config"),
  ASK_KIT_STATE: at("state"),
  CODEX_HOME: at("home", ".codex"),
  COPILOT_HOME: at("home", ".copilot"),
  CLAUDE_CONFIG_DIR: at("home", ".claude"),
};
Object.assign(process.env, env);
for (const d of [env.CODEX_HOME, env.COPILOT_HOME, path.join(env.XDG_CONFIG_HOME, "opencode"), env.ASK_KIT_CONFIG]) fs.mkdirSync(d, { recursive: true });

const { checkRegistrations, registrationLine, stableNode, stableBin, SERVE } = await import("../src/setup/register.mjs");

// ---- stable paths for new registrations ----

// mise keeps installs/node/26 pointing at the newest 26.x: use it when it leads to this node.
const node = at("mise", "installs", "node", "26.14.0", "bin", "node");
fs.mkdirSync(path.dirname(node), { recursive: true });
fs.writeFileSync(node, "");
assert.equal(stableNode(node, "26.14.0"), node, "no alias: the node itself");
fs.symlinkSync("26.14.0", at("mise", "installs", "node", "26"));
assert.equal(stableNode(node, "26.14.0"), at("mise", "installs", "node", "26", "bin", "node"));
assert.equal(stableNode("/usr/bin/node", "26.14.0"), "/usr/bin/node", "a path without a version folder is kept");

// npm's bin link survives a rename of the package (ask-kit -> @temet-ai/ask-kit): the link keeps its name.
const script = at("prefix", "lib", "node_modules", "@temet-ai", "ask-kit", "bin", "ask-kit.mjs");
fs.mkdirSync(path.dirname(script), { recursive: true });
fs.writeFileSync(script, "");
fs.mkdirSync(at("prefix", "bin"));
fs.symlinkSync(path.relative(at("prefix", "bin"), script), at("prefix", "bin", "ask-kit"));
const link = at("prefix", "bin", "ask-kit");
assert.equal(stableBin(script, link), link, "the link that leads to this script");
assert.equal(stableBin(script, null), script, "no ask-kit on PATH: the script");
const checkout = at("src", "ask-kit", "bin", "ask-kit.mjs");
assert.equal(stableBin(checkout, link), checkout, "a checkout keeps its own path");
const cached = at("home", ".claude", "plugins", "cache", "temet-ai", "ask-kit", "0.9.10", "bin", "ask-kit.mjs");
assert.equal(stableBin(cached, link), link, "from the plugin cache, the ask-kit on PATH");
fs.writeFileSync(at("prefix", "bin", "other"), "");
assert.equal(stableBin(cached, at("prefix", "bin", "other")), cached, "a PATH entry that is not ask-kit is not used");

// ---- broken registrations, found and written again ----

const gone = at("prefix", "lib", "node_modules", "ask-kit", "bin", "ask-kit.mjs"); // the old package's path
const codexFile = path.join(env.CODEX_HOME, "config.toml");
fs.writeFileSync(
  codexFile,
  [
    'model = "gpt-6"',
    "",
    "[mcp_servers.clacks]",
    'command = "clacks-mcp"',
    "",
    "# >>> ask-kit (managed by `ask-kit setup`; edits inside are replaced)",
    "[mcp_servers.ask]",
    `command = ${JSON.stringify(process.execPath)}`,
    `args = [${JSON.stringify(gone)}, "serve"]`,
    "tool_timeout_sec = 600",
    "# <<< ask-kit",
    "",
  ].join("\n"),
);
// Copilot's `ask` belongs to another program: left alone even though its program is gone.
const copilotFile = path.join(env.COPILOT_HOME, "mcp-config.json");
const theirs = { type: "local", command: at("nowhere", "watch-house-mcp"), args: ["serve"], tools: ["*"] };
fs.writeFileSync(copilotFile, JSON.stringify({ mcpServers: { ask: theirs } }, null, 2));
// opencode 2 keeps servers under mcp.servers, the program and its arguments in one array.
const opencodeFile = path.join(env.XDG_CONFIG_HOME, "opencode", "opencode.json");
fs.writeFileSync(opencodeFile, JSON.stringify({ theme: "ankh", mcp: { servers: { ask: { type: "local", command: [process.execPath, gone, "serve"], enabled: true } } } }, null, 2));

const clients = ["claude-code", "codex", "copilot-cli", "opencode"];
const before = checkRegistrations(clients);
const by = (rows) => Object.fromEntries(rows.map((r) => [r.client, r]));
assert.equal(by(before)["claude-code"], undefined, "Claude Code's ask comes from the plugin and is not read here");
assert.equal(by(before).codex.state, "broken");
assert.deepEqual(by(before).codex.gone, [gone]);
assert.equal(by(before)["copilot-cli"].state, "skipped");
assert.equal(by(before).opencode.state, "broken");
assert.match(registrationLine(by(before).codex), /^✗ codex: ask names .*node_modules\/ask-kit\/bin\/ask-kit\.mjs, which is gone; `ask-kit init` rewrites it$/);
assert.match(fs.readFileSync(codexFile, "utf8"), /node_modules\/ask-kit\/bin/, "without fix nothing is written");

// The plugin's SessionStart hook writes them again and says so in one line each.
fs.writeFileSync(path.join(env.ASK_KIT_CONFIG, "config.json"), JSON.stringify({ clients: ["codex", "copilot-cli", "opencode"] }));
const bin = fileURLToPath(new URL("../bin/ask-kit.mjs", import.meta.url));
const r = spawnSync(process.execPath, [bin, "plugin", "start"], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 60_000 });
assert.equal(r.status, 0, r.stderr);
const said = r.stdout.split("\n").filter((l) => l.startsWith("ask-kit: "));
assert.equal(said.length, 2, r.stdout);
assert.match(said[0], /^ask-kit: ✓ codex: ask named .* which is gone; it now runs /);
assert.match(said[1], /^ask-kit: ✓ opencode: /);

const toml = fs.readFileSync(codexFile, "utf8");
assert.ok(!toml.includes(gone), "the old path is gone from Codex's config");
assert.equal(toml.match(/\[mcp_servers\.ask\]/g).length, 1);
assert.match(toml, /\[mcp_servers\.clacks\]/, "the person's own servers are kept");
const oc = JSON.parse(fs.readFileSync(opencodeFile, "utf8"));
assert.equal(oc.theme, "ankh");
assert.ok(!oc.mcp.servers.ask.command.includes(gone));
assert.deepEqual(JSON.parse(fs.readFileSync(copilotFile, "utf8")).mcpServers.ask, theirs, "another program's ask is untouched");

// Afterwards every one is ok, and a second start says nothing.
assert.deepEqual(checkRegistrations(clients).map((x) => x.state), ["ok", "skipped", "ok"]);
const again = spawnSync(process.execPath, [bin, "plugin", "start"], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 60_000 });
assert.ok(!again.stdout.includes("ask-kit: "), again.stdout);

// A registration the person removed stays removed: missing is reported, not added back.
fs.writeFileSync(opencodeFile, JSON.stringify({ theme: "ankh" }));
const removed = by(checkRegistrations(["opencode"], { fix: true })).opencode;
assert.equal(removed.state, "missing");
assert.deepEqual(JSON.parse(fs.readFileSync(opencodeFile, "utf8")), { theme: "ankh" });
assert.ok(SERVE.args.at(-1) === "serve");

console.log("ok");
