// Citation check: after an investigator answers, the citations in the answer are resolved with no
// model, through the domain's own REPL globals (the same `repo` and `history` the investigator had).
//
//   code domain      `path:line` and `path:line-line`: the file exists and has that many lines. A
//                    shortened path (`stage/mod.rs:12`) is the file the answer named in full, else
//                    the only file in the repository that ends so, else the one of them whose cited
//                    lines hold the names the answer's own line is about; a tie fails. The reply
//                    gives the full path in its place, since the caller opens what it is given.
//                    A citation that is a Markdown link's text is the file the link leads to.
//                    A relative path is looked for first in the other repositories the question or
//                    the answer names (by a path inside them, or a repository beside this one by
//                    its folder name in the question), at the commit the question names when that
//                    repository has it, then in this one
//   sessions domain  `<source> <session id> #n` (what cite() prints), and `#m` chained after it
//                    with a comma or "and" ("codex 5ca1ab1e #12, #19"): the session has that event
//
// A bare `#41` with no session before it, a path with no line, and a citation past the time
// budget are not checked, and not counted. The caller gets a bracketed line only when something did
// not resolve (see `checkCitations`).

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { refInQuestion } from "../domains/code/refs.mjs";
import { makeRefRepo } from "../domains/code/repo.mjs";

export const BUDGET_MS = 3000;
const MAX_JOURNALED = 10; // the journal row's failedList; the caller's line names every one

const SOURCES = "claude-code|codex|copilot-cli|gemini-cli|opencode";
// host.tld:port is not a file: with no folder in it and a domain-like ending, it is left out.
const HOSTLIKE = /^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|ai|co|uk|local|invalid|test|example|localhost)$/i;

// A part of a path may hold a group in brackets or parentheses, as route folders and files do
// (`app/(tabs)/exercises/[id]/page.tsx`, `pages/[...slug].tsx`); a group holds no slash or colon,
// so a Markdown link `[text](path:12)` and a citation in parentheses `(path:12)` still start at the path.
const GROUP = String.raw`\[{1,2}[\w.-]+\]{1,2}|\([\w.-]+\)`;
const PATH_CITATION = new RegExp(String.raw`(?<![\w/.:@~-])((?:\.{0,3}\/)?(?:[\w@.-]|${GROUP})+(?:\/(?:[\w@.+-]|${GROUP})+)*\.[A-Za-z]\w{0,9}):(\d+)(?:-(\d+))?(?!\d)`, "g");
const NAMED_PATH = new RegExp(String.raw`(?:(?:[\w@.+-]|${GROUP})+\/)+(?:[\w@.+-]|${GROUP})+\.[A-Za-z]\w{0,9}`, "g");

/** The `path:line` citations in `text`: [{ key, file, from, to }], first mention of each only. */
export function pathCitations(text) {
  const re = new RegExp(PATH_CITATION);
  const out = new Map();
  for (const m of String(text).matchAll(re)) {
    if (!m[1].includes("/") && HOSTLIKE.test(m[1])) continue;
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    const key = `${m[1]}:${m[2]}${m[3] ? `-${m[3]}` : ""}`;
    if (!out.has(key)) out.set(key, { key, file: m[1], from: Math.min(from, to), to: Math.max(from, to) });
  }
  return [...out.values()];
}

/**
 * Where a Markdown link whose text is the citation leads: `[mod.rs:12](file:///srv/watch/src/mod.rs#L12)`
 * says which mod.rs it means. The paths, without `file://` and the line; a web address is none.
 */
