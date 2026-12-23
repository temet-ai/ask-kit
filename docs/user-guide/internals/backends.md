# Backends and config

A backend is a named model that can act as the investigator: a chat API that ask-kit drives
itself, or an agent CLI you already have. The config file lists them, and each ask runs on one.
This page covers where backends are defined, where their keys live, how one is picked, and how the
CLI investigators are kept to the REPL.

## Files

| File | What is in it |
|---|---|
| [src/providers.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/providers.mjs) | `API_PRESETS` (chat APIs: base URL, key variable, suggested models), `AGENT_CLIS` (claude, codex, copilot, agy), `AGENTS` (agents whose transcripts and MCP settings ask-kit knows). |
| [src/config.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/config.mjs) | `CONFIG_DIR`, `STATE_ROOT`, `CONFIG_FILE`, `KEYS_FILE`, `loadConfig`, `saveConfig`, `storeKey`, `resolveKey`, `readEnvFile`, `callerSession`, `slug`. |
| [src/ollama.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/ollama.mjs) | `ollamaChat` (OpenAI request in, OpenAI reply out, over Ollama's `/api/chat`), `OLLAMA_DEFAULT_CTX`, `ollamaContextLength`. |
| [src/ask.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/ask.mjs) | `registerAsk`: `DEFAULT`, `endpoint`, `askApi`, `claudeArgs`, `CLAUDE_DENY`, `codexArgs`, `askCopilot`'s and `askAgy`'s flags. |
| [src/agy.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/agy.mjs) | `AGY_HOME`, `agyEnv`, `agySettings`, `agyWorkspace`, `pruneAgy`: agy's own HOME, its session settings, its workspace and the day-old cleanup. |
| [src/platform.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/platform.mjs) | `which`, `spawnCli`, `runCli`: starting CLIs, including Windows `.cmd` shims. |
| [src/setup/apply.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/setup/apply.mjs) | `backendFor`, `backendName`, `plan`: how setup turns an answer into a config entry. |
| [src/setup/questions.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/setup/questions.mjs) | `investigatorChoices`: which presets and models setup offers. |
| [src/setup/detect.mjs](https://github.com/temet-ai/ask-kit/blob/main/src/setup/detect.mjs) | Finds API keys (`keyEnv`, `keyFiles`, `keys.env`), CLIs on PATH and local model servers. |

## The config file

Setup writes `~/.config/ask-kit/config.json` (`CONFIG_FILE`). `ASK_KIT_CONFIG` moves the folder and
`ASK_KIT_STATE` moves the state folder; the tests use both. On Windows the folders are under
`%APPDATA%` and `%LOCALAPPDATA%`. `loadConfig` throws a "not set up yet" error when the file is
missing. `saveConfig` writes a temporary file and renames it, mode 0600.

The fields the code reads:

```json
{
  "version": 1,
  "sources": ["claude-code", "codex"],
  "clients": ["claude-code"],
  "backends": {
    "default": "glm-5.3-flash",
    "list": {
      "glm-5.3-flash": { "kind": "api", "preset": "openrouter", "model": "z-ai/glm-5.3-flash",
                         "providerOrder": ["DeepInfra"], "key": { "file": "~/.config/ask-kit/keys.env", "var": "OPENROUTER_API_KEY" } },
      "claude-haiku": { "kind": "claude-cli", "model": "haiku" }
    }
  },
  "domains": { "sessions": { "enabled": true }, "code": { "enabled": true, "backend": "claude-haiku" } },
  "router": { "backend": "glm-5.3-flash" }
}
```

The shape above comes from `plan()` in `src/setup/apply.mjs` and from the places that read it.
[Config reference](../reference/config.md) lists every field.

### Backend entry fields

Every entry has `kind`. The other fields, as `src/ask.mjs` reads them:

| Field | Kinds | Effect |
|---|---|---|
| `kind` | all | `api`, `claude-cli`, `codex-cli`, `copilot-cli` or `agy-cli`; picks the function in `KINDS`. |
| `model` | all | Sent as `model` (api), `--model` (claude), `-m` (codex), `--model` (copilot, agy). Empty means the CLI's own default. |
| `bin` | CLIs | Program to run instead of `claude`, `codex`, `copilot` or `agy`. |
| `effort` | agy | Passed as `--effort` (`low` to `max`). Gemini 4 models carry it in their id (`gemini-4-hydrogen-low`), so it is rarely needed. |
| `preset` | api | A key of `API_PRESETS`. |
| `baseUrl` | api | Overrides the preset's base URL. `custom` has none, so it must be set. |
| `key` | api | A key reference; see below. |
| `noKey` | api | Allows a non-local endpoint with no key. |
| `nativeTools` | api | `false` switches the loop to code-block mode. Default is native tool calls. |
| `explicitCache` | api | Sends the system prompt with `cache_control: ephemeral`. |
| `providerOrder` | api | OpenRouter only: `provider: { order, allow_fallbacks: true }`. |
| `contextTokens` | api, Ollama | `num_ctx` for Ollama; default `OLLAMA_DEFAULT_CTX` (32768). |
| `isolate` | claude-cli, codex-cli | `false` keeps the user's own Claude Code or Codex setup; see below. |

## Keys

Config never holds a key. A backend's `key` is a reference that `resolveKey` in `config.mjs`
resolves at the time of the call:

- `{ "env": "NAME" }`: the environment variable, if it is set.
- `{ "file": "path", "var": "NAME" }`: the variable in that env-style file (`readEnvFile` accepts
  `NAME=value` and `export NAME=value`, with optional quotes, and expands `~`).
- Both: the environment wins.

When a backend has no `key`, `endpoint()` in `ask.mjs` falls back to the preset's `keyEnv`
variable (`OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`,
`DEEPSEEK_API_KEY`). With no key and a non-local preset (and no `noKey`) it throws
`no API key for <label>: ... is empty`.

`keys.env` (`KEYS_FILE`, `~/.config/ask-kit/keys.env`) holds keys the user pasted during setup.
`storeKey(name, value)` writes `NAME=value` lines with mode 0600 and returns the
`{ file, var }` reference that config keeps. Keys that were found elsewhere (an environment
variable, or a preset's `keyFiles`, which for OpenRouter is `~/.config/openrouter/active.env`) stay
where they were; `detect.mjs` records where, and setup stores that reference.

The router resolves its key the same way (`byModel` in `src/router.mjs`).

## How a backend is chosen

In `registerAsk`:

```js
const DEFAULT = [domainCfg.backend, D.defaultBackend, config.backends.default, NAMES[0]].find((b) => b && BACKENDS[b]);
```

1. `config.domains.<name>.backend`, to put one domain on a different model.
2. The domain module's `defaultBackend`.
3. `config.backends.default`.
4. The first name in `backends.list`.

A caller's `backend` argument overrides all of them for that ask. The router passes it through
without checking; the domain server validates it against the list (`z.enum(NAMES)`). A
follow-up with `continue: true` uses the saved state of the backend that is chosen, so a
different `backend` on a follow-up has nothing to continue
(`nothing to continue: no earlier <backend> question in this session`).

The router's own model is separate: `config.router.backend` names an `api`, `claude-cli`,
`codex-cli`, `copilot-cli` or `agy-cli` backend, and `config.router.model` can override its model. With no
`router.backend`, the default backend routes; `router: false` routes by keyword rules only.
`plan()` writes what the person answered to the `router` setup question, the investigator's
backend by default. See [`router`](../reference/config.md#router).

## API backends

`API_PRESETS` has `openrouter`, `openai`, `anthropic` (through its OpenAI-compatible endpoint),
`gemini`, `deepseek`, `ollama`, `lmstudio` and `custom`. Each has `label`, `baseUrl`, `keyEnv` and
a `models` list (suggestions, cheapest first). Two flags change behaviour in `ask.mjs`:

- `reportsCost` (OpenRouter only): `costUsd` is taken from `usage.cost` in the replies. Other
  presets report `costUsd: null`, so the journal has no cost for them.
- `local` (Ollama and LM Studio): no key needed.

The loop posts to `<baseUrl>/chat/completions`. The body has `model`, `messages`,
`temperature: 0`, `max_tokens: 4000`, and with native tools `tools`, `tool_choice: "auto"` and
`parallel_tool_calls: false`. [Life of one ask](ask-lifecycle.md#the-api-loop) has the loop.

### Ollama

Ollama's `/v1` endpoint takes no context size, so prompts are cut at its 4096-token default, and
the investigator's fixed prefix is about 7000 tokens. When `preset` is `ollama`, `askApi` calls
`ollamaChat` instead of `fetch`. It translates the OpenAI request to Ollama's `/api/chat`
(arguments parsed to objects, `think: false` so the answer is not written into `thinking`,
`options.num_ctx`, `num_predict` from `max_tokens`) and the reply back to the OpenAI shape
(`finish_reason` is `length` when Ollama reports `done_reason: "length"`; usage maps to
`prompt_tokens` and `completion_tokens`). `ASK_KIT_DEBUG` prints each raw reply to stderr.
`ollamaContextLength` reads a model's maximum from `/api/show`; `ask-kit doctor` uses it to warn
when the model's maximum is below the context ask-kit requests. LM Studio uses the plain `fetch` path.

## How the CLI investigators are limited

A CLI investigator must work through the REPL and nothing else. Each kind does that with its own flags
(all in `src/ask.mjs`):

**claude-cli** (`claudeArgs`):

- `--strict-mcp-config --mcp-config <file>`: only the `repl` server, from a temporary JSON file
  written per call and deleted afterwards. The user's own MCP servers are not loaded.
- `--system-prompt-file <file>`: the domain's instructions and how to work the REPL
  (`REPL_HOW_START` and `REPL_HOW_END`, the same text the API loop sends), written by
  `claudeSystemFile` to `STATE_DIR/warm/claude-system-<domain>.md`. It takes the place of Claude
  Code's own system prompt.
- `CLAUDE_LEAN` from `src/claude-cli.mjs`: `--tools ""` (no built-in tools; MCP tools still load),
  `--setting-sources ""` (none of the user's settings files, so no hooks, plugins, permissions,
  CLAUDE.md or rules) and `--disable-slash-commands` (no skills).
- `claudeSettingsEnv` passes the `env` block of `~/.claude/settings.json` (or
  `$CLAUDE_CONFIG_DIR/settings.json`) as environment variables, without `CLAUDE_CODE_PLUGIN_DIRS`,
  since skipping the settings files drops it too and a proxy or CA file set there is still needed.
- `originEnv` sets `ANTHROPIC_CUSTOM_HEADERS` to one header, `x-session-origin: launcher=ask_kit;
  kit=<domain>; ask=<askId>; asker=<caller session id>`, on every investigator run; a follow-up has
  the `askId` of the ask it continues, and the warm-up has `ask=warm`. It replaces a value from the
  environment or the settings' `env` block, headers for a gateway included. With `isolate: false`
  Claude Code reads that block itself, so the header is passed with `--settings` too. The REPL server
  drops it (`dropOrigin`), so a `claude` that a cell starts does not carry it. The caller's id is
  `shell-<pid>` for an `ask-kit ask` in a terminal.
- `--permission-mode bypassPermissions`, so the REPL tools run without a prompt that nobody could
  answer.

On Haiku, a one-word question carried about 20,500 prompt tokens with Claude Code's own setup and
about 1,350 with these flags. A backend with `isolate: false` gets the earlier flags instead:
`--append-system-prompt-file <instructions>`, `--disallowedTools` with `CLAUDE_DENY` (`Bash`,
`Read`, `Grep`, `Glob`, `Edit`, `Write`, `NotebookEdit`, `WebFetch`, `WebSearch`, `Agent`,
`Task`, `Skill`, `TodoWrite`) and the user's own settings. The router's claude call and the
default `labeller` use `CLAUDE_LEAN` too.
- The working directory is `STATE_DIR/warm/cwd`, an empty folder.

**codex-cli** (`codexArgs`):

- `-s danger-full-access` and `-C <warm cwd>`, `approval_policy="never"`: no sandbox, so the
  domain's actions work.
- `--ignore-user-config --ignore-rules`, unless the backend has `isolate: false`: the user's own
  `config.toml` would otherwise add their MCP servers and instructions. Authentication is in
  `auth.json` and is kept.
- The `repl` server is defined with `-c mcp_servers.repl.*` (command, args, environment),
  `tool_timeout_sec=180` and `default_tools_approval_mode="approve"`.
- The prompt tells it to use only the `repl` tool, so its calls are journaled; nothing else
  stops Codex using its own shell.
- Forks and resumes drop `-s` and `-C` from the arguments (the filter in `askCodex`). The code
  does not say why; the likely reason is that `exec fork` and `exec resume` do not accept them.

**copilot-cli** (`askCopilot`):

- `--additional-mcp-config @<file>` with `--disable-builtin-mcps`, `--no-custom-instructions` and
  `--no-ask-user`.
- `--allow-all-tools` with `--deny-tool shell` and `--deny-tool write`.
- `-s` and `--output-format json`; each question starts a new session unless it is a follow-up.

**agy-cli** (`askAgy`, with `src/agy.mjs`):

- agy reads its settings, rules, skills, hooks and MCP servers from `~/.gemini`, and has no flag to
  skip them. Run from there, each step carried about 15k tokens of them and started every MCP
  server the person had configured (measured 2026-12-03). So agy runs with `HOME` set to
  `<STATE_ROOT>/agy-home`. The sign-in still works: `XDG_CONFIG_HOME` and `XDG_DATA_HOME` stay at
  the real home when unset (Linux keeps it under `~/.config/antigravity`, and a mise shim needs
  both), agy-home links `.gemini/antigravity-cli/antigravity-oauth-token` (where there is no
  keyring, as over SSH), and on macOS it links `Library` (the login keychain). The REPL server
  gets the real `HOME` back through its `env`.
- Each ask runs in a workspace of its own, `<state>/warm/agy/<ask id>/`:
  `.agents/agents/ask-kit.md` is an agent with no built-in tools whose prompt is the instructions
  and, as for the API loop, the scripts and the typed API, so the investigator does not spend two
  steps on `help`, which agy would also show only in part (`ASK_KIT_HELP_IN_PROMPT=1` makes `help`
  list only the variables).
  `.agents/mcp_config.json` starts the REPL with its tools listed up front (`eager`) and a
  `timeoutSeconds` as long as the ask (agy stops a tool call at 180 s otherwise). The workspace
  is removed when the run ends and written again for a follow-up.
- agy shows the model at most about 10,000 characters of a tool result. It saves a longer one whole
  under `agy-home/.gemini/antigravity-cli/brain/<conversation>/` and gives the model the file,
  showing the start and the end. The investigator cannot read files itself: agy's `view_file`,
  once allowed, read a file outside the workspace too (tried 2026-12-03), and agy's deny rules win
  over any allow, so no one folder can be let through. So the REPL has `fullOutput(file)`
  (`ASK_KIT_FULL_OUTPUT_DIR`), which returns such a file's text and opens nothing outside that
  folder, and the prompt tells the investigator to read the whole output rather than answer from
  the preview. Before this, 11 results in nine real asks lost their middle, and two asks answered
  straight after one.
- agy saves an image that a tool returns to a file under `brain/` and shows the model nothing
  (measured 2026-12-22), and its file tools are denied. So its REPL runs with `ASK_KIT_VIEW=0`:
  `view` sends no image, and the cell and the prompt say that it was not shown.
- `--agent ask-kit`, `--settings` (`toolPermission: "always-proceed"`, `mcp(repl/*)` allowed;
  `command`, `unsandboxed`, file and URL tools denied; `useG1Credits: false`, so an ask never
  spends AI credits once the plan's quota is used up), `--disable-slash-commands` and
  `--output-format stream-json`. A follow-up passes `--conversation <id>`.
- The `result` event's usage totals the whole conversation, so the ask's usage is the sum of this
  run's `step_update` events. `input_tokens` leave out the cached part.
- What agy keeps under its HOME (conversations, `brain/`, logs) is removed after a day, checked at
  most once an hour.

All four run through `runCli` in `platform.mjs`, which starts the program with no stdin, collects
stdout and stderr, sends `SIGTERM` on timeout or abort, and never rejects (it returns `code`, `out`
and `err`). `childEnv` removes the session variables (`ASK_KIT_SESSION`, `CLAUDE_CODE_SESSION_ID`,
`CODEX_THREAD_ID` and others) from the CLI's environment so the investigator's REPL cannot write
into the asking agent's own state.

## Where to look when changing it

- Change a suggested model or its note: the `models` list of the preset in `src/providers.mjs`.
  Setup offers the first one. Existing configs keep what they have; edit `config.json`, or run
  `ask-kit setup` again.
- Add an API provider that speaks the OpenAI chat format: add an `API_PRESETS` entry (`label`,
  `baseUrl`, `keyEnv`, `models`, and `reportsCost` or `local` if they apply). Setup and
  `detect.mjs` pick it up from the table. Check how it handles `tool_choice` and
  `parallel_tool_calls`; if it rejects tools, set `nativeTools: false` in a backend entry.
- Add a new kind of backend (another agent CLI, a different protocol): a function in `ask.mjs`
  and an entry in `KINDS` and `AGENT_CLIS`, plus detection and setup choices.
  [Add a backend](../guides/add-a-backend.md) goes through it.
- Change what a CLI may do: `CLAUDE_LEAN` and `claudeArgs`, `codexArgs`, the flags in `askCopilot` and `askAgy`, and
  `agySettings`. Run a real
  ask on that CLI afterwards; the flags change between CLI releases and no test covers them.
- Keys: `resolveKey`, `storeKey` and `readEnvFile`. Keep the rule that config never holds a key
  (`test/bundle.mjs` asserts it).
- Change how the default is chosen: the `DEFAULT` line in `registerAsk`.

Tests: `test/setup.mjs` checks `backendName`, that `plan()` stores key references and sets
`router.backend`, and that a pasted key lands in `keys.env` with mode 0600 and not in the config.
`test/bundle.mjs` repeats the keys check after two applies. `test/repl.mjs` builds a config with an
`ollama` API backend to start the server. Nothing in `test/` calls the provider endpoints or the
CLIs, so a change to `askApi` or a CLI's flags needs a real ask on that backend (and the benchmark
for anything that changes what the model sees). See [Testing](../guides/testing.md).
