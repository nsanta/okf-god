# okf-god benchmark (wave A: pure bench modules)

Pure, deterministic building blocks for the okf-god vs standard-pi benchmark.
No model calls, no pi invocations — wave B (`bench/run.ts`, separate) wires
these into the live runner.

## Modules (`bench/lib/`)

| Module | Exports | Purpose |
| --- | --- | --- |
| `rng.ts` | `createRng`, `Rng` | Seedable mulberry32 PRNG; pure 32-bit math, zero deps. |
| `fixtures.ts` | `generateFixture`, `writeIndex`, `SIZE_CONCEPTS`, `chainCountFor`, `factSentence`, types | Deterministic synthetic OKF v0.2 bundles (docs only) with controlled facts, A→B→C chains, sibling/broken/index links, and near-miss distractors. Same `(size, seed)` ⇒ byte-identical tree. |
| `tasks.ts` | `buildTasks`, `TaskSpec`, prompt constants | Deterministic per-suite task selection; identical base instructions for both benchmark arms. |
| `score.ts` | `extractAnswer`, `normalize`, `scoreRun` | `ANSWER:` extraction (last-match, last-line fallback), normalization, exact-match grading. No LLM judge. |
| `usage.ts` | `parseEventStream`, `PiRunStats`, `ToolStat`, `emptyStats` | Parse pi `--mode json` stdout JSONL into per-run token totals, the tool results the model received (`tools`, `toolCalls`, `readCalls`, `contentTokens`), and the stats of the last segment with records (a capture is split at `agent_settled`, so a `--warm` invocation reports its measured prompt alone). |

### Suites

- `fact-qa`, `multi-hop`: the default plan (`--tasks` unset).
- `typed-multihop`, `in-force`, `negative-control`: opt-in via `--tasks`. They are generated into a second bundle root, `typed/`, listed beside `docs/` in the workspace `.pi/okf.json`, so `docs/` and its invariants stay untouched. The gold of every negative-control task is the literal `not stated`.
- The fixture tests cross-check the typed suites against `src/` itself: `neighborhood` follows `depends_on` to the gold, `isCurrent`/`replacementFor` resolve the retired pair, and the controls have no `supersedes` edge.

## Verified pi `--mode json` contract (pi 1.2.0, installed docs)

Cited in `bench/lib/usage.ts` and summarized here:

- `docs/json.md`: strict JSONL (one object per LF-terminated record, optional
  preceding CR stripped); first record is the `session` header; `message_end`
  carries the authoritative final message; `message_update` carries only
  deltas plus a cumulative top-level `usage` and is never summed.
- `docs/message-types.md`: assistant messages carry
  `usage {input, output, cacheRead, cacheWrite, cacheWrite1h?, reasoning?,
  totalTokens, cost{...}}` (`reasoning` already included in `output`);
  `stopReason` is terminal on `message_end`; text blocks are
  `{type: "text", text}`. One assistant message per tool round ⇒ usage is
  summed across all assistant-role `message_end` messages; final text is the
  concatenation of the last assistant message's text blocks.
- `docs/message-types.md`, `ToolResultMessage`: a tool result is a
  `message_end` record whose message has role `toolResult`, `toolName`,
  `content` (text and image blocks) and `isError`;
  `pi-agent-core/dist/agent-loop.js` (`createToolResultMessage`,
  `emitToolResultMessage`) emits it. Only `content` is sent to the model:
  `details` is tool-specific and never counted, and a tool result's optional
  `usage` is nested model work, not a model call.
- `docs/json.md`: `agent_settled` ends one session-level run (one
  `session.prompt()`), so it is the segment boundary; `agent_end` only ends a
  low-level run, after which a retry or a compaction can follow.
- `dist/cli/args.js`, `dist/cli/initial-message.js`,
  `dist/modes/print-mode.js`: print mode runs every supplied message in turn
  as a prompt of one session (`-p <message>` or a bare positional, one that
  starts with neither `@` nor `-`). A second message before the measured one
  is a warm-up prompt in the same session; `--no-session` only stops
  persistence.

