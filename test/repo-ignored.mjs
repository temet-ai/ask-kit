// repo.rg and repo.files skip what git ignores, except when `path` points into it: that reaches a
// dependency's source under node_modules. No network, no model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeRepo } from "../domains/code/repo.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-ignored-"));
execFileSync("git", ["init", "-q"], { cwd: root });
fs.writeFileSync(path.join(root, ".gitignore"), "node_modules\n");
fs.mkdirSync(path.join(root, "node_modules", "clacks"), { recursive: true });
fs.writeFileSync(path.join(root, "node_modules", "clacks", "index.js"), "export const overhead = 'GNU Terry Pratchett';\n");
fs.writeFileSync(path.join(root, "watch.js"), "import { overhead } from 'clacks';\n");

const repo = makeRepo({ root, push() {} });
const plain = await repo.rg("overhead");
assert.deepEqual(plain.map((h) => h.file), ["watch.js"]);
const deep = await repo.rg("overhead", { path: "node_modules/clacks" });
assert.deepEqual(deep.map((h) => h.file), ["node_modules/clacks/index.js"]);
assert.deepEqual([...(await repo.files("*.js"))], ["watch.js"]);
assert.deepEqual([...(await repo.files("*.js", { path: "node_modules" }))], ["node_modules/clacks/index.js"]);

// A glob that matches every path (`*`, `**/*`) is a whole listing: it used to whitelist the ignored
// folders too (files("*") listed every build file under target/).
fs.mkdirSync(path.join(root, "target", "debug"), { recursive: true });
fs.writeFileSync(path.join(root, ".gitignore"), "node_modules\ntarget\n");
fs.writeFileSync(path.join(root, "target", "debug", "watch.d"), "overhead\n");
for (const g of ["*", "**", "**/*", ["*", "*.js"]]) {
  const listed = [...(await repo.files(g))];
  assert.ok(!listed.some((f) => /^(target|node_modules)\//.test(f)), `files(${JSON.stringify(g)}) leaves out what git ignores: ${listed}`);
  assert.ok(listed.includes("watch.js"));
}
assert.deepEqual((await repo.rg("overhead", { glob: "*" })).map((h) => h.file), ["watch.js"], "rg with glob * leaves out what git ignores");

// More output than one search reads answers with what it read, marked cut, instead of failing.
fs.writeFileSync(path.join(root, "octavo.txt"), "spell of the octavo\n".repeat(250_000));
const many = await repo.rg("octavo", { max: 5 });
assert.equal(many.length, 5);
assert.equal(many.complete, false);
assert.match(many.cut, /narrow it/);
assert.ok(many.total > 5);

fs.rmSync(root, { recursive: true, force: true });
console.log("ok");
