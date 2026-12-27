// The code kit at a commit the caller names, in a checkout left behind origin: a question that says
// "at origin/main" is answered from that commit's files (searches, reads, the code map, callers,
// history, citations), not the stale checkout; with no commit named the answer's first line says how
// far behind the checkout is; and a checkout's uncommitted edits are still what an unnamed question
// sees. Real git in a temp folder (a bare origin and two clones), a scripted backend on 127.0.0.1,
// the real servers over MCP. No model, no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-kit-code-ref-")));
process.env.ASK_KIT_CONFIG = path.join(tmp, "config");
process.env.ASK_KIT_STATE = path.join(tmp, "state");
const ENV = { ...process.env, GIT_AUTHOR_NAME: "Sam Vimes", GIT_AUTHOR_EMAIL: "vimes@example.com", GIT_COMMITTER_NAME: "Sam Vimes", GIT_COMMITTER_EMAIL: "vimes@example.com", GIT_CONFIG_NOSYSTEM: "1" };
const gitIn = (dir) => (...a) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...a], { cwd: dir, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

// origin.git, seeded by `yard` with the first commit; `watch` is the shared checkout, cloned then left behind.
const origin = path.join(tmp, "origin.git"), yard = path.join(tmp, "yard"), watch = path.join(tmp, "watch");
fs.mkdirSync(origin);
gitIn(origin)("init", "-q", "--bare");
gitIn(tmp)("clone", "-q", origin, yard);
const y = gitIn(yard);
put(yard, "src/watch.mjs", 'export const PATROL_MINUTES = 30;\n\nexport function ringBell() {\n  return "clang";\n}\n');
put(yard, "src/desk.mjs", 'import { ringBell } from "./watch.mjs";\n\nexport function openDesk() {\n  return ringBell();\n}\n');
put(yard, "src/clock.mjs", "export function tick() {}\n");
put(yard, "vendor/old.mjs", "export const PATROL_MINUTES = 99;\n");
y("add", "-A");
y("commit", "-qm", "The Watch house");
y("push", "-q", "origin", "HEAD:main");
gitIn(tmp)("clone", "-q", origin, watch);
const w = gitIn(watch);
const oldHead = w("rev-parse", "HEAD");

// Two more commits on origin, which the checkout has fetched but not merged.
put(yard, "src/watch.mjs", 'export const PATROL_MINUTES = 45;\n\nexport function ringBell() {\n  return soundAlarm("clang");\n}\n\nexport function soundAlarm(noise) {\n  return noise.toUpperCase();\n}\n');
y("commit", "-qam", "Sound the alarm");
put(yard, "src/gate.mjs", 'import { soundAlarm } from "./watch.mjs";\n\nexport function shutGate() {\n  return soundAlarm("bar");\n}\n');
y("add", "-A");
y("commit", "-qm", "Shut the gate");
y("push", "-q", "origin", "HEAD:main");
// A branch pushed by another session and never checked out here.
y("checkout", "-qb", "issue-106");
put(yard, "src/lamp.mjs", "export function lightLamp() {}\n");
y("add", "-A");
y("commit", "-qm", "Light the lamp");
y("push", "-q", "origin", "issue-106");
w("fetch", "-q", "origin");
const newHead = w("rev-parse", "origin/main");
// The implement session's own uncommitted edit in the checkout.
fs.appendFileSync(path.join(watch, "src/desk.mjs"), "\nexport const NIGHT_SHIFT = true;\n");

process.env.ASK_KIT_CODE_ROOT = watch;
const { resolveRef, refInQuestion, behindState, questionContext } = await import("../domains/code/refs.mjs");
const { makeRepo, makeRefRepo, readOnly, withAt } = await import("../domains/code/repo.mjs");
const { default: lookup } = await import("../domains/code/scripts/lookup.mjs");
const { default: mapScript } = await import("../domains/code/scripts/map.mjs");
const { default: where } = await import("../domains/code/scripts/where.mjs");
const { default: history } = await import("../domains/code/scripts/history.mjs");
const { default: outline } = await import("../domains/code/scripts/outline.mjs");
const { ensureMap } = await import("../domains/code/map.mjs");
const { checkCitations } = await import("../src/citations.mjs");
const { loadDomain } = await import("../src/domains.mjs");

let server;
try {
  // ---- which commit a question names ----
  assert.equal(resolveRef(watch, "origin/main").commit, newHead);
  assert.equal(resolveRef(watch, "HEAD").commit, oldHead);
  assert.equal(resolveRef(watch, "origin/nobody"), null);
  assert.equal(resolveRef(watch, "HEAD..origin/main"), null, "a range is not a commit");
  const named = (q) => refInQuestion(watch, q);
  assert.equal(named("where is soundAlarm defined at origin/main?").ref?.commit, newHead);
  assert.equal(named("what calls ringBell on `origin/main`").ref?.commit, newHead);
  assert.equal(named("what does origin/main do in openDesk").ref?.commit, newHead, "a remote branch anywhere in the question");
  assert.equal(named(`how does ringBell work at ${newHead.slice(0, 8)}?`).ref?.commit, newHead);
  assert.equal(named("is lightLamp there on branch issue-106?").ref?.name, "origin/issue-106", "a branch only on the remote");
  assert.equal(named("how does ringBell work on main").ref?.name, "main", "a plain word after on is a ref when a branch has that name");
  assert.deepEqual(named("how does ringBell work?"), {});
  assert.deepEqual(named("what runs on startup, at least once?"), {}, "plain words that name no branch");
  assert.deepEqual(named("where is it on branch carrot-ironfoundersson"), { unknown: "carrot-ironfoundersson" });

  assert.equal(named(`At the merged Watch ${newHead.slice(0, 9)}, who calls ringBell?`).ref?.commit, newHead, "a sha a few words after at");
  assert.equal(named(`In current main ${newHead.slice(0, 9)}, who calls ringBell?`).ref?.commit, newHead);
  assert.equal(named(`Read only git show ${newHead}:<path>. Who calls ringBell?`).ref?.commit, newHead);
  for (const q of [`what changed since ${newHead.slice(0, 9)}?`, `what changed in ${newHead.slice(0, 9)}?`, `at the desk, after ${newHead.slice(0, 9)}, who rings?`, `list the changes on it in ${newHead.slice(0, 9)}..main`]) assert.deepEqual(named(q), {}, `${q}: about the commit, not at it`);

  // ---- another worktree of the repository ----
  const wt = path.join(watch, ".claude/worktrees/watch-12");
  w("worktree", "add", "-q", "-b", "night-watch", wt, "origin/issue-106");
  const wtHead = gitIn(wt)("rev-parse", "HEAD");
  for (const q of ["In .claude/worktrees/watch-12, where is lightLamp?", `Review ${wt} compared to origin/main: where is lightLamp?`, `Read ${wt}/src/lamp.mjs: what is there?`, "In watch-12, where is lightLamp?"]) {
    const n = named(q);
    assert.deepEqual([n.ref?.commit, n.worktree?.path], [wtHead, wt], q);
  }
  assert.equal(named(`In .claude/worktrees/watch-12 commit ${newHead.slice(0, 9)}, where is shutGate?`).ref?.commit, newHead, "the commit said right after the worktree");
  assert.equal(named(`You looked at main. Please instead cd ${wt} and say where lightLamp is.`).worktree?.path, wt, "where the last answer looked is not where this one should");
  assert.equal(named("On origin/main (worktree .claude/worktrees/watch-12), where is shutGate?").worktree, undefined, "a ref named first wins");
  for (const q of ["what does watch-12 mean?", "may I delete .claude/worktrees/watch-12-* now?", "where is .claude/worktrees/watch-99?"]) assert.deepEqual(named(q), {}, q);
  assert.deepEqual(refInQuestion(wt, `In ${wt}, where is lightLamp?`), {}, "the session's own worktree is its checkout");
  const inTree = questionContext(watch, "In .claude/worktrees/watch-12, where is lightLamp?");
  assert.match(inTree.header, /^\[Answered at worktree watch-12, commit [0-9a-f]{10}, .*that worktree's files, not this checkout's\.\]$/);
  assert.deepEqual([inTree.ref, inTree.folders], [wtHead, [wt]]);
  assert.doesNotMatch(inTree.rules, /uncommitted/);
  put(wt, "src/lantern.mjs", "export const OIL = 1;\n");
  assert.match(questionContext(watch, "In .claude/worktrees/watch-12, where is OIL?").rules, /uncommitted changes in src\/lantern\.mjs: read those from /);
  // A follow-up keeps the worktree or commit of the ask it continues, until it names another or the checkout.
  assert.match(questionContext(watch, "and who calls it?", { previous: inTree.carry }).header, /^\[Continues the answer at worktree watch-12/);
  assert.equal(questionContext(watch, "and who calls it?", { previous: `at ${newHead}` }).ref, newHead);
  assert.equal(questionContext(watch, "and at origin/main?", { previous: inTree.carry }).ref, newHead);
  assert.equal(questionContext(watch, "and in this checkout?", { previous: inTree.carry }).ref, undefined);

  // ---- the repository at a commit: searches, files and reads differ from the checkout ----
  const push = () => {};
  const repo = withAt(readOnly(makeRepo({ root: watch, push, noteMissing: true })), { push, act: false });
  const at = repo.ref("origin/main");
  assert.equal(at.commit, newHead);
  assert.equal(repo.ref(newHead), at, "one client per commit");
  const NOISE = (await import("../domains/code/lib.mjs")).NOISE;
  const here = await repo.rg("PATROL_MINUTES = \\d+", { glob: NOISE });
  const there = await at.rg("PATROL_MINUTES = \\d+", { glob: NOISE });
  assert.deepEqual(here.map((h) => `${h.file}:${h.line} ${h.text}`), ["src/watch.mjs:1 export const PATROL_MINUTES = 30;"]);
  assert.deepEqual(there.map((h) => `${h.file}:${h.line} ${h.text}`), ["src/watch.mjs:1 export const PATROL_MINUTES = 45;"], "git grep at the commit, vendored files left out as rg leaves them");
  assert.equal((await at.rg("PATROL_MINUTES")).total, 2, "without the noise globs vendor/ is searched too");
  assert.equal((await at.rg("NIGHT_SHIFT")).total, 0, "the checkout's uncommitted edit is not at the commit");
  assert.equal((await repo.rg("NIGHT_SHIFT")).total, 1, "and is still what the checkout answers");
  assert.deepEqual([...(await at.rg("soundalarm", { ignoreCase: true, glob: "*.mjs", path: "src" }))].map((h) => h.file), ["src/gate.mjs", "src/gate.mjs", "src/watch.mjs", "src/watch.mjs"]);
  const ctx = await at.rg("toUpperCase", { context: 1 });
  assert.deepEqual(ctx.map((h) => [h.line, !!h.context]), [[7, true], [8, false], [9, true]], "context rows are marked");
  assert.deepEqual([...(await at.files("*.mjs", { path: "src" }))], ["src/clock.mjs", "src/desk.mjs", "src/gate.mjs", "src/watch.mjs"]);
  assert.deepEqual([...(await repo.files("*.mjs", { path: "src" }))], ["src/clock.mjs", "src/desk.mjs", "src/watch.mjs"]);
  assert.match(at.read("src/watch.mjs", { from: 7, to: 7 }).text, /^7\texport function soundAlarm\(noise\) \{$/);
  assert.match(repo.read("src/watch.mjs", { from: 1, to: 1 }).text, /= 30;/);
  assert.deepEqual([repo.read("src/watch.mjs").lines, repo.read("src/watch.mjs").to, at.read("src/watch.mjs").lines], [5, 5, 9], "the newline that ends a file is not a line of its own");
  assert.match(at.read("src/gate.mjs").text, /shutGate/);
  assert.match(repo.read("src/gate.mjs").text, /^NO SUCH PATH src\/gate\.mjs/);
  assert.match(at.read("src/lamp.mjs").text, /^NO SUCH PATH src\/lamp\.mjs at origin\/main/);
  assert.match(at.read("src").text, /IS A FOLDER at origin\/main, it holds clock\.mjs, desk\.mjs, gate\.mjs, watch\.mjs/);
  assert.match(await at.git("log", "-1", "--format=%s", at.commit), /Shut the gate/);
  assert.throws(() => at.write("x.mjs", "x"), /a commit cannot be changed/);
  await assert.rejects(makeRefRepo({ root: watch, ref: "origin/main", push: () => {}, act: false }).git("commit", "-m", "x"), /off in this ask/, "act: false holds at a commit too");
  await assert.rejects(at.sg("soundAlarm($X)"), /ast-grep reads files on disk/);
  assert.throws(() => repo.ref("origin/nobody"), /names no commit in this repository/);

  // ---- the scripts at a commit ----
  const g = { repo };
  const w1 = await where(g, { name: "soundAlarm" });
  assert.equal(w1.definitions.length, 0, "the stale checkout has no soundAlarm");
  const w2 = await where(g, { name: "soundAlarm", ref: "origin/main" });
  assert.deepEqual(w2.definitions.map((d) => `${d.file}:${d.line}`), ["src/watch.mjs:7"]);
  assert.match(JSON.stringify(await outline(g, { path: "src/gate.mjs", ref: "origin/main" })), /shutGate/);
  const h = await history(g, { term: "soundAlarm" });
  assert.equal(h.commits.length, 0, "HEAD's history has not got it yet");
  assert.deepEqual((await history(g, { term: "soundAlarm", ref: "origin/main" })).commits.map((c) => c.subject), ["Shut the gate", "Sound the alarm"]);

  // The code map: the checkout's (built first, as a warm-up does), then origin/main's from git's objects.
  const mine = await ensureMap(watch);
  assert.ok(mine.files.get("src/desk.mjs").xn.includes("NIGHT_SHIFT"), "the checkout's map holds its uncommitted edit");
  const theirs = await ensureMap(watch, { ref: "origin/main" });
  assert.equal(theirs.commit, newHead);
  assert.ok(theirs.files.has("src/gate.mjs"));
  assert.ok(!theirs.files.get("src/desk.mjs").xn.includes("NIGHT_SHIFT"), "the commit's map is the commit's files");
  assert.deepEqual(theirs.files.get("src/clock.mjs"), mine.files.get("src/clock.mjs"));
  assert.equal(theirs.rescanned, 3, "only the blobs that differ are read (watch, gate, and desk, which the checkout has edited)");
  // The map of HEAD's tree is built from the dirty checkout; at HEAD itself, the edit is read out again.
  const headMap = await ensureMap(watch, { ref: "HEAD" });
  assert.ok(!headMap.files.get("src/desk.mjs").xn.includes("NIGHT_SHIFT"), "a tree map built from a checkout is checked blob by blob");
  const m1 = await mapScript(g, { names: ["soundAlarm"], callers: 1 });
  assert.match(m1, /Not found|no name|not in the map|soundAlarm/);
  assert.doesNotMatch(m1, /src\/gate\.mjs/);
  const m2 = await mapScript(g, { names: ["soundAlarm"], callers: 1, ref: "origin/main" });
  assert.match(m2, /^Code map: at origin\/main \(commit [0-9a-f]{10}\)/);
  assert.match(m2, /src\/watch\.mjs:7/);
  assert.match(m2, /src\/gate\.mjs:4 \[in shutGate 3-5\]/, "callers come from the commit");
  assert.match(await mapScript(g, { names: ["soundAlarm"], path: "src/lamp", ref: "origin/main" }), /^NO SUCH PATH src\/lamp at origin\/main/);

  // lookup finds the commit in the question by itself (it runs before the first model call).
  const l1 = await lookup(g, { question: "where is soundAlarm defined?" });
  assert.doesNotMatch(String(l1), /soundAlarm defined: src\/watch\.mjs/);
  const l2 = await lookup(g, { question: "where is soundAlarm defined at origin/main?" });
  assert.match(l2, /## soundAlarm defined: src\/watch\.mjs:7-9/);
  assert.match(l2, /src\/gate\.mjs:4 \[in function shutGate\]/);
  assert.match(l2, /at origin\/main \(commit [0-9a-f]{10}\), not the checkout/);

  // ---- the header: behind, or answered at the commit ----
  for (const q of ["what branch is each worktree on?", "which branch has the gate?", "is the branch that Carrot pushed merged?"]) assert.deepEqual(refInQuestion(watch, q), {}, q);
  const b = behindState(watch);
  assert.deepEqual(b.behind.map((x) => [x.name, x.count]), [["origin/main", 2]]);
  const NOW = Date.now();
  const behind = questionContext(watch, "how does ringBell work?", { now: NOW });
  assert.match(behind.header, /^\[This checkout \(HEAD [0-9a-f]{10} on main\) is 2 commits behind origin\/main \([0-9a-f]{10}\), as last fetched \d+ min ago\. .*name the ref \("at origin\/main"\) to be answered from the newer code\.\]$/);
  assert.equal(behind.ref, undefined);
  const named1 = questionContext(watch, "how does ringBell work at origin/main?");
  assert.equal(named1.ref, newHead);
  assert.match(named1.header, /^\[Answered at origin\/main, commit [0-9a-f]{10}, \d{4}-\d\d-\d\d: that commit's files, not this checkout's\.\]$/);
  assert.match(named1.rules, new RegExp(`repo\\.ref\\("${newHead}"\\).*ref: "${newHead}"`));
  assert.match(questionContext(watch, "where is it on branch carrot-ironfoundersson").header, /carrot-ironfoundersson names no commit.*2 commits behind/);

  // Citations are checked where the answer came from.
  const code = await loadDomain("code");
  const cited = await checkCitations("shutGate is at src/gate.mjs:4.", code, {}, { question: "q", ref: newHead });
  assert.deepEqual(cited.journal, { checked: 1, failed: 0 });
  const uncited = await checkCitations("shutGate is at src/gate.mjs:4.", code, {}, { question: "q" });
  assert.equal(uncited.journal.failed, 1, "the checkout has no such line");
  const treeCited = await checkCitations(`lightLamp is at src/lamp.mjs:1, OIL at lantern.mjs:1 and ${wt}/src/lantern.mjs:1; not src/lamp.mjs:2.`, code, {}, { question: "q", ref: inTree.ref, folders: inTree.folders });
  assert.deepEqual(treeCited.journal.failedList, ["src/lamp.mjs:2"], "a worktree's commit and its uncommitted files");
  const dotted = await checkCitations("shutGate is at .../gate.mjs:4.", code, {}, { question: "q", ref: newHead });
  assert.equal(dotted.text, "shutGate is at src/gate.mjs:4.", "a path shortened with dots is given in full");

  // ---- the whole ask: header first, the investigator told the commit ----
  let cell = "1";
  const requests = [];
  server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || "{}");
    requests.push(body);
    const last = body.messages.at(-1);
    const message =
      last.role === "tool"
        ? { role: "assistant", content: `result: ${last.content.split("\n\nAbout")[0]}` }
        : { role: "assistant", content: null, tool_calls: [{ id: `call-${requests.length}`, type: "function", function: { name: "repl", arguments: JSON.stringify({ code: cell }) } }] };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fs.mkdirSync(process.env.ASK_KIT_CONFIG, { recursive: true });
  fs.writeFileSync(
    path.join(process.env.ASK_KIT_CONFIG, "config.json"),
    JSON.stringify({ version: 1, sources: [], backends: { default: "fake", list: { fake: { kind: "api", preset: "custom", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "fake", noKey: true } } }, domains: { code: {} } }),
  );
  const env = { ...process.env, ASK_KIT_DOMAIN: "code", ASK_KIT_SESSION: "code-ref-ask" };
  delete env.ASK_KIT_ACT;
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src/server.mjs")], env, cwd: watch, stderr: "inherit" }));
  const ask = async (question, code, more = {}) => {
    cell = code;
    const r = await client.callTool({ name: "ask", arguments: { question, early: false, ...more } });
    return r.content.map((c) => c.text).join("\n");
  };
  try {
    let a = await ask("where is soundAlarm defined at origin/main?", `(await scripts.run("where", { name: "soundAlarm", ref: ${JSON.stringify(newHead)} })).definitions.map((d) => d.file + ":" + d.line).join(", ")`);
    assert.match(a, /^\[Answered at origin\/main, commit [0-9a-f]{10}/, "the answer opens with the commit it is from");
    assert.match(a, /result: src\/watch\.mjs:7/);
    assert.doesNotMatch(a, /did not resolve/, "its citation is checked at the commit");
    const sent = JSON.stringify(requests.at(-1).messages);
    assert.match(sent, new RegExp(`answer from that commit \\(${newHead}\\)`), "the investigator is told which commit");
    a = await ask("and who calls it?", `"src/gate.mjs:4"`, { continue: true });
    assert.match(a, /^\[Continues the answer at [0-9a-f]{10}/, "a follow-up stays at the commit");
    assert.doesNotMatch(a, /did not resolve/);
    a = await ask("how does ringBell work?", `repo.read("src/watch.mjs", { from: 3, to: 5 }).text.split("\\n")[1]`);
    assert.match(a, /^\[This checkout \(HEAD [0-9a-f]{10} on main\) is 2 commits behind origin\/main/, "an unnamed question says the checkout is behind");
    assert.match(a, /result: 4\t {2}return "clang";/, "and is answered from the checkout");
    a = await ask("where is NIGHT_SHIFT?", `(await repo.rg("NIGHT_SHIFT")).map((h) => h.file + ":" + h.line).join(", ")`);
    assert.match(a, /result: src\/desk\.mjs:7/, "the checkout's uncommitted edit is seen");
  } finally {
    await client.close();
  }

  // Caught up (fast-forward, edit kept): no header. Detached and behind: the header says detached.
  w("merge", "-q", "--ff-only", "origin/main");
  assert.equal(questionContext(watch, "how does ringBell work?"), null);
  w("checkout", "-q", "--detach", oldHead);
  assert.match(questionContext(watch, "how does ringBell work?").header, /HEAD [0-9a-f]{10}, detached\) is 2 commits behind origin\/main/);
  assert.match(fs.readFileSync(path.join(watch, "src/desk.mjs"), "utf8"), /NIGHT_SHIFT/);

  console.log("ok");
} finally {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
