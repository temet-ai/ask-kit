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
const all = async (r, ...a) => [...(await r.files(...a))];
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

// 3. What git ignores stays out behind a link too: a link that is ignored, and one to an ignored folder.
put(path.join(here, ".gitignore"), "node_modules/\n/build/\n");
put(path.join(tmp, "deps", "index.js"), "1\n");
link(path.join(tmp, "deps"), path.join(here, "node_modules"));
put(path.join(here, "build", "site", "map.html"), "<p>\n");
link("../build/site", path.join(here, "docs", "site"));
assert.deepEqual(await all(repo), ["duty.md"]);
assert.deepEqual(await all(repo, "**/*.html"), []);
assert.deepEqual(await all(repo, null, { path: "build" }), ["build/site/map.html"], "a path aimed at it lists it, as before");

// 4. A file of the repository is listed once, under its own name; a glob or path that only the link's
//    name fits still finds it. A cited name is the only one of its kind though a link leads to it.
put(path.join(here, "docs", "v2", "patrol.mjs"), "one\ntwo\nthree\n");
link("v2", path.join(here, "docs", "latest"));
link("duty.md", path.join(here, "ROSTER.md"));
assert.deepEqual(await all(repo), ["docs/v2/patrol.mjs", "duty.md"]);
assert.deepEqual(await all(repo, "**/patrol.mjs"), ["docs/v2/patrol.mjs"]);
assert.deepEqual(await all(repo, "docs/latest/**"), ["docs/latest/patrol.mjs"]);
assert.deepEqual(await all(repo, "ROSTER.md"), ["ROSTER.md"]);
assert.deepEqual(await all(repo, null, { path: "docs/latest" }), ["docs/latest/patrol.mjs"]);
// The same for skills kept in one hidden folder and linked into each agent's.
put(path.join(here, ".agents", "skills", "beat", "SKILL.md"), "walk\n");
link("../../.agents/skills/beat", path.join(here, ".claude", "skills", "beat"));
assert.ok((await all(repo)).includes(".claude/skills/beat/SKILL.md"));
put(path.join(tmp, "src", "patrol", "patrol.mjs"), "one\ntwo\nthree\n");
link(path.join(tmp, "src", "patrol"), path.join(here, "aaa"));
const cited = await checkCitations("The patrol starts in patrol.mjs:2.", { name: "code", makeGlobals: () => ({ repo }) }, {});
assert.match(cited.text, /docs\/v2\/patrol\.mjs:2/, "the shortened citation is given in full");

// 4b. The repository's own files come first, so what links lead to cannot push them out at `max`.
const own = ["docs/v2/patrol.mjs", "duty.md"];
assert.deepEqual((await all(repo)).slice(0, 2), own);
const two = await repo.files(null, { max: 2 });
assert.deepEqual([...two], own);
assert.equal(two.complete, false);

// 4c. A bad line in a .gitignore, which ripgrep only warns of, next to a dead link: listed as before.
const lamps = path.join(tmp, "lamps");
execFileSync("git", ["init", "-q", lamps]);
put(path.join(lamps, ".gitignore"), "foo[\n");
put(path.join(lamps, "wick.txt"), "1\n");
link("nowhere", path.join(lamps, "dead"));
const lit = await makeRepo({ root: lamps, push }).files();
assert.deepEqual([[...lit], lit.complete, lit.cut], [["wick.txt"], true, undefined]);

// 4d. The overview counts the repository's own files.
const overview = await (await import("../domains/code/scripts/overview.mjs")).default({ repo }, {});
assert.deepEqual(overview.dirs, [{ dir: "docs/v2", files: 1 }]);

// 4e. Something behind a link cannot be read (here a ripgrep that says so): the own files, and a note.
//     A link to itself is no such thing, in the words of the bundled ripgrep as well as the system's.
const bin = path.join(tmp, "bin");
put(path.join(bin, "rg"), `#!/bin/sh\necho wick.txt\ncase "$*" in *--follow*) echo "rg: ./far: $SAYS" >&2; exit 2;; esac\n`);
fs.chmodSync(path.join(bin, "rg"), 0o755);
const says = `import { makeRepo } from ${JSON.stringify(new URL("../domains/code/repo.mjs", import.meta.url).href)}; const l = await makeRepo({ root: ${JSON.stringify(lamps)}, push() {} }).files(); console.log(JSON.stringify([[...l], l.complete, l.cut]));`;
const when = (error) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", says], { encoding: "utf8", env: { ...process.env, SAYS: error, PATH: `${bin}${path.delimiter}${process.env.PATH}` } }));
assert.deepEqual(when("Input/output error (os error 5)"), [["wick.txt"], false, "some of what links lead to could not be read"]);
assert.deepEqual(when(`Symbolic link loop (os error ${os.constants.errno.ELOOP})`), [["wick.txt"], true, null]);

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
