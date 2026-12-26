// Whether another version of ask-kit has been installed since this server started. A client starts
// `serve` once and keeps it, so a session that was open before an upgrade goes on with the old one.
import fs from "node:fs";
import path from "node:path";
import { ROOT, VERSION } from "./config.mjs";

const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

/**
 * { version, plugin } of the ask-kit that a new session would run, when that is another version than
 * `running`; else null. npm replaces the files under `root`. Claude Code gives each version of a
 * plugin its own folder, <plugins>/cache/<marketplace>/<plugin>/<version>, and names the one in use
 * in <plugins>/installed_plugins.json.
 */
export function newerInstalled(root = ROOT, running = VERSION) {
  try {
    const { version } = read(path.join(root, "package.json"));
    if (version !== running) return { version, plugin: false };
    if (path.basename(root) !== running) return null;
    const plugin = path.dirname(root);
    const market = path.dirname(plugin);
    const installs = read(path.join(market, "..", "..", "installed_plugins.json")).plugins?.[`${path.basename(plugin)}@${path.basename(market)}`] ?? [];
    if (!installs.length || installs.some((i) => i.installPath === root || i.version === running)) return null;
    return { version: installs[0].version, plugin: true };
  } catch {
    return null; // not installed that way, or the record cannot be read
  }
}

/** The line that tells a caller about it, once for each version; "" when there is nothing to say. */
export function installedNote(look = newerInstalled) {
  let said = null;
  return () => {
    const found = look();
    if (!found?.version || found.version === said) return "";
    said = found.version;
    return `\n\n[ask-kit ${found.version} is installed, and this session still runs ${VERSION}: ${found.plugin ? "/reload-plugins or a new session" : "restarting the agent"} loads it]`;
  };
}
