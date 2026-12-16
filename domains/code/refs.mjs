// A commit the caller means, when it is not the checkout. A shared checkout is often left behind
// origin/main while another session works in it, so a question can name a ref ("at origin/main",
// "on branch issue-106", "at 1a2b3c4") and be answered from that commit; with none named, the answer
// says how far the checkout is behind what was last fetched. Only reads git: never fetches.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const gitSync = (cwd, ...args) => execFileSync("git", ["--no-optional-locks", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
const tryGit = (cwd, ...args) => {
  try {
    return gitSync(cwd, ...args);
  } catch {
    return null;
  }
};

/**
 * A ref resolved in the repository that holds `root`: { name, commit, short, tree, top, prefix,
 * date, subject }. `tree` is root's folder at that commit (null when it did not exist there). Null
 * when `name` names no commit here: a branch, a remote branch such as origin/main, a tag, a sha or
 * an expression such as HEAD~3.
 */
export function resolveRef(root, name) {
  name = String(name ?? "").trim();
  // Not an option, a range or a `rev:path`.
  if (!name || name.startsWith("-") || /\s|\.\.|:/.test(name)) return null;
  const top = tryGit(root, "rev-parse", "--show-toplevel");
  if (!top) return null;
  const commit = tryGit(top, "rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`);
  if (!commit) return null;
  const prefix = path.relative(fs.realpathSync(top), fs.realpathSync(root)).split(path.sep).join("/");
  const tree = tryGit(top, "rev-parse", "--verify", "--quiet", prefix ? `${commit}:${prefix}` : `${commit}^{tree}`);
  const [date = "", ...subject] = (tryGit(top, "log", "-1", "--format=%cs%x09%s", commit) ?? "").split("\t");
  return { name, commit, short: commit.slice(0, 10), tree, top, prefix, date, subject: subject.join("\t") };
}

const remotesOf = (root) => (tryGit(root, "remote") ?? "").split("\n").filter(Boolean);
// Every branch, remote branch and tag by its short name ("main", "origin/main", "v2.1").
const refNames = (root) => new Set((tryGit(root, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes", "refs/tags") ?? "").split("\n").filter(Boolean));

// Characters a ref can hold, and what ends one in prose.
const REF = "[\\w./@{}~^-]+";
const trim = (s) => s.replace(/[.,;:!?)'"`]+$/, "");
const SHA = /^[0-9a-f]{7,40}$/i;
// "what branch is each on", "the branch that holds it": the word after "branch" is not its name.
const PROSE = /^(a|an|and|any|are|as|at|be|by|can|do|does|each|for|from|had|has|have|he|how|if|in|into|is|it|its|may|names?|of|on|or|she|should|so|than|that|the|their|then|they|this|to|was|we|were|what|when|where|which|who|will|with|would|you)$/i;

/**
 * The ref a question names, and how: { ref } resolved, or { unknown } when it plainly names one that
 * does not resolve here (not fetched, misspelled), or {}. Plain words count only after "at" or "on"
 * and only when a branch or tag has that name ("on main"); "branch X", "tag X", "the X branch", a
 * remote branch (origin/main) and "at <sha>" count wherever they are.
 */
export function refInQuestion(root, question) {
  const q = String(question ?? "");
  if (!q.trim()) return {};
  const remotes = remotesOf(root);
  const found = [];
  const add = (index, raw, strong) => {
    const name = trim(raw);
    if (name && name.length < 200 && !PROSE.test(name)) found.push({ index, name, strong });
  };
  for (const m of q.matchAll(new RegExp(`\\b(?:branch|tag)\\s+[\`'"]?(${REF})`, "gi"))) add(m.index, m[1], true);
  for (const m of q.matchAll(new RegExp(`\\bthe\\s+[\`'"]?(${REF})[\`'"]?\\s+branch\\b`, "gi"))) add(m.index, m[1], true);
  for (const m of q.matchAll(new RegExp(`\\b(?:at|on|from|as of|against)\\s+(?:the\\s+)?(?:commit\\s+|ref\\s+|sha\\s+)?[\`'"]?(${REF})`, "gi"))) {
    const name = trim(m[1]);
    const strong = SHA.test(name) || /[~^]/.test(name) || /^(?:at|as of)\s/i.test(m[0]) && /^HEAD$/.test(name) || remotes.some((r) => name.startsWith(`${r}/`));
    if (strong || /^(?:at|on)\b/i.test(m[0])) add(m.index, name, strong);
  }
  // A remote branch anywhere: "what does origin/main do with ...".
  for (const r of remotes) for (const m of q.matchAll(new RegExp(`(?<![\\w./-])${r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[\\w.@/-]*\\w`, "g"))) add(m.index, m[0], true);
  found.sort((a, b) => a.index - b.index);
  let unknown = null;
  let names = null;
  for (const c of found) {
    // A plain word is a ref only when a branch or tag is called that.
    names ??= refNames(root);
    if (!c.strong && !names.has(c.name) && !remotes.some((r) => names.has(`${r}/${c.name}`))) continue;
    // A branch fetched but never checked out here is only a remote branch: "on branch issue-106" is origin/issue-106.
    const ref = resolveRef(root, c.name) ?? (/^[\w.@-][\w.@/-]*$/.test(c.name) && !SHA.test(c.name) ? remotes.map((r) => resolveRef(root, `${r}/${c.name}`)).find(Boolean) : null);
    if (ref) return { ref };
    if (c.strong && !SHA.test(c.name)) unknown ??= c.name;
  }
  return unknown ? { unknown } : {};
}

const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

function ago(ms) {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * How far the checkout's HEAD is behind its upstream and the remote's default branch, as last
 * fetched (nothing is fetched): { head, branch, behind: [{ name, count, commit }], fetched } or null
 * outside git. `fetched` is when FETCH_HEAD was last written, in ms since the epoch.
 */
export function behindState(root) {
  const head = tryGit(root, "rev-parse", "--verify", "--quiet", "HEAD");
  if (!head) return null;
  const branch = tryGit(root, "symbolic-ref", "--short", "-q", "HEAD");
  const upstream = branch ? tryGit(root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}") : null;
  const remotes = remotesOf(root);
  const remote = (upstream && remotes.find((r) => upstream.startsWith(`${r}/`))) ?? (remotes.includes("origin") ? "origin" : remotes[0]);
  // The remote's default branch: <remote>/HEAD when clone set it, else main or master.
  let def = null;
  if (remote) {
    def = tryGit(root, "rev-parse", "--abbrev-ref", `${remote}/HEAD`);
    if (!def || def === `${remote}/HEAD`) def = [`${remote}/main`, `${remote}/master`].find((r) => tryGit(root, "rev-parse", "--verify", "--quiet", `refs/remotes/${r}`)) ?? null;
  }
  const behind = [];
  for (const name of [...new Set([upstream, def].filter(Boolean))]) {
    const count = Number(tryGit(root, "rev-list", "--count", `HEAD..${name}`) ?? 0);
    if (count > 0) behind.push({ name, count, commit: tryGit(root, "rev-parse", name) });
  }
  let fetched = null;
  try {
    const common = path.resolve(root, gitSync(root, "rev-parse", "--git-common-dir"));
    fetched = fs.statSync(path.join(common, "FETCH_HEAD")).mtimeMs;
  } catch {}
  return { head, branch, behind, fetched };
}

/**
 * What one question needs beside the checkout's answer (the domain's `forQuestion`):
 * - a ref named: `ref` (its commit), a `header` saying the answer is from that commit, and `rules`
 *   telling the investigator to answer from it;
 * - none named and the checkout behind: a `header` saying by how much, and that naming the ref gives
 *   the newer code.
 * Null when there is nothing to add.
 */
export function questionContext(root, question, { now = Date.now() } = {}) {
  let named;
  try {
    named = refInQuestion(root, question);
  } catch {
    named = {};
  }
  if (named.ref) {
    const r = named.ref;
    const sha = r.name === r.commit || SHA.test(r.name) ? r.short : `${r.name}, commit ${r.short}`;
    if (!r.tree)
      return {
        header: `[${r.name} (commit ${r.short}) has no ${r.prefix}: answered from this checkout instead.]`,
        rules: `\n\nThe question names ${r.name}, but ${r.prefix} did not exist at that commit: answer from the checkout, and say so.`,
      };
    return {
      ref: r.commit,
      header: `[Answered at ${sha}${r.date ? `, ${r.date}` : ""}: that commit's files, not this checkout's.]`,
      rules:
        `\n\nThe question names ${r.name}: answer from that commit (${r.commit}), not from the checkout. ` +
        `Use repo.ref(${JSON.stringify(r.commit)}) for rg, files, read and git (the same methods as repo, with nothing to write), ` +
        `and pass ref: ${JSON.stringify(r.commit)} to every scripts.run. Cite paths and lines as they are at that commit.`,
    };
  }
  const lines = [];
  if (named.unknown) lines.push(`${named.unknown} names no commit in this repository (not fetched, or misspelled): answered from this checkout.`);
  let b = null;
  try {
    b = behindState(root);
  } catch {}
  if (b?.behind.length) {
    const parts = b.behind.map((x) => `${plural(x.count, "commit")} behind ${x.name} (${String(x.commit).slice(0, 10)})`);
    const when = b.fetched ? `, as last fetched ${ago(now - b.fetched)}` : "";
    lines.push(
      `This checkout (HEAD ${b.head.slice(0, 10)}${b.branch ? ` on ${b.branch}` : ", detached"}) is ${parts.join(" and ")}${when}. ` +
        `This answer is about the checkout; name the ref ("at ${b.behind.at(-1).name}") to be answered from the newer code.`,
    );
  }
  if (!lines.length) return null;
  return { header: `[${lines.join(" ")}]`, ...(named.unknown ? { rules: `\n\nThe question names ${named.unknown}, which is no commit here: answer from the checkout and say that ${named.unknown} could not be found.` } : {}) };
}