export function linkedPaths(text, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out = new Set();
  for (const m of String(text).matchAll(new RegExp(`\\[\`?${esc}\`?\\]\\(<?((?:\\([^()\\n]*\\)|[^()<>\\n])+)>?\\)`, "g"))) {
    let to = m[1].replace(/^file:\/\/(?=\/)/, "").replace(/(?:#.*|:\d+(?:-\d+)?)$/, "");
    try {
      to = decodeURIComponent(to);
    } catch {}
    if (to && !/^[a-z][\w+.-]*:/i.test(to)) out.add(to);
  }
  return [...out];
}

/** The `<source> <session> #n` citations in `text`: [{ key, source, session, n }], with `#m` after a comma or "and" taken as the same session. */
export function eventCitations(text) {
  const re = new RegExp(`\\b(${SOURCES})\\s+([A-Za-z0-9][\\w.-]{3,})\\s+#(\\d+)((?:\\s*(?:,|and|&)\\s*#\\d+)*)`, "g");
  const out = new Map();
  for (const m of String(text).matchAll(re)) {
    const ns = [m[3], ...[...m[4].matchAll(/#(\d+)/g)].map((x) => x[1])];
    for (const n of ns) {
      const key = `${m[1]} ${m[2]} #${n}`;
      if (!out.has(key)) out.set(key, { key, source: m[1], session: m[2], n: Number(n) });
    }
  }
  return [...out.values()];
}

// The line is in the file.
async function hasLine(c, file, g) {
  const r = await g.repo.read(file, { from: c.to, to: c.to });
  if (r.missing) throw new Error(r.missing); // the code domain notes a path that is not there instead of throwing
  return c.to <= r.lines;
}

// A path without its lead: "./", "/", or the ".../" a model puts for the folders it left out.
const shortOf = (file) => file.replace(/^(\.{0,3}\/)+/, "");
const endsWithPath = (full, short) => full === short || full.endsWith(`/${short}`);

// The names a line of the answer is about: what it puts in backticks, and words written as code is (snake_case, camelCase).
const namesIn = (line) =>
  new Set([...[...line.matchAll(/`([^`]+)`/g)].flatMap((m) => m[1].match(/[A-Za-z_]\w{3,}/g) ?? []), ...(line.match(/\b(?:[a-z]+_\w+|[A-Za-z]+[a-z][A-Z]\w*)\b/g) ?? [])]);
const NEAR = 3; // lines either side of the cited ones
const SHARED_MAX = 2000; // files of one name that are read for it

// Of several files that end in the cited path, the one whose cited lines hold most of the names the
// answer's line is about. Null when none does or two do as well.
async function byContent(c, hits, said, read) {
  const names = [...namesIn(said.replaceAll(c.key, ""))].filter((n) => !c.file.includes(n));
  if (!names.length || hits.length > SHARED_MAX) return null;
  const score = async (f) => {
    try {
      const r = await read(f, { from: Math.max(1, c.from - NEAR), to: c.to + NEAR });
      return c.to <= r.lines ? names.filter((n) => new RegExp(`\\b${n}\\b`).test(r.text)).length : 0;
    } catch {
      return 0;
    }
  };
  const ranked = (await Promise.all(hits.map(async (f) => [f, await score(f)]))).sort((a, b) => b[1] - a[1]);
  return ranked[0][1] > (ranked[1]?.[1] ?? 0) ? ranked[0][0] : null;
}

// The file a shortened path means: the one named in full in the answer, else the only one that ends so, else by its content.
async function fullPath(c, named, filesOf, said, read) {
  const short = shortOf(c.file);
  if (c.file.startsWith("../") || !short) return null;
  const inAnswer = [...named].filter((f) => f !== short && endsWithPath(f, short));
  const hits = inAnswer.length === 1 ? inAnswer : (await filesOf()).filter((f) => endsWithPath(f, short));
  return hits.length === 1 ? hits[0] : hits.length ? byContent(c, hits, said, read) : null;
}

// ---- the repository a citation is in ----

const HOME = os.homedir();
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
// A checkout in .claude/worktrees/<name> sits beside its main checkout's neighbours.
const mainOf = (root) => root.replace(/\/\.claude\/worktrees\/[^/]+$/, "");

/** The top folder of the git repository that holds `p` (or the nearest folder of it that exists), or null. The home folder is never one. */
export function repoHolding(p) {
  let d = path.resolve(p);
  while (!fs.existsSync(d) && d !== path.dirname(d)) d = path.dirname(d);
  try {
    if (!fs.statSync(d).isDirectory()) d = path.dirname(d);
  } catch {
    return null;
  }
  for (; d !== path.dirname(d) && d !== HOME; d = path.dirname(d)) if (fs.existsSync(path.join(d, ".git"))) return real(d);
  return null;
}

/**
 * The repositories other than `root` that the question or the answer names, most named first: the
 * repository that holds each absolute, file:// or ~/ path in either, and a repository beside `root` whose
 * folder name the question says as a word ("why does the semaphore-tower judge skip a commit").
 */
export function namedRepos(question, answer, root) {
  const here = root ? real(root) : null;
  const n = new Map();
  const add = (r, w = 1) => r && r !== here && n.set(r, (n.get(r) ?? 0) + w);
  const paths = new Map();
  for (const t of [question, answer]) {
    for (const m of String(t ?? "").matchAll(/(?:(?<![\w.~:/-])|(?<=\bfile:\/\/))(?:~(?=\/)|(?=\/))(\/[\w@.+-]+)+/g)) {
      const p = m[0].startsWith("~") ? path.join(HOME, m[0].slice(1)) : m[0];
      const top = paths.has(p) ? paths.get(p) : paths.set(p, repoHolding(p)).get(p);
      add(top);
    }
  }
  if (here) {
    const beside = path.dirname(mainOf(here));
    let names = [];
    try {
      names = fs.readdirSync(beside).filter((d) => d.length >= 3 && fs.existsSync(path.join(beside, d, ".git"))).slice(0, 400);
    } catch {}
    for (const d of names) {
      const re = new RegExp(`(?<![\\w./-])${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-])`, "i");
      if (re.test(String(question ?? ""))) add(real(path.join(beside, d)), 2);
    }
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([r]) => r).slice(0, 5);
}

// In another repository: the only file of its own that ends so, among several the one whose longer
// path the answer gives, else by its content.
async function fullPathIn(c, named, o) {
  const short = shortOf(c.file);
  if (c.file.startsWith("../") || !short) return null;
  const all = (await o.files()).filter((f) => endsWithPath(f, short));
  const hits = all.length > 1 ? all.filter((f) => [...named].some((n) => n !== short && endsWithPath(n, short) && endsWithPath(f, n))) : all;
  return hits.length === 1 ? hits[0] : all.length ? byContent(c, all, o.said(c), o.read) : null;
}

/** The files git knows in a repository, relative to it. */
const gitFiles = (root) =>
  new Promise((resolve) =>
    execFile("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 64 << 20, timeout: 10_000 }, (err, out) => resolve(err ? [] : out.split("\n").filter(Boolean))),
  );

// One citation against the globals: false, or { other?, full? }: `other` when it resolves in another
// repository than the domain's own, `full` the path a shortened one stands for. A relative path is
// tried in each named repository, then in the domain's own.
async function resolves(c, g, eventsOf, filesOf, named, others, said) {
  const there = (o, file) => hasLine(c, file, { repo: o }).catch(() => false);
  try {
    if (c.file) {
      const relative = !path.isAbsolute(c.file) && !c.file.startsWith("../");
      for (const o of others) {
        const file = relative ? c.file : path.relative(o.root, c.file);
        if (!file.startsWith("..") && (await there(o, file))) return { other: true };
      }
      try {
        if (await hasLine(c, c.file, g)) return {};
      } catch {}
      for (const o of relative ? others : []) {
        const full = await fullPathIn(c, named, o);
        if (full && (await there(o, full))) return { other: true, full: path.join(o.root, full) };
      }
      const full = await fullPath(c, named, filesOf, said(c), (f, at) => g.repo.read(f, at));
      return full && (await hasLine(c, full, g)) ? { full } : false;
    }
    return (await eventsOf(c)).has(c.n) && {};
  } catch {
    return false;
  }
}

/**
 * Check the citations in an answer. Returns null when the domain has nothing to check against or
 * the answer cites nothing checkable; else `{ journal, line, text }`: `journal` is the ask row's
 * `citations` field ({ checked, failed, failedList?, otherRepo?, expanded? }), `line` the bracketed line to
 * add to the reply ("" when every checked citation resolved), `text` the answer with each shortened
 * path that was found written in full (`expanded` of them).
 */
export async function checkCitations(answer, domain, config, { max = Infinity, budgetMs = BUDGET_MS, question = "", ref = null, folders = [] } = {}) {
  const text = String(answer ?? "");
  if (!text || !["code", "sessions"].includes(domain?.name)) return null;
  let g;
  let disk; // the repository's files as they are, also when `g.repo` reads a commit
  try {
    g = domain.makeGlobals({ push: () => {}, config });
    disk = g.repo;
    // An answer from a commit the question named cites that commit's lines.
    if (ref && g.repo?.ref) g = { ...g, repo: g.repo.ref(ref) };
  } catch {
    return null;
  }
  const list = (g.repo?.read ? pathCitations(text) : g.history?.events ? eventCitations(text) : []).slice(0, max);
  if (!list.length) return null;
  const deadline = Date.now() + budgetMs;
  const sessions = new Map(); // "source session" -> Promise<Set of event numbers>
  const eventsOf = (c) => {
    const k = `${c.source} ${c.session}`;
    if (!sessions.has(k)) sessions.set(k, g.history.events(`${c.source}:${c.session}`).then((ev) => new Set(ev.map((e) => e.i))));
    return sessions.get(k);
  };
  let files = null;
  // Every file: a listing cut short would miss the one cited, or take a shared name for the only one.
  // Once each: a link would give a file a second name, and the one cited would no longer be the only one.
  const filesOf = () => (files ??= g.repo.files(undefined, { max: Infinity, follow: false }));
  // The answer's lines a citation stands in: all of them, so one that means two files is not given either.
  const lines = text.split("\n");
  const said = (c) => lines.filter((l) => l.includes(c.key)).join("\n");
  // Other repositories the question or the answer names, read at the commit the question names when
  // they have it, else as they are on disk: their files are listed once, when needed.
  // `folders` are other worktrees the domain found the question to be about.
  const roots = g.repo?.read ? [...new Set([...folders.map(real), ...namedRepos(question, text, g.repo.root)])] : [];
  const others = roots.flatMap((root) => {
    let at = null;
    try {
      const { ref: there } = refInQuestion(root, question);
      if (there?.tree) at = makeRefRepo({ root, ref: there.commit, push: () => {} });
    } catch {}
    // At the commit first, then on disk: "worktree x compared to origin/main" cites both.
    return (at ? [at, null] : [null]).map((from) => {
      let list = null;
      const read = (f, o) => (from ? from.read(f, o) : disk.read(path.join(root, f), o));
      return { root, said, read, files: async () => (list ??= await (from ? from.files(undefined, { max: Infinity }) : gitFiles(root))) };
    });
  });
  // The longer paths the answer gives, each relative to the repository that holds it: a file's
  // absolute path, as a link has it, is no path in a repository, and would match no file.
  const known = new Set([g.repo?.root, ...roots]);
  const named = new Set();
  for (const m of g.repo?.read ? text.matchAll(NAMED_PATH) : []) {
    const abs = `/${m[0]}`;
    // "/src/x.mjs" can also be this repository's src/x.mjs.
    if (text[m.index - 1] !== "/" || fs.existsSync(path.join(disk.root, m[0]))) named.add(shortOf(m[0]));
    else if (fs.existsSync(abs)) {
      const root = repoHolding(abs);
      if (known.has(root)) named.add(path.relative(root, real(abs)));
    }
  }
  // By its link when it has one (its text stays as it is), else, or when a link leads nowhere, by its text.
  const check = async (c) => {
    const byText = (x) => resolves(x, g, eventsOf, filesOf, named, others, said);
    const links = c.file ? linkedPaths(text, c.key) : [];
    const found = await Promise.all(links.map(async (file) => {
      const linked = { ...c, file };
      return (await byText(linked)) || ((await hasLine(linked, file, { repo: disk }).catch(() => false)) && { other: true });
    }));
    return found.length && found.every(Boolean) ? { other: found.some((r) => r.other) } : byText(c);
  };
  let checked = 0;
  let otherRepo = 0;
  const failed = [];
  const expanded = [];
  for (const c of list) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    let timer;
    const ok = await Promise.race([check(c), new Promise((r) => (timer = setTimeout(() => r(null), left)))]);
    clearTimeout(timer);
    if (ok === null) break; // out of time: this one and the rest are left unchecked
    checked++;
    if (!ok) failed.push(c.key);
    else {
      if (ok.other) otherRepo++;
      if (ok.full && ok.full !== c.file) expanded.push([c, ok.full]);
    }
  }
  if (!checked) return null;
  const journal = { checked, failed: failed.length, ...(failed.length ? { failedList: failed.slice(0, MAX_JOURNALED) } : {}), ...(otherRepo ? { otherRepo } : {}), ...(expanded.length ? { expanded: expanded.length } : {}) };
  const line = failed.length ? `\n\n[${failed.length} of ${checked} citation${checked === 1 ? "" : "s"} did not resolve: ${failed.join(", ")}]` : "";
  let out = text;
  for (const [c, full] of expanded) out = out.replace(new RegExp(`(?<![\\w/.:@~-])${c.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d-])`, "g"), () => full + c.key.slice(c.file.length));
  return { journal, line, text: out };
}
