// ~/.config/ask-kit/AGENTS.md: ask-kit's whole interface as files, written for an agent.
// ask-kit rewrites it on every run (init, setup, apply, doctor, serve)
// with this machine's real paths and current config, so one line pasted into any agent works:
// "Read ~/.config/ask-kit/AGENTS.md, then <what you want>".
import fs from "node:fs";
import path from "node:path";
import { CONFIG_DIR, CONFIG_FILE, KEYS_FILE, ROOT, STATE_ROOT, loadConfig } from "./config.mjs";
import { domainDirs, listDomains } from "./domains.mjs";
import { kitDirs, kitsLeftOut } from "./kits.mjs";
import { askKitCommand } from "./stable-paths.mjs";

export const AGENTS_MD = path.join(CONFIG_DIR, "AGENTS.md");

const leftOut = (c) => {
  try {
    return kitsLeftOut(c);
  } catch {
    return {};
  }
};

export function agentsMd() {
  let c = null;
  try {
    c = loadConfig({ required: false });
  } catch {}
  const cmd = askKitCommand();
  const now = c
    ? [
        `- Transcripts read: ${c.sources?.join(", ") || "none"}`,
        `- Agents with \`ask\`: ${c.clients?.join(", ") || "none"}`,
        `- Investigator models (backend names): ${Object.entries(c.backends?.list ?? {}).map(([n, b]) => `${n}${n === c.backends.default ? " (default)" : ""} = ${b.kind}${b.preset ? ` ${b.preset}` : ""}${b.model ? ` ${b.model}` : ""}`).join("; ")}`,
        `- Domains: ${Object.entries(c.domains ?? {}).map(([n, d]) => `${n}${d.enabled === false ? " (off)" : ""}${d.backend ? ` on ${d.backend}` : ""}`).join(", ")}`,
        `- Router: ${c.router === false ? "keyword rules (router: false)" : `one-word call to ${c.router?.backend ?? c.backends?.default}`}`,
        ...Object.entries(leftOut(c)).map(([n, why]) => `- Left out of \`ask\` here: ${n} (${why})`),
      ].join("\n")
    : "Not set up yet. Run the setup conversation below.";
  return `# ask-kit

<!-- Written by ask-kit on every run. Edits here are overwritten; change the files it names. -->

ask-kit gives coding agents one tool, \`ask\`: a question in plain words goes to a cheap
investigator model with a JavaScript REPL and ready-made scripts, which digs through this
machine's agent transcripts (sessions) or the current repository (code) outside the calling
agent's context, and answers with evidence. This file is its whole interface: everything it
does is set by the files below, and you change ask-kit by changing them or running its command.

The command: \`${cmd}\` (below: \`ask-kit\`).

## Now

${now}

## Files

| What | Where |
|---|---|
| Config: sources, backends, domains, router | \`${CONFIG_FILE}\` |
| Pasted API keys (mode 0600; the config only names where a key is) | \`${KEYS_FILE}\` |
| What ask-kit installed into each agent, with hashes | \`${path.join(CONFIG_DIR, "installed.json")}\` |
| Your kits (an \`ask-kit.toml\` folder each, installed or linked) | \`${kitDirs()[0]}\` |
| Your own domains (win over built-ins of the same name) | \`${domainDirs()[0]}\` |
| Built-in domains | \`${domainDirs()[1]}\` |
| Journals (one JSON line per ask and per cell), REPL snapshots, warm sessions, code maps | \`${STATE_ROOT}\` |
| ask-kit itself | \`${ROOT}\` |

Domains available now (yours and built-in): ${listDomains().join(", ")}.

A kit is a folder with an \`ask-kit.toml\` manifest: what it answers (\`says\`), its sources (a
\`folder\`, a \`cli\` program, or a JS \`module\`), and optionally \`instructions.md\`, \`scripts/\` and
\`bench/questions.json\`. ask-kit generates the API and default instructions from the sources. The
older form, a domain, is a folder with \`domain.mjs\`, \`api.d.ts\`, \`instructions.md\` and
\`scripts/*.mjs\`. Editing any of these re-warms the investigator on its next question; nothing
needs restarting.

## Doing things

Match the request to one of these. Show the user what will change before changing it.

- **Switch the default backend**: \`ask-kit set backend codex luna\`,
  \`ask-kit set backend claude haiku\`, or \`ask-kit set backend agy hydrogen\`.
  A configured backend name also works. Omit the choice to see the current default;
  \`--dry-run\` previews a change. Kit overrides and a router using the old default follow it;
  separately configured choices stay. Restart existing agents to load the change.
- **Set up, or change transcripts, agents and domains**: run
  \`ask-kit questions\`, ask the user the questions it prints (options, suggestion and why
  included), write the answers as JSON, show \`ask-kit apply <file> --dry-run\`, then apply. The
  ask-kit-setup skill has the details. Restart the agents afterwards so they load \`ask\`. A kit
  left out for a setting it needs (under Now) is one of those questions.
- **Ask something from the shell**: \`ask-kit ask [--domain sessions|code] [--backend name] "question"\`;
  \`--continue\` follows up.
- **Check it**: \`ask-kit doctor\`.
- **Improve kits from use**: \`ask-kit improve\` lists each kit’s pending journal; \`ask-kit improve <name>\`
  gives its evidence and completion record. Follow the ask-kit-improve skill or ask-kit-tuner agent.
- **Add a kit someone shared** (a GitHub repo with the topic \`ask-kit\`, or \`ask-kit-domain\`):
  \`ask-kit kit install <repo>\` shows its sources, what it can change (\`acts\`) and what it runs
  at install; it is code that runs with the user's rights, so tell the user, and only on their
  yes run it again with \`--yes\`. \`ask-kit gallery\` lists shared kits.
- **Make a kit**: \`ask-kit kit new <name> --from folder:<path>|cli:<command>\` writes the manifest;
  \`ask-kit kit link <dir>\` uses a working folder in place; \`ask-kit kit test <name>\` runs its
  bench. \`ask-kit kit list\` shows them. The ask-kit-domain skill has the details.
- **Put the skills, agents and rule into an agent installed later**: \`ask-kit init\`.
- **Remove it**: \`ask-kit uninstall\` (registrations, and the skills, agents and rule it wrote,
  except files the user has edited).

## Lines to paste into any agent

- \`Read ${AGENTS_MD}, then set up ask-kit for me.\`
- \`Read ${AGENTS_MD}, then switch ask's default model to <name>.\`
- \`Read ${AGENTS_MD}, then add this kit: github.com/<owner>/<repo>\`
- \`Read ${AGENTS_MD}, then make a kit for <a tool, folder or service> and prove it on real questions from my sessions.\`
- \`Read ${AGENTS_MD}, then write a RECIPE.md for my <name> kit the way the ask-kit-domain skill describes, push it to a public GitHub repo and add the topic ask-kit.\`

## Rules

- Never print, copy or move an API key. Config holds only references (\`{env}\` or \`{file, var}\`).
- An investigator can act in its domain (edit, run, change), not only read. Give a domain you write the actions its domain needs.
- It may run any command, and is told to change only what the request asks for. \`act: false\` on \`ask\` (\`--no-act\` on \`ask-kit ask\`) keeps an ask read-only. Name a kit's acting calls in \`acts\` (\`<source>.<function>\` or the command) so the host can hold them back then.
- Prefer a script over a longer instruction: a script is tested by every question that uses it.
`;
}

/** Write AGENTS.md when it changed. Never throws: it is a convenience, not a step that can fail a run. */
export function writeAgentsMd() {
  try {
    const text = agentsMd();
    let old = null;
    try {
      old = fs.readFileSync(AGENTS_MD, "utf8");
    } catch {}
    if (old !== text) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(AGENTS_MD, text);
    }
  } catch {}
  return AGENTS_MD;
}
