# Choose the model

The investigator is the model that answers each question. It has to be cheap and fast, and good
at writing small pieces of JavaScript. Setup offers what this machine already has.

| Kind | Cost | Speed | Answers |
|---|---|---|---|
| API key (suggested) | about a third of a cent a question | fastest | good |
| Subscription you already have | nothing extra | slower | good |
| Local model | free, and nothing leaves the machine | depends on your hardware | worse |

## API key

ask-kit works with any OpenAI-compatible chat API. The provider caches the part that is the same
for every question, so each question pays only for its own work.

| Provider | Key it looks for | Suggested models |
|---|---|---|
| OpenRouter | `OPENROUTER_API_KEY` | `z-ai/glm-5.3-flash`, `deepseek/deepseek-v4.1-flash-1017`, `anthropic/claude-haiku-5.5` |
| OpenAI | `OPENAI_API_KEY` | `gpt-6-mini`, `gpt-6` |
| Anthropic | `ANTHROPIC_API_KEY` | `claude-haiku-5-5`, `claude-sonnet-5-5` |
| Google Gemini | `GEMINI_API_KEY` | `gemini-4-flash` |
| DeepSeek | `DEEPSEEK_API_KEY` | `deepseek-chat` |
| Another endpoint | you say | you say |

`ask-kit doctor` checks that the model ids exist at the provider.

## Subscription

- **Claude Code** (`haiku` or `sonnet`), or **Codex** (a ChatGPT plan): each question takes a few
  seconds more to start.
- **Copilot CLI**: slower still. Each question uses premium requests.

![The same question took 23 s with Claude Code on haiku, 36 s with Codex and 134 s with Copilot CLI](images/subscription-speed.svg)

Sign the CLI in once by hand first. Its questions show up in its history.

## Local model

Ollama or LM Studio. Small models make more mistakes here, because the work is writing a correct
small program for each step of a question they haven't seen before.

## Choose the router's model

Most asks don't need a router: your agent names the investigator with `about`, follows up an
earlier ask, or the question matches a kit's pattern. For the rest, one short call picks the
investigator before the digging starts. Setup asks which model makes that call, and suggests the
one you chose to do the digging.

| Router | Time added to an ask it routes | Cost |
|---|---|---|
| An API model | about 1 s | a fraction of a cent |
| Claude Code on `haiku` | about 4 s | nothing extra |
| Codex | about 8 s | nothing extra |
| Copilot CLI | it starts Copilot each time | premium requests |
| Keywords only | none | free, and it picks the wrong investigator more often |

With only a subscription, the router uses it: Claude Code routes through `claude -p`, Codex
through `codex exec`, with no tools, no MCP servers and none of your own settings or
instructions. If you dig with `sonnet`, routing on `haiku` is faster. To change it later:

```
Read ~/.config/ask-kit/AGENTS.md, then route ask's questions with claude haiku.
```

## When a model refuses an ask

If a backend refuses an ask because of its key or account (out of credit, past a key's monthly
limit, a subscription's weekly or 5-hour limit, a bad key, rate limited), the next backend in your
config on another key or account answers, subscriptions before an API paid by use, and the answer
ends with a line saying so. To change the default for good, use `ask-kit set backend`. See
[A backend that refuses the ask](reference/ask-tool.md#a-backend-that-refuses-the-ask).

## Change or mix models

Switch the default from the shell:

```sh
ask-kit set backend codex luna
ask-kit set backend claude haiku
ask-kit set backend agy hydrogen
```

`luna` expands to `gpt-6-luna`; `hydrogen` and `hydrogen-low` expand to
`gemini-4-hydrogen-low`. `hydrogen-medium` selects `gemini-4-hydrogen-medium`. Full model IDs
are passed through. The command saves the choice without calling the model or checking login.

Omit the model to select a backend already configured with that name. Otherwise, `codex` and
`copilot` use their CLI defaults, `claude` uses `haiku`, and `agy` uses Hydrogen Low. You can
also select a configured API backend by name, such as `ask-kit set backend deepseek`.

The router, kit overrides, hedge and escalation settings follow the old default when they use
it. A router that follows it drops its old model override. Separately configured choices stay
as they are. Restart existing agents to load the change.

`ask-kit set backend` shows the current default and configured names. Add `--dry-run` to preview
a switch, or `--json` for structured output.

For a domain-specific choice, ask your agent:

```
Read ~/.config/ask-kit/AGENTS.md, then answer code questions with deepseek.
```

To try a model on one question without changing anything:
`ask-kit ask --backend <name> "<question>"`.
