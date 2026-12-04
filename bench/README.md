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
| `usage.ts` | `parseEventStream`, `PiRunStats`, `emptyStats` | Parse pi `--mode json` stdout JSONL into per-run token totals. |
| `manifest.ts` | `buildManifest`, `Manifest`, `GoldSection` | The gold section per task (file, heading path, 1-based line range, chars), located in the generated files as written on disk; the runner writes it as `manifest.json` beside `tasks.json`. |

### Suites

- `fact-qa`, `multi-hop`: the default plan (`--tasks` unset).
- `typed-multihop`, `in-force`, `negative-control`: opt-in via `--tasks`. They are generated into a second bundle root, `typed/`, listed beside `docs/` in the workspace `.pi/okf.json`, so `docs/` and its invariants stay untouched. The gold of every negative-control task is the literal `not stated`.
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
manifest file is written. `chars` is the needed-tokens denominator the
reading-efficiency metric (#4) divides by.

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

## Determinism

Fixtures and tasks derive everything from `(size, docs, seed)`: the PRNG shuffles the
slug pool once, and every structural choice (statuses, tags, metrics, values,
chain membership, link placement) is index arithmetic over that order; the large
documents draw their prose from a second seeded stream. No `Date.now`, no
`Math.random`, no filesystem-order dependence. `(metric, entity)` question keys
are globally unique per fixture, so every fact-qa gold has exactly one correct
value, and chain golds live only in C.
