// How ask-kit runs the claude CLI (the router's model and the claude-cli investigator): with its own
// system prompt, no built-in tools, no skills, and none of the person's settings files, so their
// hooks, plugins, permissions, CLAUDE.md and rules stay out of every call. Without these flags one
// short question carried about 20,000 prompt tokens of Claude Code's own setup; with them, about 1,300.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CLAUDE_LEAN = ["--tools", "", "--setting-sources", "", "--disable-slash-commands"];

/**
 * What an investigator run is, for whoever reads its requests (mike): the kit, the ask (`warm` for the
 * warm-up) and the session that asked. Claude Code adds the lines of ANTHROPIC_CUSTOM_HEADERS to each
 * request. This one takes the place of any the run would inherit: a session's own label must not pass
 * to the investigators it starts.
 */
export function originEnv({ kit, ask, asker }) {
  const field = (v) => String(v).replace(/[^\x21-\x3a\x3c-\x7e]+|;/g, "-");
  return { ANTHROPIC_CUSTOM_HEADERS: `${LAUNCHED}; kit=${field(kit)}; ask=${field(ask)}; asker=${field(asker)}` };
}
const LAUNCHED = "x-session-origin: launcher=ask_kit";
/** Takes that header out of `env`: in the investigator's REPL, so a claude started there is not taken for the investigator. */
export function dropOrigin(env) {
  if (env.ANTHROPIC_CUSTOM_HEADERS?.startsWith(LAUNCHED)) delete env.ANTHROPIC_CUSTOM_HEADERS;
}

// Skipping the settings files also skips their `env` block, which can hold what the CLI needs to
// reach a model at all (a proxy, certificates, Bedrock or Vertex settings). That block is passed on
// as environment variables, except plugin folders, which would load plugins again.
const DROP = new Set(["CLAUDE_CODE_PLUGIN_DIRS"]);
export function claudeSettingsEnv(dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude")) {
  try {
    const env = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).env ?? {};
    return Object.fromEntries(Object.entries(env).filter(([k, v]) => !DROP.has(k) && typeof v === "string"));
  } catch {
    return {};
  }
}
