// A client for one repository: ripgrep, file reads and writes, edits, git and any program, run
// with execFile (no shell) in the repository. Relative paths resolve against the repository root.
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rgPath } from "../../src/platform.mjs";
import { resolveRef } from "./refs.mjs";

// `partial`: resolve {out, cut} instead of the output, and when the output passes maxBuffer keep
// what was read (cut: true) instead of failing: a search of a large tree answers with its first rows.
function exec(cmd, args, { cwd, maxBuffer = 32 << 20, timeoutMs = 60_000, partial = false, noMatchOk = cmd === "rg" || cmd === "ast-grep" } = {}) {
  // ripgrep: the system's, or the one bundled with ask-kit.
  const bin = cmd === "rg" ? rgPath() : cmd;
  if (!bin) return Promise.reject(new Error("ripgrep is not installed and the bundled copy is missing: reinstall ask-kit (npm install) or install rg"));
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, maxBuffer, timeout: timeoutMs, encoding: "utf8" }, (err, stdout, stderr) => {
      if (partial && err?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        // The last line may be cut in the middle: drop it.
        const out = String(stdout ?? "");
        resolve({ out: out.slice(0, out.lastIndexOf("\n") + 1), cut: true });
        return;
      }
      // rg, ast-grep and git grep exit 1 for "no matches", which is an answer, not a failure.
      if (err && !(noMatchOk && err.code === 1)) {
        reject(new Error(`${cmd} ${args.slice(0, 6).join(" ")}: ${(stderr || err.message).slice(0, 400)}`));
        return;
      }
      resolve(partial ? { out: stdout, cut: false } : stdout);
    });
  });
}

// The same listing with symbolic links followed, read for what it adds, so it never fails. A link that
// leads nowhere or in a circle makes ripgrep exit 2 with the rest listed. `far`: it was stopped, or
// passed maxBuffer. `unread`: a folder or file behind a link could not be read.
// By number: the words differ between the system's ripgrep and the bundled one.
const LEADS_NOWHERE = new RegExp(`\\(os error (${os.constants.errno.ENOENT}|${os.constants.errno.ELOOP})\\)`);
const followLinks = (args, cwd, signal) =>
  new Promise((resolve) => {
    execFile(rgPath(), ["--follow", ...args], { cwd, maxBuffer: 32 << 20, encoding: "utf8", signal }, (err, out, stderr) =>
      resolve({ out, far: !!err && typeof err.code !== "number", unread: String(stderr).split("\n").some((l) => /\(os error \d+\)/.test(l) && !LEADS_NOWHERE.test(l)) }));
  });
// How much longer than the listing without links it may take.
const FOLLOW_MS = 5000;

