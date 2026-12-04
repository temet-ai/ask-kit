// Registering ask-kit's MCP server, `ask`, with each coding agent, in that agent's own way, and
// removing it again. Each entry returns {client, what, run()} so setup can show the change first.
//
//   Claude Code   `claude mcp add -s user ask -- node <ask-kit> serve`
//   Codex         a marked [mcp_servers.ask] block in config.toml, with a 600 s tool timeout
//   Copilot CLI   mcpServers.ask in ~/.copilot/mcp-config.json
//   Gemini CLI    mcpServers.ask in ~/.gemini/settings.json ($GEMINI_CLI_HOME replaces ~/.gemini)
//   opencode      mcp.ask in ~/.config/opencode/opencode.json
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_PRESETS } from "../providers.mjs";
import { which } from "../platform.mjs";
import { stableBin, stableNode } from "../stable-paths.mjs";
import { claudePlugin } from "./bundle.mjs";

export { stableNode, stableBin } from "../stable-paths.mjs";
export const SERVE = { command: stableNode(), args: [stableBin(), "serve"] };
const home = (...p) => path.join(os.homedir(), ...p);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Run a CLI to completion (Windows .cmd shims included); throws with its output on failure. */
function cli(bin, args) {
  const full = which(bin);
  if (!full) throw new Error(`${bin} is not on PATH`);
  const shell = process.platform === "win32" && /\.(cmd|bat)$/i.test(full);
  const r = spawnSync(shell ? `"${full}"` : full, args.map((a) => (shell && /[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)), { encoding: "utf8", timeout: 30_000, shell });
  if (r.status !== 0) throw new Error(`${bin} ${args.slice(0, 3).join(" ")}: ${(r.stderr || r.stdout || r.error?.message || "").trim().slice(0, 300)}`);
  return r.stdout;
}

function claudeCode() {
  // The plugin starts its own `ask` server; a user-scope one as well would give Claude Code two.
  const plugin = claudePlugin();
  if (plugin) return { client: "claude-code", what: `Claude Code: the ${plugin} plugin already provides \`ask\``, run() {}, remove() {} };
  let exists = false;
  try {
    cli("claude", ["mcp", "get", "ask"]);
    exists = true;
  } catch {}
  return {
    client: "claude-code",
    what: `${exists ? "replace" : "add"} the user-scope MCP server "ask" in Claude Code`,
    run() {
      if (exists) cli("claude", ["mcp", "remove", "-s", "user", "ask"]);
      cli("claude", ["mcp", "add", "-s", "user", "ask", "--", SERVE.command, ...SERVE.args]);
    },
    remove() {
      if (exists) cli("claude", ["mcp", "remove", "-s", "user", "ask"]);
    },
  };
}

const CODEX_ENV_VARS = [
  ...new Set(Object.values(API_PRESETS).map((p) => p.keyEnv).filter(Boolean)),
  "ASK_KIT_CONFIG",
  "ASK_KIT_STATE",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "XDG_DATA_HOME",
];

const TOML_MARK = ["# >>> ask-kit (managed by `ask-kit setup`; edits inside are replaced)", "# <<< ask-kit"];
function codex() {
  const file = path.join(process.env.CODEX_HOME || home(".codex"), "config.toml");
  const block = [
    TOML_MARK[0],
    "[mcp_servers.ask]",
    `command = ${JSON.stringify(SERVE.command)}`,
    `args = [${SERVE.args.map((a) => JSON.stringify(a)).join(", ")}]`,
    // Codex drops a tool call at 60 s unless told otherwise; an investigation can take minutes.
    "tool_timeout_sec = 600",
    "startup_timeout_sec = 30",
    // Codex starts MCP servers with only HOME, PATH, USER and a few more, so an API key kept in the
    // environment, or a moved config folder, would be missing. Pass them through by name.
    `env_vars = [${CODEX_ENV_VARS.map((v) => JSON.stringify(v)).join(", ")}]`,
    // A fresh Codex asks before every MCP tool call, and `codex exec` then fails the call. ask only
    // reads transcripts and the repository, so it runs without asking.
    "[mcp_servers.ask.tools.ask]",
    'approval_mode = "approve"',
    TOML_MARK[1],
  ].join("\n");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const managed = text.includes(TOML_MARK[0]);
  const re = new RegExp(`\\n*${esc(TOML_MARK[0])}[\\s\\S]*?${esc(TOML_MARK[1])}\\n?`);
  if (!managed && /^\[mcp_servers\.ask\]/m.test(text)) {
    return { client: "codex", what: `skip: ${file} already has an [mcp_servers.ask] that ask-kit did not write`, skip: true, current: null, run() {}, remove() {} };
  }
  // The block ask-kit wrote holds command and args as JSON strings.
  const mine = managed ? (re.exec(text)?.[0] ?? "") : "";
  const value = (key) => {
    try {
      return JSON.parse(new RegExp(`^${key} = (.+)$`, "m").exec(mine)?.[1] ?? "null");
    } catch {
      return null;
    }
  };
  return {
    client: "codex",
    what: `${managed ? "update" : "add"} [mcp_servers.ask] in ${file} (tool_timeout_sec = 600)`,
    current: managed ? { command: value("command"), args: value("args") ?? [] } : null,
    run() {
      const next = managed ? text.replace(re, `\n\n${block}\n`) : `${text.replace(/\n*$/, text ? "\n\n" : "")}${block}\n`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, next);
    },
    remove() {
      if (managed) fs.writeFileSync(file, text.replace(re, "\n"));
    },
  };
}

