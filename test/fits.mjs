// Where a kit fits (src/fits.mjs): the markers a kit's `fits` lists are looked for from the folder
// `ask-kit serve` starts in, and the `ask` tool describes only the kits that fit, naming the rest.
// A named kit still answers when the caller passes it as `about`, and the config can widen or
// narrow a kit's fit. No model and no network: a scripted backend on 127.0.0.1.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fakeBackend } from "./fixtures/shot-kit/fake-backend.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-fits-")));
const config = path.join(tmp, "config");
const state = path.join(tmp, "state");
process.env.ASK_KIT_CONFIG = config;
process.env.ASK_KIT_STATE = state;
const { checkFits, fitsFolder, folderView } = await import("../src/fits.mjs");

const write = (rel, text = "") => {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// The manifest check: a list of names, folders, { file, has } and { remote }.
assert.deepEqual(checkFits(undefined), []);
assert.deepEqual(checkFits(["Cargo.toml", "*.tf", "~/.config", "${WATCH_DIR}", "kit/ask-kit.toml", { file: "package.json", has: '"ink"\\s*:' }, { file: "*.tf" }, { remote: "gitlab" }]), []);
assert.match(checkFits("Cargo.toml").join(), /a list of markers/);
assert.match(checkFits([]).join(), /a list of markers/);
assert.match(checkFits(["../elsewhere"]).join(), /without \.\./);
assert.match(checkFits([{ file: "package.json", has: "(" }]).join(), /fits\[0\]\.has: \( is not a regular expression/);
assert.match(checkFits([{ remote: "[" }]).join(), /fits\[0\]\.remote/);
assert.match(checkFits([{ file: "a", remote: "b" }]).join(), /\{ file = /);
assert.match(checkFits([42]).join(), /fits\[0\]: a name, a folder/);

// A repository, the Watch House: a marker is found in the folder, above it up to the repository
// root, and up to two levels below the root, never in hidden or generated folders below it.
write("watch-house/.git/config", '[remote "origin"]\n\turl = git@gitlab.example.com:ankh-morpork/watch.git\n');
write("watch-house/Cargo.toml", '[package]\nname = "watch"\n');
write("watch-house/docs/duty-roster.md", "# Duty roster\n");
write("watch-house/app/package.json", '{ "dependencies": { "ink": "^6.0.0" } }\n');
write("watch-house/crates/clacks/package.json", '{ "dependencies": { "react": "^19.0.0" } }\n');
write("watch-house/crates/clacks/main.tf", "");
write("watch-house/node_modules/left.tf", "");
write("watch-house/.hidden/right.tf", "");
write("watch-house/cells/inner/innermost/.keep", "");
// Above the repository: never searched from inside it.
write("Makefile", "");
const inner = path.join(tmp, "watch-house/cells/inner/innermost");
const v = folderView(inner);
assert.equal(v.root, path.join(tmp, "watch-house"));
assert.equal(fitsFolder(["Cargo.toml"], v), "Cargo.toml", "found at the repository root, above the folder");
assert.equal(fitsFolder(["*.md"], v), "*.md", "found two levels below the root");
assert.equal(fitsFolder(["*.tf"], v), null, "three levels down, in node_modules and in a hidden folder: not found");
assert.equal(fitsFolder([".hidden"], v), ".hidden", "a hidden folder can be a marker itself");
assert.equal(fitsFolder(["Makefile"], v), null, "nothing above the repository root");
assert.deepEqual(fitsFolder([{ file: "package.json", has: '"ink"\\s*:' }], v), { file: "package.json", has: '"ink"\\s*:' });
assert.equal(fitsFolder([{ file: "package.json", has: '"react"\\s*:' }], v), null, "crates/clacks/package.json is three levels down");
assert.equal(fitsFolder(["crates/clacks/package.json"], v), "crates/clacks/package.json", "a relative path is looked for from the folder up to the root");
assert.equal(fitsFolder(["crates/*/main.tf"], v), null, "a glob is allowed only in the last part");
assert.equal(fitsFolder(["crates/clacks/*.tf"], v), "crates/clacks/*.tf");
assert.deepEqual(fitsFolder([{ remote: "gitlab" }], v), { remote: "gitlab" });
assert.equal(fitsFolder([{ remote: "github\\.com" }], v), null);
// A folder marker: the folder and everything below it; ${KEY} is the kit's setting.
const fill = (s) => s.replace("${WATCH_DIR}", path.join(tmp, "watch-house"));
assert.equal(fitsFolder(["${WATCH_DIR}"], v, fill), "${WATCH_DIR}");
assert.equal(fitsFolder(["${WATCH_DIR}"], folderView(tmp), fill), null, "not the folder above it");
assert.equal(fitsFolder(["${UNSET_DIR}"], v, (s) => s.replace("${UNSET_DIR}", "")), null, "an empty setting is no folder");
assert.equal(fitsFolder(["/nonexistent.invalid/watch"], v), null);
// A marker the config got wrong counts as found, so a typo never hides a kit.
assert.deepEqual(fitsFolder([{ remote: "(" }], v), { remote: "(" });

// A worktree's .git is a file naming its git dir, whose commondir holds the remotes.
write("watch-house/.git/worktrees/night-shift/commondir", "../..\n");
write("night-shift/.git", `gitdir: ${path.join(tmp, "watch-house/.git/worktrees/night-shift")}\n`);
assert.deepEqual(fitsFolder([{ remote: "ankh-morpork/watch" }], folderView(path.join(tmp, "night-shift"))), { remote: "ankh-morpork/watch" });

// Outside a repository the folder itself is the project: below it, not above it.
write("loose/assay.csv", "metal,carats\ngold,24\n");
write("loose/mint/coins.log", "");
const loose = folderView(path.join(tmp, "loose"));
assert.equal(loose.root, null);
assert.equal(fitsFolder(["*.csv"], loose), "*.csv");
assert.equal(fitsFolder(["*.log"], loose), "*.log");
assert.equal(fitsFolder(["Makefile"], loose), null);

// Through `ask-kit serve`: two kits with markers, one without. In the Watch House the tool describes
// clacks (its package.json has ink) and the everywhere kit, and only names mint.
const kit = (name, extra) => {
  const dir = path.join(config, "kits", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ask-kit.toml"), `name = "${name}"\nsays = "the ${name} of Ankh-Morpork"\n${extra}\n[[sources]]\nkind = "module"\nname = "${name}"\nmodule = "m.mjs"\n`);
  fs.writeFileSync(path.join(dir, "m.mjs"), "export const make = () => ({ roster: () => ['Sam Vimes'] });\n");
};
kit("clacks", `fits = [{ file = "package.json", has = '"ink"\\s*:' }]`);
kit("mint", `fits = ["*.ledger", "\${MINT_DIR}"]\n[[settings]]\nkey = "MINT_DIR"\ndefault = "${path.join(tmp, "mint-street")}"`);
kit("guild", "");
write("mint-street/vault/.keep", "");
const fake = await fakeBackend([() => ({ answer: "The Mint keeps the ledger." })]);
const cfg = { version: 1, sources: [], backends: { default: "fake", list: { fake: fake.backend } }, domains: { clacks: {}, mint: {}, guild: {} }, router: false };
const env = { ...process.env, ASK_KIT_CONFIG: config, ASK_KIT_STATE: state, ASK_KIT_SESSION: "fits-test" };
delete env.ASK_KIT_DOMAIN;
const served = async (cwd, domains = cfg.domains, run) => {
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ ...cfg, domains }));
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "bin", "ask-kit.mjs"), "serve"], env, cwd, stderr: "inherit" }));
  const tool = (await c.listTools()).tools.find((t) => t.name === "ask");
  const out = run ? await run(c) : null;
  await c.close();
  return { tool, about: tool.inputSchema.properties.about, out };
};
const says = (n) => `${n}: the ${n} of Ankh-Morpork`;
const lines = (about) => about.description.split("\n");
const named = /These answer about kinds of folder other than this one; pass one by name when the question is about it: (.*)\.$/;

