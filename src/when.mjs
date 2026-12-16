// When to call `ask` and when not to, in the words every place that says it uses: the tool's
// description and the server's instructions (src/router.mjs), and the plugin's SubagentStart hook here.

export const WHEN =
  "Ask when you want an answer that would take several lookups to find: where something is, how it works, what calls it, why it fails, what happened before, what state something is in now. " +
  "Read it yourself when the text is your work: a file you are about to edit, a change or document you were asked to review, your own output, or one file or command you already know.";

const subagentRule = () =>
  `If you have the \`ask\` tool (ask-kit), it answers a question outside your context and returns a short answer with its evidence. ${WHEN} ` +
  "Pass about: \"code\" for this repository's code and history, about: \"sessions\" for what earlier agent sessions did or decided, or another name its `about` lists; continue: true sends a follow-up to the same investigator.";

/** `ask-kit plugin subagent`: SubagentStart adds the short rule to the subagent's context. */
export function runSubagentHook() {
  try {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: subagentRule() } }) + "\n");
  } catch {}
  process.exit(0);
}
