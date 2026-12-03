// Where a kit fits: the folders whose sessions are told what it answers. A kit's `fits` lists
// markers; `ask-kit serve` looks for them from the folder it starts in (the calling agent's), and
// the `ask` tool describes only the kits one of whose markers is found there, with the kits that
// fit elsewhere named in one line. A kit with no `fits` is described everywhere. Nothing here
// decides routing: every kit that can run on the machine stays routable and callable by name.
//
// A marker is one of:
//   "Cargo.toml", "*.tf", ".storybook", "kit/ask-kit.toml"   a name, or a relative path whose last part may hold * or ?
//   "~/.config", "/srv/site", "${ANIMATOR_DIR}"               a folder: fits in it and below it
//   { file = "package.json", has = '"ink"\s*:' }              a file, as above, whose text matches the regular expression
//   { remote = "gitlab" }                                     a git remote of the repository whose URL matches the regular expression
//
// Where a name is looked for: the folder and each folder above it up to the repository root (the
// first that holds .git; never the home folder unless the session starts there), then two levels
// below the repository root (or below the folder, outside a repository), not into hidden or
// generated folders. A relative path with a slash is looked for only in the folder and above it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expand } from "./config.mjs";

// Folders never searched below the root: hidden ones (a marker may still name one) and what tools generate.
const SKIP = new Set(["node_modules", "target", "dist", "build", "out", "vendor", "venv", "__pycache__", "coverage", "worktrees"]);
// At most this many folders are read below the root, so a huge tree costs the server's start a few milliseconds at most.
const MAX_DIRS = 300;
// A `has` reads at most this many matching files, and this much of each.
const MAX_FILES = 20;
const MAX_BYTES = 256 * 1024;