/** A JSON config file whose `keyPath` object holds the agent's MCP servers. keyPath may be a
 *  function, called only when writing; `current` looks in `readAt` (every key path the agent has used). */
function jsonServer(client, file, keyPath, entry, readAt = [keyPath]) {
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  };
  let at = typeof keyPath === "string" ? keyPath : null;
  const where = () => (at ??= keyPath());
  return {
    client,
    get what() {
      return `set ${where()}.ask in ${file}`;
    },
    get current() {
      const j = read();
      const e = readAt.map((k) => k.split(".").reduce((o, p) => o?.[p], j)?.ask).find((x) => x && typeof x === "object");
      if (!e) return null;
      // opencode keeps the program and its arguments in one array.
      return Array.isArray(e.command) ? { command: e.command[0], args: e.command.slice(1) } : { command: e.command, args: e.args ?? [] };
    },
    run() {
      const keyPath = where();
      const j = read();
      // keyPath may be nested ("mcp.servers"): create each level that is missing.
      const parent = keyPath.split(".").reduce((o, k) => (o[k] = o[k] && typeof o[k] === "object" ? o[k] : {}), j);
      parent.ask = entry;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(j, null, 2) + "\n");
    },
    remove() {
      const j = read();
      const parent = where().split(".").reduce((o, k) => o?.[k], j);
      if (!parent?.ask) return;
      delete parent.ask;
      fs.writeFileSync(file, JSON.stringify(j, null, 2) + "\n");
    },
  };
}

/** opencode's major version; 2 (the current one) when it can't be read. */
function opencodeMajor() {
  try {
    const m = /(\d+)\.\d+/.exec(cli("opencode", ["--version"]));
    return m ? Number(m[1]) : 2;
  } catch {
    return 2;
  }
}