const namesIn = (out) => [...new Set(out.split("\n").filter(Boolean).map((f) => f.replace(/^\.\//, "")))].sort();

// A glob that matches every path (`*`, `**`, `**/*`) also matches the folders git ignores, and a
// ripgrep glob overrides the ignore rules: `files("*")` listed every file under target/. It means
// "all files", so it is left out.
const globsOf = (glob) => [].concat(glob ?? []).filter((g) => g && !/^(\.\/)?(\*\*?\/?)+$/.test(String(g)));

// What a repository client keeps in an ask sent with act: false: searches,
// reads and the git commands that only read. write, edit and run throw, and say so.
export const READ_GIT = new Set(["log", "show", "diff", "blame", "status", "ls-files", "ls-tree", "rev-parse", "rev-list", "grep", "shortlog", "describe", "cat-file", "merge-base", "name-rev", "for-each-ref", "whatchanged", "cherry"]);
// Options of those commands that write a file or start another program.
const GIT_WRITES = /^(--output|--open-files-in-pager|-O|--ext-diff)/;

// `git branch` and `git tag` list when they are given no name, or an option that asks for a list, and
// otherwise make what they name. An option not known here may change something.
const LIST_TAKES_VALUE = /^--(sort|format|points-at)$/;
const LIST_ASKED = /^(-l|--list|--(no-)?(contains|merged)(=.*)?|--points-at(=.*)?)$/;
const LIST_OPTION = /^(-[arvil]+|--(all|remotes|verbose|show-current|ignore-case|omit-empty|(no-)?(color|column|abbrev)(=.*)?|(sort|format)(=.*)?))$/;
function onlyLists(args) {
  let asked = false;
  let named = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (LIST_ASKED.test(a)) asked = true;
    else if (!a.startsWith("-")) named = true;
    else if (!LIST_OPTION.test(a)) return false;
    if (LIST_TAKES_VALUE.test(a)) i++;
  }
  return asked || !named;
}
// Commands that read in some forms and change the repository in others: the forms that read.
const READ_FORMS = {
  branch: onlyLists,
  tag: onlyLists,
  worktree: ([what]) => what === "list",
  stash: ([what]) => what === "list" || what === "show",
  remote: ([what, ...more]) => what === undefined || (what === "-v" && !more.length) || what === "get-url",
};
const gitReads = (sub, args) => READ_GIT.has(sub) || (Object.hasOwn(READ_FORMS, sub) && READ_FORMS[sub](args));

/** The message an acting call gives in a read-only ask. */
export const offInThisAsk = (what) =>
  `${what} is off in this ask: the caller passed act: false, so nothing was changed. ` +
  "Answer what you can, and say that it needs `ask` without act: false. Do not look for another way to make it.";

// What a read-only ask reached for with run (ls, wc -l, pwd, a script that parses a file) and has without it.
const readInstead = (r) =>
  ` To read without running a program: ${r}.read(file) (its \`lines\` is the line count; on a folder it lists what the folder holds),` +
  ` ${r}.files(glob, { path }) for the files under a folder, ${r}.rg to search, ${r}.root for the folder this is, read-only ${r}.git.`;

/** `repo` with no way to change anything: write, edit and run throw; git runs only commands that read. */
export function readOnly(repo, name = "repo") {
  return {
    ...repo,
    git(sub, ...args) {
      if (!gitReads(String(sub), args.map(String)))
        return Promise.reject(new Error(offInThisAsk(`${name}.git("${sub}")`) + ` Read-only git here: ${[...READ_GIT].join(", ")}; and where they only list, branch, tag, worktree list, stash list, remote -v.`));
      const bad = args.map(String).find((a) => GIT_WRITES.test(a));
      if (bad) return Promise.reject(new Error(offInThisAsk(`git ${sub} ${bad}`)));
      return repo.git(sub, ...args);
    },
    write: () => {
      throw new Error(offInThisAsk(`${name}.write`));
    },
    edit: () => {
      throw new Error(offInThisAsk(`${name}.edit`));
    },
    run: async () => {
      throw new Error(offInThisAsk(`${name}.run`) + (repo.read ? readInstead(name) : ""));
    },
  };
}

const HIDDEN = [".claude/agents", ".claude/skills", ".claude/rules", ".claude/hooks", ".claude/commands", ".codex/skills", ".codex/agents", ".github"];

/** The top folder of the git repository that holds `dir`, or null. */
export function gitTop(dir) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/** The git repositories directly inside a folder, by name. */
export const reposIn = (dir) => fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, ".git"))).slice(0, 40);

/**
 * `repo.at(folder)`: the repository that holds `folder`, with every method `repo` has, its paths
 * relative to that repository's root. A folder outside git that holds repositories (a workspace) is
 * searched and read the same way; its `git` names them.
 */
export function withAt(repo, { push, act }) {
  const refs = new Map();
  return {
    ...repo,
    // The repository as it is at a commit: repo.ref("origin/main"). Read-only; one client per commit.
    ref(name) {
      const r = makeRefRepo({ root: repo.root, ref: name, push, act });
      if (!refs.has(r.commit)) refs.set(r.commit, r);
      if (refs.size > 8) refs.delete(refs.keys().next().value);
      return refs.get(r.commit);
    },
    at(folder) {
      const p = path.resolve(repo.root, String(folder).replace(/^~(?=\/|$)/, os.homedir()));
      if (!fs.existsSync(p)) throw new Error(`repo.at: no such folder: ${p}`);
      const dir = fs.statSync(p).isDirectory() ? p : path.dirname(p);
      const top = gitTop(dir);
      const other = makeRepo({ root: top ?? dir, push, noteMissing: true });
      const open = withAt(act ? other : readOnly(other, "repo.at(folder)"), { push, act });
      if (top) return open;
      const held = reposIn(dir);
      const why = `${dir} is not in a git repository` + (held.length ? `; it holds ${held.length}: ${held.map((r) => path.join(dir, r)).join(", ")}. Use repo.at on one of those` : "");
      return { ...open, git: () => Promise.reject(new Error(`repo.at: ${why}`)), ref: () => { throw new Error(`repo.at: ${why}`); } };
    },
  };
}

