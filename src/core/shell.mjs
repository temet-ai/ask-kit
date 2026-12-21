// What every REPL has besides its kit's own globals: `sh`, a shell, and the Node basics a cell
// reaches for (timers, URL, process, require). An ask has them unless its caller passed act: false,
// so no kit has to foresee each command a question needs. What `sh` prints goes to a model, so keys
// and tokens in it are masked, as they are in transcripts.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { Buffer } from "node:buffer";
import { scrubSecrets } from "../transcripts/scrub.mjs";

const MAX_OUT = 8 << 20;
const DEFAULT_MS = 110_000; // inside a cell's own 120 s
const SHELL = process.platform === "win32" ? null : fs.existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
// A program started here is nobody's investigator: ask-kit's own variables stay out of its environment.
const OURS = /^ASK_KIT_(SESSION|CALLER|CALLER_CWD|INHERIT|INNER|ACT|DOMAIN|HELP_IN_PROMPT|FULL_OUTPUT_DIR)$/;
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL/i;

/** sh("git log -3 | cat", { cwd, timeoutMs }) -> { code, out, err, timedOut? }. Never throws on a non-zero exit; a command that does not end is stopped at timeoutMs and what it printed is returned. */
export const makeShell = ({ push = () => {}, cwd = process.cwd() } = {}) =>
  function sh(command, o = {}) {
    const line = String(command ?? "");
    if (!line.trim()) throw new Error("sh needs a command: await sh(\"ls -la src\")");
    const started = Date.now();
    const env = Object.fromEntries(Object.entries({ ...process.env, PAGER: "cat", GIT_PAGER: "cat", NO_COLOR: "1" }).filter(([k]) => !OURS.test(k)));
    return new Promise((resolve) => {
      const p = spawn(line, { cwd: o.cwd ?? cwd, env, shell: SHELL ?? true, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
      const ms = Math.max(1, Number(o.timeoutMs) || DEFAULT_MS);
      const STOPPED = `[stopped after ${ms} ms: it had not ended]`;
      const got = { out: "", err: "" };
      const take = (k) => (d) => got[k].length < MAX_OUT && (got[k] += d);
      p.stdout.setEncoding("utf8").on("data", take("out"));
      p.stderr.setEncoding("utf8").on("data", take("err"));
      let timedOut = false;
      let done = false;
      const finish = (code, why) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const r = { code, out: scrubSecrets(got.out), err: scrubSecrets(got.err + (why ?? "")), ...(timedOut ? { timedOut } : {}) };
        push({ kind: "sh", detail: scrubSecrets(line).slice(0, 200), ms: Date.now() - started, code, size: r.out.length });
        resolve(r);
      };
      // The whole process group, so a pipeline or a background child does not outlive the cell.
      const stop = () => {
        timedOut = true;
        try {
          process.platform === "win32" ? p.kill() : process.kill(-p.pid, "SIGKILL");
        } catch {}
        setTimeout(() => finish(124, STOPPED), 500).unref(); // something it started still holds the pipe
      };
      const timer = setTimeout(stop, ms);
      p.on("error", (e) => finish(127, e.message));
      p.on("close", (code, signal) => (timedOut ? finish(124, STOPPED) : finish(code ?? (signal ? 137 : 1))));
    });
  };

/** Globals for a cell that run nothing and change nothing. */
export const BASICS = { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, queueMicrotask, structuredClone, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, AbortSignal, Buffer };

/** Globals for a cell that may run anything: fetch, require("node:fs"), and process with the values of secret-named variables masked. */
export const full = ({ push, cwd = process.cwd(), root }) => ({
  sh: makeShell({ push, cwd }),
  fetch: (...a) => fetch(...a),
  require: createRequire(root),
  process: {
    env: Object.fromEntries(Object.entries(process.env).map(([k, v]) => [k, SECRET_NAME.test(k) ? "[redacted]" : v])),
    platform: process.platform,
    arch: process.arch,
    version: process.version,
    cwd: () => cwd,
  },
});
