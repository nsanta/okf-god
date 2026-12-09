# okf-god benchmark (wave A: pure bench modules)

Pure, deterministic building blocks for the okf-god vs standard-pi benchmark.
No model calls, no pi invocations — wave B (`bench/run.ts`, separate) wires
these into the live runner.

## Modules (`bench/lib/`)

| Module | Exports | Purpose |
| --- | --- | --- |
| `rng.ts` | `createRng`, `Rng` | Seedable mulberry32 PRNG; pure 32-bit math, zero deps. |
| `fixtures.ts` | `generateFixture`, `writeIndex`, `SIZE_CONCEPTS`, `chainCountFor`, `factSentence`, `DocsFlavour`, types | Deterministic synthetic OKF v0.2 bundles with controlled facts, A→B→C chains, sibling/broken/index links and near-miss distractors, in two document flavours (`--docs S`, the small default, and `--docs L`; see below). Same `(size, docs, seed)` ⇒ byte-identical tree. |
| `tasks.ts` | `buildTasks`, `TaskSpec`, prompt constants | Deterministic per-suite task selection; identical base instructions for both benchmark arms. |
| `score.ts` | `extractAnswer`, `normalize`, `scoreRun` | `ANSWER:` extraction (last-match, last-line fallback), normalization, exact-match grading. No LLM judge. |
| `usage.ts` | `parseEventStream`, `PiRunStats`, `ToolStat`, `emptyStats` | Parse pi `--mode json` stdout JSONL into per-run token totals, the tool results the model received (`tools`, `toolCalls`, `readCalls`, `contentTokens`), and the stats of the last segment with records (a capture is split at `agent_settled`, so a `--warm` invocation reports its measured prompt alone). |
| `manifest.ts` | `buildManifest`, `Manifest`, `GoldSection` | The gold section per task (file, heading path, 1-based line range, chars), located in the generated files as written on disk; the runner writes it as `manifest.json` beside `tasks.json`. |

### Suites

- `fact-qa`, `multi-hop`: the default plan (`--tasks` unset).
- `typed-multihop`, `in-force`, `negative-control`: opt-in via `--tasks`. They are generated into a second bundle root, `typed/`, listed beside `docs/` in the workspace `.pi/okf.json`, so `docs/` and its invariants stay untouched. The gold of every negative-control task is the literal `not stated`.
- Every `typed-multihop` chain asks for a metric that differs from the base metric of its own A concept: A's `# Facts` never states the chain's question, and the sentence `The <metric> of <A entity> is` occurs only in C (the gold) and in the decoy (a wrong value for the same question). `bench/test/fixtures.test.ts` checks both at S, M and L. The M and L `typed/` trees changed when this was fixed (S has no such chain and is byte-identical), so `typed-multihop` results recorded at M and L before it were read from an ill-posed suite.
- The fixture tests cross-check the typed suites against `src/` itself: `neighborhood` follows `depends_on` to the gold, `isCurrent`/`replacementFor` resolve the retired pair, and the controls have no `supersedes` edge.

### Fixture flavours

`bench/run.ts --docs S|L` selects the shape of the `docs/` concept documents
(default `S`). `--size` keeps meaning the concept count in both flavours, and
questions, answers and `typed/` are the same at the same `(size, seed)`, so the
flavour isolates document shape. `plan.json` records it as `"docs"`; the
printed plan does not change.

- `S` is the default and byte-identical to the previous fixture: two ATX
  headings per concept and a `# Facts` section holding the fact sentences.
- `L` writes every `docs/{slug}.md` concept (`index.md` excepted) as a
  6,000–30,000 character document with 8–20 heading lines in a two-level tree:
  one H1, H2 sections and H3 subsections, one table and one fenced code block.
  Each controlled fact sentence (`The {metric} of {entity} is {value}.`)
  stands alone on its own line in an H3 under an H2; neither title holds the
  fact's metric or any of its entity words, and the two base-fact H3s are
  siblings under one H2 title that differ only in the fact line, so the outline
  cannot locate the gold. The body carries exactly the `S` body's links (the
  siblings, the reserved `index.md`, the broken targets and the chain pointer
  sentences) and nothing else a reader could follow.
- `--size M --docs L` is the regime closest to yolp, the real bundle the flavour
  was modelled on: 128 markdown files, median 9,063 chars, p90 26,448, 8
  headings per document at the median, and the answer to a typical question in
  one section of median 827 chars.

Measured definitions (`bench/test/docs-flavour.test.ts` checks each one):

- **chars**: the JS string length of the whole file read as UTF-8, frontmatter
  included. The documents are ASCII, so it equals the byte count on disk.
- **Heading line**: a line, outside a fenced code block, that starts at column 0
  with one to six `#`, a space and a title. A **fence** is a line that starts at
  column 0 with three or more backticks or tildes and toggles "inside code".
