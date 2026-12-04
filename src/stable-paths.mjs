// Paths to Node and to ask-kit that outlive an upgrade, for everything ask-kit writes for later:
// the agents' `ask` registrations (src/setup/register.mjs), the command in the installed skills
// (src/setup/bundle.mjs) and in the guide (src/agentsmd.mjs). process.execPath and ROOT name the
// exact version that is running, and a registration that names them breaks when that version is
// removed: Codex, Copilot CLI and opencode lost `ask` that way when the package was renamed.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";
import { which } from "./platform.mjs";

const BIN = path.join(ROOT, "bin", "ask-kit.mjs");
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** This node by a path that outlives a patch upgrade: a version manager's major-version alias
 *  (mise keeps installs/node/26 pointing at the newest 26.x) when it leads to this binary. */
export function stableNode(exec = process.execPath, version = process.versions.node) {
  const parts = exec.split(path.sep);
  const i = parts.indexOf(version);
  if (i < 0) return exec;
  const alias = [...parts.slice(0, i), version.split(".")[0], ...parts.slice(i + 1)].join(path.sep);
  return real(alias) && real(alias) === real(exec) ? alias : exec;
}

// Where ask-kit runs from only until the next update: Claude Code's plugin cache and npx's cache.
const PASSING = /[\\/](\.claude[\\/]plugins[\\/]cache|_npx)[\\/]/;

/** ask-kit's script by a path that outlives a move or rename of the package: the `ask-kit` link on
 *  PATH when it leads to this script, or to any ask-kit when this one runs from a cache. A checkout
 *  or a clone keeps its own path. */
export function stableBin(bin = BIN, link = which("ask-kit")) {
  const to = link && real(link);
  if (!to || !/[\\/]bin[\\/]ask-kit\.mjs$/.test(to)) return bin;
  return to === real(bin) || PASSING.test(bin) ? link : bin;
}

/** The command a person or an agent runs ask-kit with, as text: node, then the script. */
export const askKitCommand = () => `${stableNode()} ${stableBin()}`;
