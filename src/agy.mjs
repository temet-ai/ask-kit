// Antigravity CLI (`agy`) as an investigator or a router, kept apart from the person's own agy.
//
// agy reads its settings, rules, skills, hooks and MCP servers from ~/.gemini. Run from there, an
// ask would carry all of them (about 15k tokens of rules, skills and other servers' tools on every
// step, measured 2026-12-03), start every MCP server the person configured and fire their hooks as
// if they had opened a session. So agy runs with HOME set to a folder of ask-kit's own. Its sign-in
// still works (agy keeps that outside ~/.gemini), and its conversations stay in that folder, pruned
// after a day. The REPL server it starts gets the real HOME back through its own env.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STATE_ROOT } from "./config.mjs";

export const AGY_HOME = path.join(STATE_ROOT, "agy-home");
const KEEP_MS = 86_400_000;

/** The environment agy runs in: `env` with HOME moved to ask-kit's agy folder. */
export function agyEnv(env) {
  fs.mkdirSync(AGY_HOME, { recursive: true, mode: 0o700 });
  pruneAgy();
  return { ...env, HOME: AGY_HOME };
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