- **Table**: a header row that starts with `|` at column 0 and whose next line
  is a GFM delimiter row
  (`/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/`), the body's only one
  outside fences. No other line outside the code block consists only of `-`,
  `=`, `*` or `_` and spaces, so there is no thematic break or setext heading
  the ATX scan does not see.
- **Fenced code block**: the body's only pair of fences; none of its lines
  starts at column 0 with `#`.
- **Gold section**: the section a correct answer must read — from the gold
  heading (the nearest heading line above the gold sentence) through the line
  before the next heading of level ≤ the gold heading's, or EOF. Every fact H3
  on `L` is 500–1,500 chars; the manifest's `chars` is its size.

### Realistic fixture (`--fixture realistic`)

`bench/run.ts --fixture realistic` swaps the generated bundle for a
hand-authored one: the Northwind Payments engineering documentation under
`bench/fixtures/realistic/` (checked in, copied verbatim into `workspace/` with
its `.pi/okf.json`). It reads as a real company's docs: 66 OKF concepts in
seven folders (12 services, 10 runbooks, 6 playbooks, 8 guides, 10 decisions, 16
reference pages — glossary `Class` and `Edge Type` declarations, error codes,
SLO model, regions, API changelog — and 4 research drafts), 3,000–13,000
characters each, prose with commands, JSON and tables; typed links
(`runbook_for`, `decided_by`, `explains`, `reviewed_in`, `depends_on`), two
superseded documents and three broken links. `bench/fixtures/REALISTIC.md` is
the contract the writers, the task list (`bench/lib/realistic.ts`) and
`bench/test/realistic.test.ts` share; the test pins the inventory, the
frontmatter, every gold sentence (exactly once in the whole bundle), the
negative controls, the broken links and the `checkDocument` gate.

Its 23 tasks (`REALISTIC_TASKS`) reuse the suites: 6 `fact-qa` lookups, 4
`multi-hop` (a named page → a link → the fact), 3 `procedural` (which service
to pause, which table is the truth, which flag to check first), 2 `in-force`
(a retired value beside the current one), 2 `negative-control`, and 6 `hostile`
— the same facts asked in words the answering document never uses, so a lexical
tool has to generalise instead of matching a keyword. Without
`--tasks` the realistic fixture runs all six; `--k` caps each suite as usual;
`--size`, `--docs` and `--seed` are unused. Speed is the `Wall ms` column both
fixtures already report (spawn to close, per invocation).

#### `--guided`, and the adoption figure

`--guided` appends one sentence to the okf-god arm's measured prompt: *use
`okf { operation: "find", query }` to get the section that answers it*. It is
part of the treatment, never of the task, and `plan.json` / `summary.md` record
it. It exists because the first realistic run measured **0 okf calls in 51
runs**: the arm never reached for its own tool, so every delta in that run was
the cost of its declarations, not its behaviour. A guided run bounds what the
tool can do; a plain run measures whether a model chooses it. `summary.md`
carries both figures per cell now — `Okf/run` (mean calls to the arm's own
tool) and `Billed tok` (`input + output + cacheRead / 10`, which charges cached
re-reads at a tenth instead of at par).

`npx tsx bench/analyze.ts <out-dir>` pairs the two arms task by task (medians
over reps), prints the paired deltas with a sign test, and names the adoption
rate — the comparison `summary.md`'s arm × suite cells cannot make.

#### A measured baseline

Three runs on the realistic fixture (`bench/results/realistic-2`,
`realistic-guided`, `realistic-deepseek`), all cache-cold and plain unless
noted. `bench/analyze.ts` pairs the arms task by task, which is the figure to
quote: medians of the per-task deltas, with a sign test.

| Run | Model | Reps | Tasks | Adopted | Median Δ tok | Median Δ billed | Median Δ wall | Correct |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| plain | `nan/glm5.3-flash` | 4 | 23 | 23/23 | **−31.8%** | −15.2% | **−21.7%** (p=0.011) | 86/92 vs 86/92 |
| guided | `nan/glm5.3-flash` | 4 | 23 | 23/23 | −32.5% | −6.5% | −25.2% | 88/92 |
| plain | `nan/deepseek-v4-flash` | 2 | 15 | 15/15 | **−30.4%** | **−41.3%** | −5.4% | 29/30 vs 28/30 |

Per suite on the plain glm run (median total tokens, okf-god vs standard):
fact-qa −48%, multi-hop −47%, in-force −47%, hostile −26%, negative-control
−3%, procedural +4%; wall clock −42%, −33%, −41%, −1%, −1%, +4% in the same
order. Accuracy is level overall; the only suite where okf-god is clearly
behind is `hostile` (18/24 vs 19/24), the paraphrase suite, where a token-match
search has the least to work with.

Read honestly:

- **Adoption is the whole story.** The run before the hints
  (`bench/results/realistic-1`) measured **0 okf calls in 51 runs**, and its
  arm was +22% tokens for no behaviour at all. With the hints the same fixture
  adopts in every run and the vector flips; nothing about the retrieval changed
  in between except `find` and the two notes.
