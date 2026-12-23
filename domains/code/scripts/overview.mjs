import { NOISE } from "../lib.mjs";
import { atRef } from "../repo.mjs";

export const meta = {
  purpose:
    "The repository at a glance: top-level folders with file counts, the docs an agent should read first (README, AGENTS.md, CLAUDE.md, docs/ARCHITECTURE*), their headings, manifests (Cargo.toml, package.json, pyproject.toml), and recent commits.",
  params: { depth: "folder depth counted, default 2", ref: "a commit to answer from instead of the checkout: origin/main, a branch, a tag or a sha (optional)" },
  returns: "{root, files:number, complete, dirs:[{dir, files:number}], docs:[{file, headings}], manifests:[string], recent:[string], recentError?:string}",
  example: 'await scripts.run("overview")',
};

export default async function ({ repo }, { depth = 2, ref }) {
  repo = atRef(repo, ref);
  const files = await repo.files(NOISE, { max: 200000, follow: false });
  const counts = {};
  for (const f of files) {
    const parts = f.split("/");
    if (parts.length < 2) continue;
    const dir = parts.slice(0, Math.min(depth, parts.length - 1)).join("/");
    counts[dir] = (counts[dir] ?? 0) + 1;
  }
  const dirs = Object.entries(counts)
    .map(([dir, n]) => ({ dir, files: n }))
    .sort((a, b) => b.files - a.files)
    .slice(0, 40);
  const docNames = files.filter((f) => /^(README|AGENTS|CLAUDE)\.md$|^docs\/(ARCHITECTURE|README|GUIDE)[^/]*\.md$/i.test(f)).slice(0, 8);
  const docs = docNames.map((file) => {
    const { text } = repo.read(file, { from: 1, to: 400 });
    const headings = text
      .split("\n")
      .map((l) => l.replace(/^\d+\t/, ""))
      .filter((l) => /^#{1,3}\s/.test(l))
      .slice(0, 25);
    return { file, headings };
  });
  const manifests = files.filter((f) => /(^|\/)(Cargo\.toml|package\.json|pyproject\.toml|go\.mod)$/.test(f) && f.split("/").length <= 3).slice(0, 30);
  let recent = [], recentError;
  try {
    recent = (await repo.git("log", "--max-count=8", "--date=short", "--format=%h %ad %s", ...(repo.commit ? [repo.commit] : []))).split("\n").filter(Boolean);
  } catch (e) {
    recentError = e.message;
  }
  return { root: repo.root, ...(repo.commit ? { ref: repo.refName, commit: repo.commit } : {}), files: files.total, complete: files.complete, dirs, docs, manifests, recent, ...(recentError ? { recentError } : {}) };
}
