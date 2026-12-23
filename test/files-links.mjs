// repo.files() lists what is behind symbolic links: `ask-kit kit link` installs a kit as a link, so a
// folder of linked kits holds nothing else. A link that leads nowhere, in a circle or to more files
// than one listing reads does not cost the listing. No network, no model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-files-links-")));
process.env.ASK_KIT_CONFIG = path.join(tmp, "config");
process.env.ASK_KIT_STATE = path.join(tmp, "state");
const { makeRepo, withAt } = await import("../domains/code/repo.mjs");
const { checkCitations } = await import("../src/citations.mjs");
const { loadDomain } = await import("../src/domains.mjs");
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const link = (to, at) => {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(to, at);
};
const push = () => {};

// 1. A folder of linked kits, asked about as the investigator does: repo.at(folder), and path.
const kits = path.join(tmp, "config", "kits");
for (const k of ["watch", "clacks"]) {
  put(path.join(tmp, "src", k, "ask-kit.toml"), `name = "${k}"\n`);
  link(path.join(tmp, "src", k), path.join(kits, k));
}
const here = path.join(tmp, "watch-house");
execFileSync("git", ["init", "-q", here]);
put(path.join(here, "duty.md"), "Angua\n");
const repo = withAt(makeRepo({ root: here, push, noteMissing: true }), { push, act: true });
const linked = await repo.at(kits).files();
assert.deepEqual([...linked], ["clacks/ask-kit.toml", "watch/ask-kit.toml"], `linked kits listed: ${JSON.stringify([...linked])}`);
assert.equal(linked.complete, true);
assert.equal((await repo.files("**/ask-kit.toml", { path: kits })).total, 2);

// 2. A link to nowhere and a link in a circle: the rest is listed, and nothing is missing from it.
link(path.join(tmp, "nowhere"), path.join(kits, "gone"));
link(kits, path.join(tmp, "src", "watch", "loop"));
link("self", path.join(kits, "self"));
const round = await repo.at(kits).files();
assert.deepEqual([...round], ["clacks/ask-kit.toml", "watch/ask-kit.toml"]);
assert.equal(round.complete, true);
await assert.rejects(repo.at(kits).files("["), /error parsing glob/, "a glob that cannot be read is still an error");
await assert.rejects(makeRepo({ root: here, push }).files(null, { path: "nowhere" }), /nowhere/, "and so is a folder that is not there");

// 3. What git ignores stays out behind a link too.
put(path.join(here, ".gitignore"), "node_modules/\n");
put(path.join(tmp, "deps", "index.js"), "1\n");
link(path.join(tmp, "deps"), path.join(here, "node_modules"));
assert.deepEqual([...(await repo.files())], ["duty.md"]);

// 4. A cited name is the only one of its kind though a link leads to it as well.
put(path.join(here, "docs", "v2", "patrol.mjs"), "one\ntwo\nthree\n");
link("v2", path.join(here, "docs", "latest"));
assert.deepEqual([...(await repo.files("**/patrol.mjs"))], ["docs/latest/patrol.mjs", "docs/v2/patrol.mjs"]);
assert.deepEqual([...(await repo.files("**/patrol.mjs", { follow: false }))], ["docs/v2/patrol.mjs"]);
const cited = await checkCitations("The patrol starts in patrol.mjs:2.", { name: "code", makeGlobals: () => ({ repo }) }, {});
assert.match(cited.text, /docs\/v2\/patrol\.mjs:2/, "the shortened citation is given in full");

// 5. A kit folder's `exclude` is not passed by under a link's name.
const notes = path.join(tmp, "notes");
put(path.join(notes, "keys", "seal.txt"), "the Patrician's seal\n");
put(path.join(notes, "diary.md"), "rain\n");
link("keys", path.join(notes, "drawer"));
put(path.join(kits, "notes", "ask-kit.toml"), `name = "notes"\nsays = "my notes"\n[[sources]]\nkind = "folder"\nname = "notes"\npath = "${notes}"\nexclude = ["keys/**"]\n`);
put(path.join(tmp, "config", "config.json"), JSON.stringify({ version: 1, sources: [], backends: { default: "x", list: { x: { kind: "api", preset: "ollama", model: "none" } } }, domains: { notes: {} } }));
const kit = (await loadDomain("notes")).makeGlobals({ push, config: {} });
assert.deepEqual([...(await kit.notes.files())], ["diary.md"]);

// 6. Links that lead to more than one listing reads: the folder's own files, and a note that says so.
//    300 files at 900-character paths behind 130 links are over 32 MB of names.
const deep = path.join(tmp, "l-space", ...Array(3).fill("shelf".repeat(45)));
fs.mkdirSync(deep, { recursive: true });
for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(deep, `${"book".repeat(45)}${i}`), "");
for (let i = 0; i < 130; i++) link(path.join(tmp, "l-space"), path.join(here, "library", `door-${i}`));
const far = await repo.files();
assert.ok(far.includes("duty.md") && far.includes("docs/v2/patrol.mjs"), "its own files are all there");
assert.ok(!far.some((f) => f.startsWith("library/")));
assert.equal(far.complete, false);
assert.match(far.cut, /links were not followed/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");
process.exit(0);