- **Billed tokens are the fairer figure and the less flattering one.** Raw
  `Total tok` charges a cached prefix re-read at par, so it favours the arm with
  more, shorter turns; `Billed tok` weighs `cacheRead` at a tenth. okf-god is
  clearly better on billed tokens against deepseek (−41%) and only −15% against
  glm on paired medians, while on renamed unit-free tasks (`procedural`) the two
  arms tie.
- **Guided and plain land in the same place** (all adopted, similar tokens), so
  what the hints bought was the decision, not the mechanics: capability was
  never the gap.
- One run per cell is noise at this N. The per-task spread is 5–80k tokens for
  the same question, so quote the paired medians, not the arm × suite means.

### Manifest

Every dry-run and live run, both flavours, writes `manifest.json` beside
`tasks.json`: one entry per task, in `tasks.json` order, with `id`, `suite`
copied from the task and `gold`:

```json
{
  "tasks": [
    {
      "id": "fact-qa-mike-canyon-retries",
      "suite": "fact-qa",
      "gold": {
        "file": "docs/mike-canyon.md",
        "headingPath": ["Mike Canyon", "Operating history", "Observation"],
        "startLine": 14,
        "endLine": 19,
        "chars": 811
      }
    },
    { "id": "negative-control-typed-golf-dock-neg", "suite": "negative-control", "gold": null }
  ]
}
```

- `file` is fixture-relative (`docs/x.md`, `typed/x.md`) and resolves under
  `plan.json`'s `fixture.dir`.
- `headingPath` opens with the file's first heading and follows the chain of
  nearest-above headings of strictly lower level down to the gold heading: an H3
  gold on `L` gives `[title, section, h3]`; the `# Facts` section on `S` and in
  `typed/` gives `[title, "Facts"]`.
- `startLine` is the gold heading's 1-based line over the whole file,
  frontmatter included; `endLine` is the line before the next heading of level
  ≤ the gold heading's, or `lines.length` at EOF. `chars` is the length of
  `lines.slice(startLine - 1, endLine).join("\n")`.

The gold sentence is located in the file as written on disk, never from
generator bookkeeping. `gold` is `null` only for `negative-control`. A task that
resolves to no record or to more than one, or whose gold sentence is not found
exactly once in its expected file, fails the run before any plan, task or
manifest file is written. `chars` is the source of `Needed tok` in the
reading-efficiency metric (#4): `Math.floor(chars / 4)`, see below.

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

- **Content tok**: chars/4 of the text of every document read the model
  received during the invocation (the measured prompt under `--warm`): a `read`
  result, or an `okf` result whose call had `operation: "read"`. Each arm
  normally reads documents with its own tool, so both count. Captures recorded
  before `okf` replaced the three lookup tools named their reads `okf_read`;
  those results still count. An `okf` read result is its summary header lines,
  its links line and the file's body without its frontmatter block, cut at
  20,000 characters; a `read` result is the requested lines joined with
  newlines, frontmatter included, plus a truncation notice when the tool cut
  the file. Neither carries line numbers. Document content fetched through
  `bash` or another tool (`cat`, `sed`, …) is not counted: it is visible only
  in that tool's entry of the raw `tools` breakdown. `okf`'s search and list
  results count as tool calls only.
- **Needed tok**: the `manifest.json` entry's `gold.chars / 4` for the task,
  the gold section a correct answer must read. `—` for `negative-control`,
  whose gold is `null`, and for every task when the file is absent or
  unparseable (one stderr line, then the run continues; see Manifest above).
  The runner writes the file and reads it back once per dry or live run.
- **Efficiency**: needed / content. Below 1 can mean the arm read more than the
  gold section, or only that the result carried its header and links line
  (`okf { operation: "read" }`) or the file's frontmatter (`read`); above 1,
  that it read less. `—` when an invocation returned no document read (a
  document read through `bash` does not count) or when needed tokens are
  unavailable; the column averages only the invocations that have a value.
- **Calls/run**: every tool result the invocation produced, all tools. The
  per-tool breakdown (`calls`, `chars`, `tokens`) is in the raw records'
  `tools` field, sorted by tool name and keyed by tool name alone (every `okf`
  result in one entry); `readCalls` counts the document reads, so an `okf` read
  is in both and an `okf` search only in `tools`.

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

Fixtures and tasks derive everything from `(size, docs, seed)`: the PRNG shuffles the
slug pool once, and every structural choice (statuses, tags, metrics, values,
chain membership, link placement) is index arithmetic over that order; the large
documents draw their prose from a second seeded stream. No `Date.now`, no
`Math.random`, no filesystem-order dependence. `(metric, entity)` question keys
are globally unique per fixture, so every fact-qa gold has exactly one correct
value, and chain golds live only in C.