// A file's lines: the newline that ends the last one starts no line of its own.
const linesIn = (text) => {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
};

// `noteMissing`: a search or read of a path that does not exist answers with a row that says so and
// names the nearest ones, instead of throwing away every other result of its cell.
export function makeRepo({ root, push, noteMissing = false }) {
  const ROOT = fs.realpathSync(root);
  // A search aimed at a path git ignores (a dependency under node_modules, build output) reads it;
  // every other search skips ignored files.
  const aimedAtIgnored = (p) => (p ? exec("git", ["check-ignore", "-q", "--", p], { cwd: ROOT }).then(() => true, () => false) : false);
  const inside = (p = ".") => {
    const full = path.resolve(ROOT, p);
    const rel = path.relative(ROOT, full);
    return { full, rel: rel.startsWith("..") || path.isAbsolute(rel) ? full : rel || "." };
  };
  const missing = (p) => {
    if (!noteMissing || p == null) return null;
    const { full, rel } = inside(p);
    if (fs.existsSync(full)) return null;
    let parent = path.dirname(full);
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    const within = (full + path.sep).startsWith(ROOT + path.sep);
    let same = [];
    const rg = within && rgPath();
    if (rg) {
      const base = path.basename(full);
      try {
        const found = execFileSync(rg, ["--files", "--", "."], { cwd: ROOT, encoding: "utf8", maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "ignore"] }).split("\n");
        for (const f of found) {
          const parts = f.replace(/^\.\//, "").split("/");
          const i = parts.lastIndexOf(base);
          if (i >= 0) same.push(parts.slice(0, i + 1).join("/"));
        }
        same = [...new Set(same)];
        // The ones that share most of the asked path's folders first.
        const asked = new Set(rel.split("/"));
        const shared = (f) => f.split("/").filter((x) => asked.has(x)).length;
        same.sort((a, b) => shared(b) - shared(a) || a.length - b.length);
      } catch {}
    }
    const held = fs.readdirSync(parent);
    const near = same.length ? `of that name: ${same.slice(0, 5).join(", ")}` : `${inside(parent).rel} holds ${held.slice(0, 20).join(", ")}${held.length > 20 ? ` and ${held.length - 20} more` : ""}`;
    return `NO SUCH PATH ${rel} (not searched; ${near})`;
  };
  // The names a listing that follows links adds to `listed`. A file of this repository is left out when
  // it is listed under its own name, or git ignores it there.
  const behindLinks = async (names, listed, ignoredToo) => {
    const real = new Map();
    const realOf = (p) => real.get(p) ?? real.set(p, inside(fs.realpathSync(path.resolve(ROOT, p))).rel).get(p);
    let tracked;
    const added = [];
    for (const f of names) {
      if (listed.has(f)) continue;
      let at;
      try {
        const dir = realOf(path.dirname(f));
        at = path.isAbsolute(dir) ? path.join(dir, path.basename(f)) : inside(fs.realpathSync(path.resolve(ROOT, f))).rel;
      } catch {
        continue; // removed since it was listed
      }
      if (listed.has(at)) continue;
      if (!path.isAbsolute(at) && !ignoredToo) {
        tracked ??= new Set(namesIn((await exec("rg", ["--files", "--hidden", "--", "."], { cwd: ROOT, partial: true })).out));
        if (!tracked.has(at)) continue;
      }
      added.push(f);
    }
    return added;
  };
  // A search of the whole repository also looks in the hidden folders people keep agent and CI files
  // in; ripgrep skips hidden folders, and these are often left out of git on one machine.
  const everywhere = (p) => (noteMissing && (p == null || inside(p).rel === ".") ? [".", ...HIDDEN.filter((d) => fs.existsSync(path.join(ROOT, d)))] : [inside(p).rel]);
  const note = (kind, detail, started, size) => push({ kind, detail, ms: Date.now() - started, size });

  return {
    root: ROOT,

    /** ripgrep. Returns matches as {file, line, text}; `max` caps them (default 200). */
    async rg(pattern, o = {}) {
      const started = Date.now();
      const gone = missing(o.path);
      if (gone) return Object.assign([{ file: o.path, line: 0, text: gone }], { total: 0, complete: false, missing: gone });
      const args = ["--json", "--max-columns", "300", "--max-columns-preview"];
      if (o.fixed) args.push("-F");
      if (o.ignoreCase) args.push("-i");
      if (o.word) args.push("-w");
      if (o.context) args.push("-C", String(o.context));
      for (const g of globsOf(o.glob)) args.push("-g", g);
      for (const t of [].concat(o.type ?? [])) args.push("-t", t);
      if (o.hidden) args.push("--hidden");
      if (await aimedAtIgnored(o.path)) args.push("--no-ignore");
      // Always a path: with none, rg reads stdin (a pipe here) and waits on it.
      args.push("-e", pattern, "--", ...(o.hidden ? [inside(o.path).rel] : everywhere(o.path)));
      const { out, cut } = await exec("rg", args, { cwd: ROOT, partial: true });
      const max = o.max ?? 200;
      const hits = [];
      let total = 0;
      for (const line of out.split("\n")) {
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.type !== "match" && ev.type !== "context") continue;
        if (ev.type === "match") total++;
        if (hits.length >= max) continue;
        hits.push({
          file: ev.data.path.text.replace(/^\.\//, ""),
          line: ev.data.line_number,
          text: (ev.data.lines.text ?? "").replace(/\n$/, ""),
          ...(ev.type === "context" ? { context: true } : {}),
        });
      }
      note("rg", pattern, started, total);
      // cut: more output than a search keeps; `total` counts only what was read.
      return Object.assign(hits, { total, complete: !cut && total <= max, ...(cut ? { cut: "more matches than one search reads: narrow it with path or glob" } : {}) });
    },

    /**
     * ast-grep: structural search by code shape (`Duration::from_secs($N)`, `std::env::var($K)`,
     * `fn $NAME($$$) -> Result<$T>`). Returns {file, line, text, vars}; `max` caps them (default 200).
     */
    async sg(pattern, o = {}) {
      const started = Date.now();
      const gone = missing(o.path);
      if (gone) return Object.assign([{ file: o.path, line: 0, text: gone, vars: {} }], { total: 0, complete: false, missing: gone });
      const args = ["run", "-p", pattern, "--json=compact"];
      if (o.lang) args.push("-l", o.lang);
      for (const g of [].concat(o.glob ?? [])) args.push("--globs", g);
      args.push(inside(o.path).rel);
      let out;
      try {
        out = await exec("ast-grep", args, { cwd: ROOT });
      } catch (e) {
        throw /ENOENT/.test(e.message) ? new Error("ast-grep is not installed on this machine: use repo.rg") : e;
      }
      const all = JSON.parse(out || "[]");
      const max = o.max ?? 200;
      const hits = all.slice(0, max).map((m) => ({
        file: m.file.replace(/^\.\//, ""),
        line: m.range.start.line + 1,
        text: m.lines.length > 300 ? m.lines.slice(0, 300) + "…" : m.lines,
        vars: Object.fromEntries(Object.entries(m.metaVariables?.single ?? {}).map(([k, v]) => [k, v.text])),
      }));
      note("sg", pattern, started, all.length);
      return Object.assign(hits, { total: all.length, complete: all.length <= max });
    },

    /**
     * Files tracked or not ignored, optionally matching a glob (rg --files), then those behind
     * symbolic links unless `follow` is false: a folder of linked kits holds nothing else.
     */
    async files(glob, o = {}) {
      const started = Date.now();
      const gone = missing(o.path);
      if (gone) return Object.assign([gone], { total: 0, complete: false, missing: gone });
      const args = ["--files"];
      for (const g of globsOf(glob)) args.push("-g", g);
      if (o.hidden) args.push("--hidden");
      const ignored = await aimedAtIgnored(o.path);
      if (ignored) args.push("--no-ignore");
      args.push("--", ...(o.hidden ? [inside(o.path).rel] : everywhere(o.path)));
      const stop = new AbortController();
      const following = o.follow === false || !rgPath() ? null : followLinks(args, ROOT, stop.signal);
      let own;
      try {
        own = await exec("rg", args, { cwd: ROOT, partial: true });
      } finally {
        if (!own || own.cut) stop.abort();
      }
      let list = namesIn(own.out);
      let short = own.cut ? "more files than one listing reads: narrow it with path or glob" : null;
      if (following && !own.cut) {
        const timer = setTimeout(() => stop.abort(), Math.max(FOLLOW_MS, Date.now() - started));
        const { out, far, unread } = await following;
        clearTimeout(timer);
        if (far) short = "links were not followed: what they lead to is too much for one listing. Pass one as path to list it";
        else {
          list = list.concat(await behindLinks(namesIn(out), new Set(list), ignored));
          if (unread) short = "some of what links lead to could not be read";
        }
      }
      note("files", glob ?? "*", started, list.length);
      const max = o.max ?? 2000;
      return Object.assign(list.slice(0, max), { total: list.length, complete: !short && list.length <= max, ...(short ? { cut: short } : {}) });
    },

    /** Lines `from`..`to` of a file (1-based, inclusive), numbered; at most 400 lines. */
    read(file, o = {}) {
      const started = Date.now();
      const { full, rel } = inside(file);
      let gone = missing(file);
      if (!gone && noteMissing && fs.statSync(full).isDirectory()) gone = `${rel} IS A FOLDER, it holds ${fs.readdirSync(full).slice(0, 60).join(", ")}`;
      if (gone) return { file: rel, from: 0, to: 0, lines: 0, text: gone, missing: gone };
      const lines = linesIn(fs.readFileSync(full, "utf8"));
      const from = Math.max(1, o.from ?? 1);
      const to = Math.min(lines.length, o.to ?? from + 399, from + 399);
      const text = lines
        .slice(from - 1, to)
        .map((l, i) => `${from + i}\t${l}`)
        .join("\n");
      note("read", `${rel}:${from}-${to}`, started, to - from + 1);
      return { file: rel, from, to, lines: lines.length, text };
    },

    /** Any git command, run in the repository. Returns stdout; throws on a non-zero exit. */
    async git(sub, ...args) {
      const started = Date.now();
      const out = await exec("git", ["--no-pager", "-c", "core.pager=cat", sub, ...args.map(String)], { cwd: ROOT }).catch((e) => {
        const held = noteMissing && /not a git repository/.test(e.message) ? reposIn(ROOT) : [];
        throw held.length ? new Error(`${ROOT} is not a git repository; it holds these: ${held.join(", ")}. Use repo.at(${JSON.stringify(held[0])}).git(...)`) : e;
      });
      note("git", `${sub} ${args.join(" ")}`.slice(0, 200), started, out.length);
      return out;
    },

    /** Write a whole file, creating its folders. */
    write(file, text) {
      const started = Date.now();
      const { full, rel } = inside(file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text);
      note("write", rel, started, text.length);
      return { file: rel, bytes: Buffer.byteLength(text) };
    },

    /** Replace `from` with `to` in a file: exactly one occurrence, or every one with { all: true }. */
    edit(file, from, to, o = {}) {
      const started = Date.now();
      const { full, rel } = inside(file);
      const text = fs.readFileSync(full, "utf8");
      const count = text.split(from).length - 1;
      if (!count) throw new Error(`${rel}: text to replace not found`);
      if (count > 1 && !o.all) throw new Error(`${rel}: text to replace occurs ${count} times; pass { all: true } or include more context`);
      fs.writeFileSync(full, o.all ? text.split(from).join(to) : text.replace(from, () => to));
      note("edit", rel, started, count);
      return { file: rel, replaced: o.all ? count : 1 };
    },

    /** Run any program in the repository (no shell). Returns {code, out, err}; never throws on a non-zero exit. */
    run(cmd, ...args) {
      const started = Date.now();
      return new Promise((resolve) => {
        execFile(cmd, args.map(String), { cwd: ROOT, maxBuffer: 32 << 20, timeout: 120_000, encoding: "utf8" }, (err, stdout, stderr) => {
          const r = { code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: stdout ?? "", err: (stderr || (err && !stdout ? err.message : "") || "").slice(0, 4000) };
          note("run", `${cmd} ${args.join(" ")}`.slice(0, 200), started, r.out.length);
          resolve(r);
        });
      });
    },
  };
}

/** `repo` at a commit when `ref` names one (the scripts' `ref` param), else `repo` itself. */
export const atRef = (repo, ref) => (ref == null || ref === "" ? repo : repo.ref ? repo.ref(String(ref)) : makeRefRepo({ root: repo.root, ref: String(ref), push: () => {} }));

// ripgrep's file types, for a search at a commit (git grep has none).
const TYPES = {
  rust: ["*.rs"], ts: ["*.ts", "*.tsx", "*.mts", "*.cts"], js: ["*.js", "*.jsx", "*.mjs", "*.cjs"], py: ["*.py", "*.pyi"], go: ["*.go"],
  sh: ["*.sh", "*.bash", "*.zsh"], md: ["*.md", "*.mdx", "*.markdown"], json: ["*.json"], toml: ["*.toml"], yaml: ["*.yaml", "*.yml"],
  sql: ["*.sql"], c: ["*.c", "*.h"], cpp: ["*.cpp", "*.cc", "*.hpp", "*.hh"], java: ["*.java"], ruby: ["*.rb"], swift: ["*.swift"],
  kotlin: ["*.kt", "*.kts"], lua: ["*.lua"], css: ["*.css", "*.scss"], html: ["*.html", "*.htm"],
};
// A ripgrep glob without a slash matches a file's name at any depth.
const deep = (g) => (String(g).includes("/") ? String(g).replace(/^\//, "") : `**/${g}`);

/**
 * The repository as it is at one commit (a branch, a remote branch such as origin/main, a tag or a
 * sha): the same methods as `makeRepo`, answered from git's objects instead of the files on disk.
 * rg is git grep at that commit, files its tree, read its blobs. Nothing can be changed, and sg
 * (ast-grep reads files on disk) is not offered. Paths outside the repository are read from disk.
 */
export function makeRefRepo({ root, ref, push, noteMissing = true, act = true }) {
  const at = resolveRef(root, ref);
  if (!at) throw new Error(`repo.ref: ${JSON.stringify(String(ref))} names no commit in this repository (a branch, a remote branch such as origin/main, a tag or a sha; a remote branch is there only once it has been fetched)`);
  if (!at.tree) throw new Error(`repo.ref: ${at.prefix} did not exist at ${at.name} (commit ${at.short})`);
  const ROOT = fs.realpathSync(root);
  const name = `repo.ref(${JSON.stringify(at.name)})`;
  const disk = makeRepo({ root: ROOT, push, noteMissing });
  const note = (kind, detail, started, size) => push({ kind, detail: `${detail} @${at.short}`, ms: Date.now() - started, size });
  const inside = (p = ".") => {
    const full = path.resolve(ROOT, String(p));
    const rel = path.relative(ROOT, full).split(path.sep).join("/");
    return rel.startsWith("..") || path.isAbsolute(rel) ? { outside: true, full, rel: full } : { outside: false, full, rel: rel || "." };
  };
  // Every file at the commit, under root's folder: path -> { blob, size }; and every folder.
  let listing = null;
  const tree = () => {
    if (listing) return listing;
    const out = execFileSync("git", ["--no-optional-locks", "ls-tree", "-r", "-l", "-z", at.tree], { cwd: at.top, encoding: "utf8", maxBuffer: 512 << 20, stdio: ["ignore", "pipe", "ignore"] });
    const files = new Map();
    const dirs = new Set(["."]);
    for (const rec of out.split("\0")) {
      const tab = rec.indexOf("\t");
      if (tab < 0) continue;
      const [mode, type, blob, size] = rec.slice(0, tab).split(/\s+/);
      if (type !== "blob" || mode === "120000") continue;
      const p = rec.slice(tab + 1);
      files.set(p, { blob, size: Number(size) || 0 });
      for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) dirs.add(p.slice(0, i));
    }
    return (listing = { files, dirs });
  };
  const under = (file, rel) => rel === "." || file === rel || file.startsWith(`${rel}/`);
  const missing = (p) => {
    if (p == null) return null;
    const { rel } = inside(p);
    const { files, dirs } = tree();
    if (files.has(rel) || dirs.has(rel)) return null;
    const base = rel.split("/").at(-1);
    const asked = new Set(rel.split("/"));
    const shared = (f) => f.split("/").filter((x) => asked.has(x)).length;
    const same = [...new Set([...files.keys(), ...dirs].filter((f) => f.split("/").at(-1) === base))].sort((a, b) => shared(b) - shared(a) || a.length - b.length);
    let parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ".";
    while (!dirs.has(parent)) parent = parent.includes("/") ? parent.slice(0, parent.lastIndexOf("/")) : ".";
    const held = [...new Set([...files.keys(), ...dirs].filter((f) => f !== parent && under(f, parent)).map((f) => f.slice(parent === "." ? 0 : parent.length + 1).split("/")[0]))];
    const near = same.length ? `of that name: ${same.slice(0, 5).join(", ")}` : `${parent} holds ${held.slice(0, 20).join(", ")}${held.length > 20 ? ` and ${held.length - 20} more` : ""}`;
    return `NO SUCH PATH ${rel} at ${at.name} (not searched; ${near})`;
  };
  // Globs in ripgrep's form ("*.rs", "!**/target/**"): which files they keep.
  const keeps = (globs, types) => {
    const all = [].concat(globs ?? []).map(String).filter((g) => g && !/^(\.\/)?(\*\*?\/?)+$/.test(g));
    const yes = [...all.filter((g) => !g.startsWith("!")), ...[].concat(types ?? []).flatMap((t) => TYPES[t] ?? [`*.${t}`])].map(deep);
    const no = all.filter((g) => g.startsWith("!")).map((g) => deep(g.slice(1)));
    return (f) => (!yes.length || yes.some((g) => path.matchesGlob(f, g))) && !no.some((g) => path.matchesGlob(f, g));
  };
  const blobs = new Map();
  const text = (file) => {
    const f = tree().files.get(file);
    if (!blobs.has(f.blob)) {
      blobs.set(f.blob, execFileSync("git", ["cat-file", "blob", f.blob], { cwd: at.top, encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "ignore"] }));
      if (blobs.size > 64) blobs.delete(blobs.keys().next().value);
    }
    return blobs.get(f.blob);
  };
  let regexFlag = "-P";
  const refuse = (what) => {
    throw new Error(`${name}.${what}: a commit cannot be changed. Change the checkout through repo, when the caller asked for a change.`);
  };

  return {
    root: ROOT,
    refName: at.name,
    commit: at.commit,
    tree: at.tree,
    date: at.date,
    subject: at.subject,

    /** git grep at the commit, with ripgrep's options and rows: {file, line, text}; `max` caps them (default 200). */
    async rg(pattern, o = {}) {
      if (o.path != null && inside(o.path).outside) return disk.rg(pattern, o);
      const started = Date.now();
      const gone = missing(o.path);
      if (gone) return Object.assign([{ file: o.path, line: 0, text: gone }], { total: 0, complete: false, missing: gone });
      const rel = inside(o.path ?? ".").rel;
      const keep = keeps(o.glob, o.type);
      const excludes = [].concat(o.glob ?? []).map(String).filter((g) => g.startsWith("!")).map((g) => `:(exclude,glob)${deep(g.slice(1))}`);
      const run = (flag) => {
        const args = ["--no-optional-locks", "grep", "-n", "--column", "--null", "-I", "--no-color", flag];
        if (o.ignoreCase) args.push("-i");
        if (o.word) args.push("-w");
        if (o.context) args.push("-C", String(o.context));
        args.push("-e", pattern, at.tree, "--", rel, ...excludes);
        return exec("git", args, { cwd: at.top, partial: true, noMatchOk: true });
      };
      let got;
      try {
        got = await run(o.fixed ? "-F" : regexFlag);
      } catch (e) {
        // A git built without PCRE: extended regular expressions do for most patterns.
        if (o.fixed || regexFlag !== "-P" || !/PCRE|perl|not supported/i.test(e.message)) throw e;
        regexFlag = "-E";
        got = await run(regexFlag);
      }
      const max = o.max ?? 200;
      const hits = [];
      let total = 0;
      const lead = `${at.tree}:`;
      for (const line of got.out.split("\n")) {
        const f = line.split("\0");
        // A match is file, line, column, text; a context line has no column.
        if (f.length < 3) continue;
        const file = f[0].startsWith(lead) ? f[0].slice(lead.length) : f[0];
        if (!keep(file)) continue;
        const isMatch = f.length >= 4;
        if (isMatch) total++;
        if (hits.length >= max) continue;
        const t = (isMatch ? f.slice(3) : f.slice(2)).join("\0");
        hits.push({ file, line: Number(f[1]), text: t.length > 300 ? `${t.slice(0, 300)}…` : t, ...(isMatch ? {} : { context: true }) });
      }
      note("rg", pattern, started, total);
      return Object.assign(hits, { total, complete: !got.cut && total <= max, ...(got.cut ? { cut: "more matches than one search reads: narrow it with path or glob" } : {}) });
    },

    async sg() {
      throw new Error(`${name}.sg: ast-grep reads files on disk, not a commit. At a commit search with ${name}.rg (git grep), or use repo.sg for the checkout.`);
    },

    /** The files at the commit, optionally matching a glob. */
    async files(glob, o = {}) {
      if (o.path != null && inside(o.path).outside) return disk.files(glob, o);
      const started = Date.now();
      const gone = missing(o.path);
      if (gone) return Object.assign([gone], { total: 0, complete: false, missing: gone });
      const rel = inside(o.path ?? ".").rel;
      const keep = keeps(glob);
      const list = [...tree().files.keys()].filter((f) => under(f, rel) && keep(f)).sort();
      note("files", glob ?? "*", started, list.length);
      const max = o.max ?? 2000;
      return Object.assign(list.slice(0, max), { total: list.length, complete: list.length <= max });
    },

    /** Lines `from`..`to` of a file at the commit (1-based, inclusive), numbered; at most 400 lines. */
    read(file, o = {}) {
      if (inside(file).outside) return disk.read(file, o);
      const started = Date.now();
      const { rel } = inside(file);
      let gone = missing(file);
      if (!gone && tree().dirs.has(rel)) {
        const held = [...new Set([...tree().files.keys(), ...tree().dirs].filter((f) => f !== rel && under(f, rel)).map((f) => f.slice(rel === "." ? 0 : rel.length + 1).split("/")[0]))];
        gone = `${rel} IS A FOLDER at ${at.name}, it holds ${held.slice(0, 60).join(", ")}`;
      }
      if (gone) return { file: rel, from: 0, to: 0, lines: 0, text: gone, missing: gone };
      const lines = linesIn(text(rel));
      const from = Math.max(1, o.from ?? 1);
      const to = Math.min(lines.length, o.to ?? from + 399, from + 399);
      const out = lines
        .slice(from - 1, to)
        .map((l, i) => `${from + i}\t${l}`)
        .join("\n");
      note("read", `${rel}:${from}-${to}`, started, to - from + 1);
      return { file: rel, from, to, lines: lines.length, text: out };
    },

    /** git in the repository. Name the commit (`.commit`) where git would take HEAD: git("log", r.commit, "--", file). */
    git(sub, ...args) {
      return (act ? disk : readOnly(disk, name)).git(sub, ...args);
    },

    /** Another commit of the same repository. */
    ref: (other) => makeRefRepo({ root: ROOT, ref: other, push, noteMissing, act }),

    write: () => refuse("write"),
    edit: () => refuse("edit"),
    run: async () => refuse("run"),
  };
}