// A kit that is only named still answers when the caller passes its name.
const house = await served(path.join(tmp, "watch-house"), cfg.domains, (c) => c.callTool({ name: "ask", arguments: { question: "who keeps the ledger?", about: "mint", early: false } }));
assert.ok(lines(house.about).includes(says("clacks")) && lines(house.about).includes(says("guild")));
assert.ok(!house.about.description.includes(says("mint")), "mint's says is left out");
assert.equal(house.about.description.match(named)?.[1], "mint");
assert.deepEqual([...house.about.enum].sort(), ["clacks", "guild", "mint"], "every kit stays in the enum");
assert.match(house.tool.description, /It goes to one of: clacks, guild \(the `about` parameter says what each answers, and names more for work in other folders\)/);
assert.ok(!house.out.isError, house.out.content.map((x) => x.text).join("\n"));
assert.match(house.out.content[0].text, /The Mint keeps the ledger\./);
const rows = fs.readFileSync(path.join(state, "router", "fits-test.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
assert.deepEqual(rows.filter((x) => x.domain).map((x) => [x.domain, x.how]), [["mint", "caller"]]);

// Inside mint's folder (its setting names it) mint is described, and clacks is named.
const street = await served(path.join(tmp, "mint-street/vault"));
assert.ok(lines(street.about).includes(says("mint")));
assert.equal(street.about.description.match(named)?.[1], "clacks");

// The config replaces a kit's markers: true describes it everywhere, false only names it.
const widened = await served(path.join(tmp, "watch-house"), { clacks: { fits: false }, mint: { fits: true }, guild: {} });
assert.ok(lines(widened.about).includes(says("mint")));
assert.equal(widened.about.description.match(named)?.[1], "clacks");
// A list of markers from the config is used instead of the kit's.
const listed = await served(path.join(tmp, "watch-house"), { clacks: {}, mint: { fits: ["Cargo.toml"] }, guild: {} });
assert.ok(lines(listed.about).includes(says("mint")));
assert.doesNotMatch(listed.about.description, named, "nothing is left to name");

// When no kit fits and every kit has markers, the tool describes them all rather than none.
const empty = await served(path.join(tmp, "loose"), { clacks: {}, mint: { fits: ["*.ledger"] } });
assert.ok(lines(empty.about).includes(says("clacks")) && lines(empty.about).includes(says("mint")));

await fake.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