export const REGISTER = {
  "claude-code": claudeCode,
  codex,
  "copilot-cli": () =>
    jsonServer("copilot-cli", path.join(process.env.COPILOT_HOME || home(".copilot"), "mcp-config.json"), "mcpServers", { type: "local", ...SERVE, tools: ["*"] }),
  "gemini-cli": () => jsonServer("gemini-cli", path.join(process.env.GEMINI_CLI_HOME || home(".gemini"), "settings.json"), "mcpServers", { ...SERVE, timeout: 600_000 }),
  // opencode 2 reads servers from mcp.servers; opencode 1 read them from mcp itself. Its version is
  // asked only when writing, so reading the registration starts no program.
  opencode: () =>
    jsonServer(
      "opencode",
      path.join(process.env.XDG_CONFIG_HOME || home(".config"), "opencode", "opencode.json"),
      () => (opencodeMajor() >= 2 ? "mcp.servers" : "mcp"),
      { type: "local", command: [SERVE.command, ...SERVE.args], enabled: true, timeout: 600_000 },
      ["mcp.servers", "mcp"],
    ),
};

// ask-kit's script or command as a registration names it: …/bin/ask-kit.mjs, …/bin/ask-kit, ask-kit, or the npm package.
const ASK_KIT = /(^|[\\/])ask-kit(\.mjs)?$|^@temet-ai\/ask-kit(@|$)/;

/** The paths a registration names that no longer exist: its program, and ask-kit's script among its
 *  arguments. A bare command name ("node") is looked up the way the agent would, on PATH. */
export function missingPaths(reg) {
  if (!reg?.command) return [];
  const script = (reg.args ?? []).find((a) => /[\\/]ask-kit(\.mjs)?$/.test(a));
  return [reg.command, script].filter((p) => p && !(path.isAbsolute(p) ? fs.existsSync(p) : which(p)));
}

/**
 * Where each agent's `ask` stands, for the clients setup registered (config.clients): ok, missing (no
 * registration), broken (it names a program or script that is gone, as when the package was renamed
 * or moved), or skipped (another program owns the name). With fix, a broken one is written again
 * with SERVE; a missing one is left, since the person may have removed it on purpose.
 */
export function checkRegistrations(clients = [], { fix = false } = {}) {
  const out = [];
  for (const client of clients) {
    // Claude Code's `ask` comes from the plugin, or from `claude mcp`, which this does not read.
    if (client === "claude-code" || !REGISTER[client]) continue;
    let r;
    try {
      r = REGISTER[client]();
    } catch (e) {
      out.push({ client, state: "unreadable", error: e.message });
      continue;
    }
    const was = r.current;
    // An `ask` that does not run ask-kit belongs to someone else, whatever state it is in.
    if (r.skip || (was && ![was.command, ...(was.args ?? [])].some((a) => ASK_KIT.test(String(a))))) {
      out.push({ client, state: "skipped", what: r.skip ? r.what.replace(/^skip: /, "") : `its ask runs ${[was.command, ...(was.args ?? [])].join(" ")}, which is not ask-kit` });
      continue;
    }
    const gone = missingPaths(was);
    const row = { client, state: !was ? "missing" : gone.length ? "broken" : "ok", registered: was, gone };
    if (fix && row.state === "broken") {
      try {
        r.run();
        Object.assign(row, { fixed: true, now: SERVE });
      } catch (e) {
        row.error = e.message;
      }
    }
    out.push(row);
  }
  return out;
}

/** One line for a person about a row of checkRegistrations. */
export function registrationLine(row) {
  const run = (reg) => [reg.command, ...(reg.args ?? [])].join(" ");
  if (row.state === "ok") return `✓ ${row.client}: ask runs ${run(row.registered)}`;
  if (row.state === "missing") return `· ${row.client}: no ask registered; \`ask-kit setup\` adds it`;
  if (row.state === "skipped") return `· ${row.client}: ${row.what}`;
  if (row.state === "unreadable") return `✗ ${row.client}: ${row.error}`;
  if (row.fixed) return `✓ ${row.client}: ask named ${row.gone.join(" and ")}, which is gone; it now runs ${run(row.now)}`;
  return `✗ ${row.client}: ask names ${row.gone.join(" and ")}, which is gone${row.error ? ` (rewriting failed: ${row.error})` : "; `ask-kit init` rewrites it"}`;
}
