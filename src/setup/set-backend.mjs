// A backend switch from the shell, using the existing config without running setup or a model.
import { CONFIG_FILE, loadConfig, replaceBackend, saveConfig } from "../config.mjs";
import { AGENT_CLIS } from "../providers.mjs";
import { writeAgentsMd } from "../agentsmd.mjs";
import { backendName } from "./apply.mjs";

const USAGE = `ask-kit set backend [<provider|configured-name> [model]] [--dry-run] [--json]

  ask-kit set backend                 show the default and configured backends
  ask-kit set backend codex luna
  ask-kit set backend claude haiku
  ask-kit set backend agy hydrogen
  ask-kit set backend agy hydrogen-medium

Providers: codex, claude, agy, copilot. Full model IDs are accepted.
Aliases: codex luna = gpt-6-luna; agy hydrogen = gemini-4-hydrogen-low.
The router and kit overrides follow the old default when they use it.
Separately configured backends are kept. Restart existing agents after a switch.`;

/** Build the new config without writing or changing the caller's copy. */
export function planBackend(config, provider, model) {
  const list = config.backends?.list ?? {};
  let name, backend;
  if (model === undefined && Object.hasOwn(list, provider)) {
    name = provider;
    backend = list[name];
  } else {
    const entry = Object.entries(AGENT_CLIS).find(([kind, cli]) => provider === cli.bin || provider === kind);
    if (!entry) throw new Error(`unknown backend "${provider}". Use codex, claude, agy, copilot, or a configured name: ${Object.keys(list).join(", ") || "none"}.`);
    const [kind, cli] = entry;
    if (model !== undefined && (typeof model !== "string" || !model || /\s/.test(model) || model.startsWith("-"))) throw new Error("model must be one non-empty model name or ID");
    model = model === undefined ? cli.models[0].id : Object.hasOwn(cli.modelAliases ?? {}, model) ? cli.modelAliases[model] : model;
    name = backendName(`${kind}:${model}`);
    const existing = Object.hasOwn(list, name) ? list[name] : null;
    if (existing && (existing.kind !== kind || (existing.model ?? "") !== model)) throw new Error(`backend "${name}" already has different settings; choose its configured name or edit it in ${CONFIG_FILE}`);
    const base = existing ?? (Object.hasOwn(list, provider) && list[provider].kind === kind ? list[provider] : {});
    backend = { ...base, kind };
    if (model) backend.model = model;
    else delete backend.model;
  }
  if (!backend || (backend.kind !== "api" && !Object.hasOwn(AGENT_CLIS, backend.kind))) throw new Error(`backend "${name}" has an unsupported kind`);
  const next = structuredClone(config);
  const from = next.backends?.default;
  next.backends = { ...next.backends, list: { ...next.backends?.list, [name]: structuredClone(backend) } };
  const domains = Object.entries(next.domains ?? {}).filter(([, d]) => from && from !== name && d?.backend === from).map(([n]) => n);
  // A router following the old backend must not keep a model override from another provider.
  if (from && from !== name && next.router?.backend === from) delete next.router.model;
  if (from) replaceBackend(next, from, name);
  next.backends.default = name;
  return { config: next, from, name, domains };
}

export function setCommand(args) {
  if (args.includes("--help") || args.includes("-h")) return console.log(USAGE);
  const options = new Set(["--dry-run", "--json"]);
  const unknown = args.find((a) => a.startsWith("-") && !options.has(a));
  if (unknown) throw new Error(`unknown option "${unknown}"\n${USAGE}`);
  const [what, provider, model, ...extra] = args.filter((a) => !options.has(a));
  if (what !== "backend" || extra.length) throw new Error(USAGE);
  const config = loadConfig();
  const dry = args.includes("--dry-run");
  const plan = provider === undefined ? { config, name: config.backends?.default, domains: [] } : planBackend(config, provider, model);
  if (provider !== undefined && !dry) {
    saveConfig(plan.config);
    writeAgentsMd();
  }
  const backend = plan.config.backends.list[plan.name];
  const result = {
    backend: plan.name,
    kind: backend.kind,
    model: backend.model ?? null,
    router: plan.config.router === false ? false : plan.config.router?.backend ?? plan.name,
    domains: plan.domains,
    ...(provider === undefined ? { available: Object.keys(plan.config.backends.list) } : { previous: plan.from, dryRun: dry }),
  };
  if (args.includes("--json")) return console.log(JSON.stringify(result, null, 2));
  console.log(`${dry && provider !== undefined ? "Would set default" : "Default backend"}: ${plan.name} (${backend.kind}${backend.model ? `, ${backend.model}` : ""})`);
  console.log(`Router: ${result.router === false ? "keywords" : result.router}`);
  if (plan.domains.length) console.log(`Kit overrides${dry ? " to update" : " updated"}: ${plan.domains.join(", ")}`);
  if (provider === undefined) console.log(`Configured backends: ${result.available.join(", ")}\nSwitch: ask-kit set backend <provider|configured-name> [model]`);
  else console.log(dry ? "Dry run; configuration unchanged." : "Restart existing agents to load the change.");
}
