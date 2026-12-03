// Antigravity CLI (`agy`) as an investigator or a router, kept apart from the person's own agy.
//
// agy reads its settings, rules, skills, hooks and MCP servers from ~/.gemini. Run from there, an
// ask would carry all of them (about 15k tokens of rules, skills and other servers' tools on every
// step, measured 2026-12-03), start every MCP server the person configured and fire their hooks as
// if they had opened a session. So agy runs with HOME set to a folder of ask-kit's own, which links
// to the person's sign-in (agyEnv), and its conversations stay in that folder, pruned after a day. The REPL server it starts gets the real HOME back through its own env.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STATE_ROOT } from "./config.mjs";

export const AGY_HOME = path.join(STATE_ROOT, "agy-home");
// agy shows the model at most about 10,000 characters of a tool result (measured 2026-12-03: 9,653
// shown whole, 12,585 cut). It saves a longer one whole under brain/<conversation>/ and tells the
// model the file. The investigator may not read files itself (agy's view_file reads anywhere once
// allowed), so the REPL reads that file for it with `fullOutput`, which opens nothing outside this
// folder.
export const AGY_OVERFLOW = path.join(AGY_HOME, ".gemini", "antigravity-cli", "brain");
const KEEP_MS = 86_400_000;

/**
 * The environment agy runs in: `env` with HOME moved to ask-kit's agy folder. The config and data
 * folders stay at the real home, where they are not set: agy's sign-in is in ~/.config/antigravity
 * on Linux, and a mise shim finds agy through ~/.config/mise and ~/.local/share/mise. A machine
 * that leaves XDG_CONFIG_HOME unset (infra, deus) otherwise found neither (2026-12-03).
 */
export function agyEnv(env) {
  fs.mkdirSync(AGY_OVERFLOW, { recursive: true, mode: 0o700 });
  pruneAgy();
  const home = env.HOME || os.homedir();
  // Where there is no keyring (a machine reached over SSH), agy keeps its sign-in in this file.
  linkHome(home, path.join(".gemini", "antigravity-cli", "antigravity-oauth-token"));
  // On macOS it is in the login keychain, which is found through ~/Library.
  if (process.platform === "darwin") linkHome(home, "Library");
  return { XDG_CONFIG_HOME: path.join(home, ".config"), XDG_DATA_HOME: path.join(home, ".local", "share"), ...env, HOME: AGY_HOME };
}

/** Links `rel` in ask-kit's agy folder to the same path in the person's home, when that exists. */
function linkHome(home, rel) {
  const real = path.join(home, rel);
  const mine = path.join(AGY_HOME, rel);
  try {
    if (!fs.existsSync(real) || fs.readlinkSync(mine) === real) return;
  } catch {}
  try {
    fs.mkdirSync(path.dirname(mine), { recursive: true, mode: 0o700 });
    fs.rmSync(mine, { force: true });
    fs.symlinkSync(real, mine);
  } catch {}
}

/** The person's own home, for the processes agy starts (the REPL server reads its config there). */
export const realHome = () => process.env.HOME || os.homedir();

/** Session settings: no prompts, and no tools but the repl server's (shell, files and URLs denied). */
export const agySettings = (workspace) =>
  JSON.stringify({
    toolPermission: "always-proceed",
    agentMode: "",
    trustedWorkspaces: [workspace],
    permissions: {
      allow: ["mcp(repl/*)"],
      deny: ["command(*)", "unsandboxed(*)", "write_file(*)", "read_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)"],
    },
    // Never spend AI credits when the plan's quota runs out: the ask fails and another backend is offered.
    useG1Credits: false,
    notifications: false,
    showFeedbackSurvey: false,
  });

/**
 * A workspace for one agy run: `.agents/agents/<name>.md` holds the system prompt (an agent with no
 * built-in tools), and `.agents/mcp_config.json` the MCP servers, when given. Returns the folder.
 */
export function agyWorkspace(dir, { name, description, prompt, mcpServers }) {
  fs.mkdirSync(path.join(dir, ".agents", "agents"), { recursive: true, mode: 0o700 });
  const agent = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\nmainAgent: true\nsubagent: false\ntools: []\n---\n${prompt}\n`;
  writeIfChanged(path.join(dir, ".agents", "agents", `${name}.md`), agent);
  if (mcpServers) writeIfChanged(path.join(dir, ".agents", "mcp_config.json"), JSON.stringify({ mcpServers }));
  return dir;
}

function writeIfChanged(file, text) {
  try {
    if (fs.readFileSync(file, "utf8") === text) return;
  } catch {}
  fs.writeFileSync(file, text, { mode: 0o600 });
}

/** MCP tools agy should list up front rather than behind its tool search. */
export const eager = (names) => Object.fromEntries(names.map((n) => [n, { eager: true }]));

// What agy keeps per run (conversations, their working notes, logs) is removed after a day, checked
// at most once an hour per process. A follow-up after that starts afresh, as an ask thread does.
let prunedAt = 0;
export function pruneAgy(now = Date.now()) {
  if (now - prunedAt < 3_600_000) return;
  prunedAt = now;
  const base = path.join(AGY_HOME, ".gemini", "antigravity-cli");
  for (const sub of ["conversations", "brain", "annotations", "implicit", "presence", "log"]) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(base, sub));
    } catch {
      continue;
    }
    for (const n of names) {
      const p = path.join(base, sub, n);
      try {
        if (now - fs.lstatSync(p).mtimeMs > KEEP_MS) fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  }
}