## Commands

```bash
# bench tests only (root vitest.config.ts is intentionally untouched)
npx vitest run --config bench/vitest.config.ts

# typecheck including bench files (root tsconfig.json is intentionally untouched)
npx tsc --noEmit -p bench/tsconfig.json
```

`npm test` / `npm run typecheck` at the repo root cover only `src/**` and
`tests/**` exactly as before; bench ships its own vitest config and tsconfig
under `bench/` so the root project files stay unmodified.

## Reading-efficiency columns

`summary.md` ends both tables with four columns; the same figures are in every
`raw.jsonl` / `raw.csv` record (`contentTokens`, `neededTokens`,
`readingEfficiency`, `toolCalls`, `readCalls`, `tools`, `warm`, appended after
`model`; nothing earlier is renamed or moved).

- **Content tok**: chars/4 of the text of every `okf_read` and `read` result the
  model received during the invocation (the measured prompt under `--warm`).
  Each arm reads documents with its own tool, so both count. An `okf_read`
  result is its summary header lines, its links section and the file text with
  its frontmatter, cut at 20,000 characters; a `read` result is the requested
  lines joined with newlines, plus a truncation notice when the tool cut the
  file. Neither carries line numbers.
- **Needed tok**: the `manifest.json` entry's `gold.chars / 4` for the task,
  the gold section a correct answer must read. `—` without `manifest.json`
  and for `negative-control`, whose gold is `null`. The file is written beside
  `tasks.json` by the fixture manifest (#3); this runner reads it when present
  and never writes it.
- **Efficiency**: needed / content. Below 1 can mean the arm read more than the
  gold section, or only that the result carried its header and frontmatter;
  above 1, that it read less. `—` when an invocation returned no content or
  needed tokens are unavailable; the column averages only the invocations that
  have a value.
- **Calls/run**: every tool result the invocation produced, all tools. The
  per-tool breakdown (`calls`, `chars`, `tokens`) is in the raw records'
  `tools` field, sorted by tool name; `readCalls` counts the two read tools.

Chars/4 is an estimate, not the provider's tokenizer; the honesty notes say so
on every summary.

## `--warm` regime

The default regime is cache-cold: the measured prompt is the session's first,
so nothing of the fixed prefix is cached. `--warm` switches to the cache-warm
regime: a fixed warm-up prompt (`WARM_UP_PROMPT` in `bench/run.ts`, the same
bytes for both arms) runs in the same session before every measured prompt.
pi's print mode runs every supplied message in turn, so the argv gains one
`-p` pair before the measured prompt.

- Every per-invocation figure covers the measured prompt alone: the stream is
  split at `agent_settled` and the stats are the last segment's with records;
  `wallMs` runs from that first `agent_settled` to process close. The kill
  timeout (`--timeout-ms`) still covers the whole process, both prompts.
- It is meant to make the fixed prefix, the system prompt and the tool
  declarations, warm: the warm-up asks for a one-word reply and no tool use, so
  at most that prefix can be served from the provider's prompt cache on the
  measured prompt. The measured prompt's `cacheRead` tokens show what the
  provider actually cached.
- It does not guarantee that: the warm-up is not policed, so document content
  is not deliberately warm; `--no-session` stays in the argv and only disables
  persistence; a provider without prompt caching shows no difference.

The regime is recorded in `plan.json` (`"warm"`), in every raw record, in the
printed plan and as `Regime:` in `summary.md`, whose notes name it.

## Determinism

Fixtures and tasks derive everything from `(size, seed)`: the PRNG shuffles the
slug pool once, and every structural choice (statuses, tags, metrics, values,
chain membership, link placement) is index arithmetic over that order. No
`Date.now`, no `Math.random`, no filesystem-order dependence. `(metric, entity)`
question keys are globally unique per fixture, so every fact-qa gold has exactly
one correct value, and chain golds live only in C.
