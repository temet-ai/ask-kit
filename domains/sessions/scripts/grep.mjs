export const meta = {
  purpose:
    "Exact text anywhere in the transcripts, tool output included: error messages, versions, ids, file names, commands. Words must all appear in one event; pass regex for a pattern.",
  params: { query: "words", regex: "a RegExp source instead of words, optional", since: "window: hours back (a number) or an ISO date, default 24*30 (the same as find-sessions; `hours` is read the same way)", session: "one session, optional", project: "optional", source: "optional", roles: "e.g. ['tool_result'], optional", max: "default 40" },
  returns: "{window:{since}, total, complete, scanned, searched?, older?, hits:[{source,session,project,i,ts,role,tool,snippet}]}",
  example: 'await scripts.run("grep", { query: "EADDRINUSE", since: 72 })',
};

// The window as history.grep takes it, and as the result names it: a number is hours back.
export const windowOf = (since) => (typeof since === "number" ? new Date(Date.now() - since * 3600_000).toISOString().slice(0, 10) : String(since));

// `since` is the window's name everywhere else (history.grep, the instructions); it was ignored here,
// so `since: "2026-11-28"` searched 30 days. `hours` is the older name of the same thing.
export default async function ({ history }, { query, regex, since, hours, session, project, source, roles, max = 40 }) {
  // The search is case-insensitive already; a leading "(?i)" (PCRE, ripgrep) is not valid in JavaScript.
  if (!query && !regex) throw new Error("grep needs `query` or `regex`");
  const window = since ?? hours ?? 24 * 30;
  const hits = await history.grep(regex ? new RegExp(String(regex).replace(/^\(\?i\)/, ""), "i") : query, { since: session ? undefined : window, session, project, source, roles, max });
  return {
    // Said in every result, so an answer that counts things knows which period it counted.
    window: session ? { session } : { since: windowOf(window) },
    total: hits.total,
    complete: hits.complete,
    scanned: hits.scanned,
    ...(hits.stoppedEarly ? { stoppedEarly: hits.stoppedEarly } : {}),
    // A slow search answers from its newest sessions first; the same call again returns the whole window.
    ...(hits.searched ? { searched: hits.searched, older: hits.older } : {}),
    hits: hits.map(({ title, ...h }) => ({ ...h, snippet: h.snippet.slice(0, 240) })),
  };
}