const isPath = (s) => /^(\/|~|\$\{)/.test(s);
const globRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const entries = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** Problems with a manifest's `fits`, for readManifest. */
export function checkFits(fits) {
  if (fits == null) return [];
  if (!Array.isArray(fits) || !fits.length) return ['fits: a list of markers, e.g. ["Cargo.toml", { file = "package.json", has = "\\"ink\\"" }]'];
  const problems = [];
  const re = (i, key, v) => {
    try {
      new RegExp(v);
    } catch {
      problems.push(`fits[${i}].${key}: ${v} is not a regular expression`);
    }
  };
  for (const [i, f] of fits.entries()) {
    if (typeof f === "string") {
      if (!f.trim()) problems.push(`fits[${i}]: an empty marker`);
      else if (!isPath(f) && f.split("/").includes("..")) problems.push(`fits[${i}]: ${f}: a name or a path below the folder, without ..`);
    } else if (f && typeof f === "object" && !Array.isArray(f)) {
      const keys = Object.keys(f);
      if (typeof f.remote === "string" && keys.length === 1) re(i, "remote", f.remote);
      else if (typeof f.file === "string" && f.file.trim() && !isPath(f.file) && !f.file.split("/").includes("..") && keys.every((k) => k === "file" || k === "has")) {
        if (f.has != null) typeof f.has === "string" ? re(i, "has", f.has) : problems.push(`fits[${i}].has: a regular expression`);
      } else problems.push(`fits[${i}]: { file = "<name or path>", has = "<regex>" } or { remote = "<regex>" }`);
    } else problems.push(`fits[${i}]: a name, a folder, { file, has } or { remote }`);
  }
  return problems;
}

const views = new Map();
/** What the markers are looked for in, read once per folder per process. */
export function folderView(cwd = process.cwd()) {
  const start = real(cwd) ?? path.resolve(cwd);
  if (views.has(start)) return views.get(start);
  const home = real(os.homedir()) ?? os.homedir();
  const chain = [];
  let root = null;
  for (let dir = start; ; ) {
    if (dir === home && dir !== start) break;
    chain.push(dir);
    if (fs.existsSync(path.join(dir, ".git"))) {
      root = dir;
      break;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  // Outside a repository only the folder itself is the project.
  if (!root) chain.splice(1);
  const top = root ?? start;
  const names = new Map();
  const add = (dir, list) => {
    for (const e of list) {
      if (!names.has(e.name)) names.set(e.name, []);
      names.get(e.name).push(dir);
    }
  };
  for (const dir of chain) if (dir !== top) add(dir, entries(dir));
  let level = [top];
  let read = 0;
  for (let depth = 0; depth < 2 && level.length; depth++) {
    const next = [];
    for (const dir of level) {
      if (read++ >= MAX_DIRS) break;
      const list = entries(dir);
      add(dir, list);
      for (const e of list) if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)) next.push(path.join(dir, e.name));
    }
    level = next;
  }
  const view = { cwd: start, chain, root, names, remotes: undefined };
  views.set(start, view);
  return view;
}

// The URLs of the repository's remotes, from its config file (a worktree's .git file points at its git dir, whose commondir holds the config).
function remotesOf(view) {
  if (view.remotes) return view.remotes;
  view.remotes = [];
  if (!view.root) return view.remotes;
  let gitDir = path.join(view.root, ".git");
  try {
    if (fs.statSync(gitDir).isFile()) {
      const to = fs.readFileSync(gitDir, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
      if (to) gitDir = path.resolve(view.root, to);
      const common = path.join(gitDir, "commondir");
      if (fs.existsSync(common)) gitDir = path.resolve(gitDir, fs.readFileSync(common, "utf8").trim());
    }
    view.remotes = [...fs.readFileSync(path.join(gitDir, "config"), "utf8").matchAll(/^\s*url\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]);
  } catch {}
  return view.remotes;
}

// The paths a name or relative path marker finds.
function found(marker, view) {
  const rel = marker.replace(/\/+$/, "");
  const last = path.basename(rel);
  const glob = /[*?]/.test(last) ? globRe(last) : null;
  const out = [];
  if (rel.includes("/")) {
    const sub = path.dirname(rel);
    for (const base of view.chain) {
      const dir = path.join(base, sub);
      if (glob) for (const e of entries(dir)) glob.test(e.name) && out.push(path.join(dir, e.name));
      else if (fs.existsSync(path.join(dir, last))) out.push(path.join(dir, last));
    }
    return out;
  }
  if (!glob) return (view.names.get(rel) ?? []).map((d) => path.join(d, rel));
  for (const [name, dirs] of view.names) if (glob.test(name)) out.push(...dirs.map((d) => path.join(d, name)));
  return out;
}

function textHas(file, re) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    if (!fs.fstatSync(fd).isFile()) return false;
    const buf = Buffer.alloc(MAX_BYTES);
    const n = fs.readSync(fd, buf, 0, MAX_BYTES, 0);
    return re.test(buf.subarray(0, n).toString("utf8"));
  } catch {
    return false;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

/**
 * The first marker of `fits` found for the folder `view` was read from, or null when none is.
 * `fill` resolves ${KEY} in a folder marker. A marker that cannot be read (a bad regular expression
 * in the config) counts as found, so a typo never hides a kit.
 */
export function fitsFolder(fits, view, fill = (s) => s) {
  for (const f of fits) {
    try {
      if (typeof f === "string" && isPath(f)) {
        const p = expand(fill(f));
        const dir = path.isAbsolute(p) ? real(p) : null;
        if (dir && (view.cwd === dir || view.cwd.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep))) return f;
      } else if (typeof f === "string") {
        if (found(f, view).length) return f;
      } else if (f?.remote) {
        const re = new RegExp(f.remote);
        if (remotesOf(view).some((u) => re.test(u))) return f;
      } else if (f?.file) {
        const hits = found(f.file, view);
        if (f.has == null ? hits.length : hits.slice(0, MAX_FILES).some((p) => textHas(p, new RegExp(f.has)))) return f;
      } else return f;
    } catch {
      return f;
    }
  }
  return null;
}

/**
 * The markers a domain is described by: `domains.<name>.fits` in the config replaces the kit's
 * own; true there means everywhere (null), false only named ([]). null when it fits everywhere.
 */
export function markersOf(own, kitFits) {
  if (own === true) return null;
  if (own === false) return [];
  if (Array.isArray(own)) return own;
  return kitFits?.length ? kitFits : null;
}

/** A marker as one line of text, for `kit list` and the docs. */
export const markerText = (f) => (typeof f === "string" ? f : f.remote ? `remote ~ ${f.remote}` : f.has ? `${f.file} ~ ${f.has}` : f.file);
