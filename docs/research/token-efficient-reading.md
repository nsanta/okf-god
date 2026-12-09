---
type: Research
title: Token-efficient document reading for okf-god — what to borrow from gortex
description: Where okf-god's documentation-reading tokens go today, which token-efficiency mechanisms of the gortex code-intelligence engine transfer to markdown and HTML, the section model and tool changes they imply, expected savings, and how to measure them.
tags: [research, tokens, reading, sections, outline, bench, gortex, markdown, okf-html]
status: draft
generated: { by: "pi/glm-5.4", at: "2026-12-03T19:32:00Z" }
---

# Token-efficient document reading for okf-god — what to borrow from gortex

*Research note. Status: **draft**, agent-written, not human-reviewed. Local evidence was gathered on
2026-12-03 against okf-god `main` @ `db45dd8` (0.1.3), gortex `main` @ `dd1b5ef59`
(`v0.64.12-405`), pi 1.7.0's `docs/extensions.md`, the two bench result sets under `bench/results/`,
and three real bundles on this machine. Token counts marked "≈" are the `chars / 4` heuristic
(gortex's documented fallback when tiktoken is unavailable); no tokenizer was run. Upstream sources
are in [§8](#8-sources). The design this builds on is [architecture.md](../architecture.md); the
ontology roadmap it must not disturb is
[knowledge-graph-ontology-layer.md](./knowledge-graph-ontology-layer.md).*

## 0. Summary

- **Today a documentation read costs the whole file, wrapped.** `okf_read` returns a five-to-seven
  line header, a links line, the raw frontmatter block *and* the body, up to 20,000 characters
  (`DEFAULT_MAX_CHARS`); the truncation marker then sends the model to pi's `read` for the rest,
  which re-reads the file. Nothing below the file is addressable: markdown headings are not
  indexed (HTML headings are), `okf_search` is frontmatter-only, and every model call re-sends
  whatever was returned.
- **The bench already shows okf-god costing more than plain pi**: +10,032 tokens on
  `typed-multihop` (19,847 vs 9,815), +2,626 on `in-force`, +4,017 on `negative-control`, at equal
  accuracy. Decomposition (§1.2): most of the gap is the **six eager tool declarations**
  (≈1.2k tokens) re-paid on every cache-cold call; the rest is one extra round trip. The S fixture
  cannot show reading efficiency at all: its concept bodies average **270 characters (≈68 tokens)**,
  smaller than the `okf_read` wrapper around them.
- **Real bundles are the opposite regime.** yolp `docs/`: 128 files, 1.59 M characters (≈396k
  tokens), median doc 8.7k characters (≈2.2k tokens), p90 26k. The **heading outline is 2.7% of the
  body**, the median section 827 characters (≈207 tokens), and the median doc is **9.9× its median
  section**. Reading a section instead of a file is a ~10× cut per document, and because every
  later model call re-sends the context, the cut compounds over a multi-hop run.
- **gortex's transferable mechanisms** (§2): address the *symbol*, not the file
  (`get_symbol_source`, "80% fewer tokens than Read"); give a file summary and a repo outline
  before any read; budget every response (`max_tokens`, honest `budget_hit`); degrade fidelity
  (`compress_bodies`, salience skeleton, graded manifest); index **markdown headings and section
  bodies as first-class `KindDoc` nodes with heading-path IDs** and a prose-tuned retrieval channel;
  keep the tool surface small (`core` preset + `defer`, compacted descriptions); and keep a **token
  ledger with explicit honesty rules**. Not transferable or not needed: GCX1 (okf-god already
  emits text lines), edit-without-read (okf-god is read-only), response re-cutting (pi truncates),
  session memory (out of scope).
- **Recommendation.** Four changes first, in this order: **P1** defer three more tools and compact
  the descriptions (small, ≈ −0.8k tokens per request); **P2** stop sending frontmatter twice and
  the wrapper on slices (small); **P3** a section index for markdown and HTML plus
  `okf_read(view: outline | section | skeleton)` with a default budget and an honest cut report
  (medium, ≈ 8–10× per real document); **P4** body-aware `okf_search` that returns section hits so
  fact questions skip the read (medium). Then **P5** a token ledger and **P6** a large-document
  bench regime, because the current fixture cannot prove any of this. Expected: parity or better on
  the S bench, and ≥ 5× fewer document-content tokens on real-shaped docs at equal accuracy — both
  to be measured, not assumed.

## 1. Baseline: what reading a document costs today

### 1.1 The read path

| Step | Tool | What the model receives | Fixed cost per call |
| --- | --- | --- | --- |
| Discover | `okf_search` | Ranked entries: `kind/name · status · trust · score — description (≤100 chars)` | — |
| Load | `okf_read` | Header (`# name (kind)`, type/status/trust, resource, generated, replaced-by, staleness, sources count), a `Links:` line (capped names), then **the raw file** (frontmatter block included) or HTML extracted text, truncated at 20,000 chars | ≈ 70–90 tokens header + 40–80 tokens links |
| Rest | pi `read` | The file again from the path named in the truncation marker (2,000 lines / 50 KB cap) | — |
| Six eager declarations | `okf_search`, `okf_read`, `okf_links`, `okf_list`, `okf_schema`, `okf_query` | Declared to the model on **every** request (`okf_scaffold` and `okf_check` are already `exposure: "deferred"`) | ≈ 1,228 tokens (chars/4 over the declaration source) |

Nothing is injected at `session_start`; the `tool_call` / `tool_result` hooks only record usage.
The catalog indexes frontmatter (plus `headings` for OKF-HTML entries only); markdown bodies are
read exactly once per session at graph build, cached by `{mtimeMs, size}`, and then only for link
extraction. `okf_search` scores `tags`, `name`, `title`, `description`, `section` and the HTML
`headings`; a markdown entry's body never influences a search result.

### 1.2 The bench says okf-god costs more — and why

Latest live run (2026-11-30, `zai/glm-5.3-flash`, S fixture, cache-cold via `--no-session`):

| Suite | okf-god tokens | standard tokens | Δ | okf-god calls | standard calls | Δ input per call |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| typed-multihop | 19,847 | 9,815 | **+10,032** | 6.2 | 5.0 | 3,066 − 1,883 = **+1,183** |
| negative-control | 13,720 | 9,703 | +4,017 | 4.5 | 5.2 | +1,172 |
| in-force | 9,189 | 6,563 | +2,626 | 3.2 | 3.5 | +884 |

The per-call delta matches the six eager declarations (≈1.2k tokens). Over 6.2 cache-cold calls
that is ≈ 7.4k tokens; the remaining ≈ 2.6k is the extra round trip and the per-read wrapper. The
October run (fact-qa +1,886, multi-hop +4,291) has the same shape. Accuracy was 1.000 on both arms
in every suite, so the gap buys nothing today.

### 1.3 The fixture is not the real regime

| Corpus | Files | Total chars | Median file | p90 | Max | With `description` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| S fixture concept docs (bench workspace) | 48 | ≈13k bodies | 270 (body) | — | 3,384 | all |
| yolp `docs/` (markdown) | 128 | 1,585,879 | 9,063 | 26,448 | 104,534 | 113 / 128 |
| pi-elephant-goldfish `docs/` (OKF-HTML) | 4 | 120,540 | 30,826 | 40,569 | 40,569 | 0 / 4 |
| okf-god `docs/` (markdown) | 5 | 116,145 | 22,862 | 40,103 | 40,103 | 4 / 5 |
| auto-ontology `nvidia-ontology-query` skill | 5 | 33,911 | 7,062 | 11,974 | 11,974 | 1 / 5 |

In the fixture, a concept's body (≈68 tokens) is smaller than the `okf_read` wrapper around it and
smaller than one declaration of `okf_query`. Lazy loading has nothing to save there; the only
levers the fixture can reward are **fewer declared tools** and **fewer calls**. Every reading-
efficiency change needs a new regime (§5).

### 1.4 Structural facts that make sections the unit

Measured on yolp `docs/` (128 markdown files, 1,269 headings):

| Measure | Value | Consequence |
| --- | --- | --- |
| Headings per doc | median 8, p90 20; 0 docs without headings | an outline is always available |
| Outline size (heading lines only) | 42,245 chars ≈ 10.5k tokens = **2.7% of bodies** | an outline costs ~37× less than the body |
| Section size (heading to next heading) | median 827, p75 1,495, p90 2,658 chars | a section is ≈ 200–660 tokens |
| Doc / median-section ratio | median **9.9×** (p25 5.2×, p75 15.7×) | reading the right section ≈ 10× cheaper |
| Doc / largest-section ratio | median 3.4× | even the worst section choice saves 3× |
| Frontmatter share | 2.5%; mean 310 chars ≈ 77 tokens per doc | sent twice by `okf_read` today |
| First paragraph after frontmatter | 0.4% of bodies | cheap lead, but often just the H1 — use the first *prose* sentence |

OKF-HTML docs are 22–31k characters each with 10–12 headings and 4–15 `id` attributes and no
`<section>` elements; the headings are already in the catalog (`htmlmeta.ts`), so an HTML outline is
nearly free and section slicing can anchor on heading text or `id`.

## 2. gortex: the mechanisms and what transfers

gortex is a code-intelligence engine (Go, tree-sitter, SQLite graph, MCP) whose headline is "up to
50× fewer tokens per response": its benchmark reports 3–50× fewer tokens than ripgrep-plus-read at
`recall@2k = 1.00` versus 0.00 for whole-file reads, because "the file the agent actually wants
doesn't fit in 2k tokens when read whole" — the same observation as §1.4. The transferable ideas,
each with its okf-god analogue:

| # | gortex mechanism | What it does there | Transfers? | okf-god analogue |
| --- | --- | --- | --- | --- |
| G1 | `get_symbol_source` | Returns one function or class, not the file; "80% fewer tokens than Read"; `tokens_saved` per call | **Yes — the core idea** | `okf_read(view: "section")`: one heading-delimited slice |
| G2 | `get_file_summary`, `get_repo_outline`, `plan_turn` | Symbols and imports of a file; narrative repo overview; a ~200-token router | **Yes** | `okf_read(view: "outline")` (headings, line ranges, sizes, leads); optional budgeted bundle map |
| G3 | Budgeted responses: `max_bytes` / `max_tokens` on every tool, `token_budget` on `explore` (default 9,000) and `walk_graph`, with `budget_hit` / `stopped_at_depth` | Hard cap per response, truncation "reported honestly" | **Yes** | `okf_read(max_tokens)` with a default far below 20k chars and a cut report listing what is missing |
| G4 | Fidelity tiers: `compress_bodies`, `max_lines` "salience-truncates to a control-flow skeleton", `fidelity: "graded"` skeletonizes interchangeable families to one representative | Degrade detail before dropping content | **Yes** | `view: "skeleton"`: headings, first sentence per paragraph, list heads, code blocks as language + first line, table header rows; near-identical sections collapsed to one |
| G5 | Markdown as a first-class corpus: two extractor passes — headings (`file::h<level>:<text>`), code blocks and link edges, then `KindDoc` **prose-section nodes** per heading-delimited region with breadcrumb names, syntax-stripped bodies and **IDs from the heading path, never line numbers**; `search_symbols corpus: "docs"` with a prose weight profile | Sections are searchable, stably identified across edits | **Yes — the data model** | A section index beside the catalog: `{path, headingPath[], level, startLine, endLine, chars, lead}`; `okf_search(scope: "body")` |
| G6 | Tool surface diet: a `core` preset (~34 of ~180 tools) in `defer` mode behind `tools_search`; a 21-name compact facade with `operation` parameters; "parameter descriptions are compacted" in the `agent` preset | Less schema on every request | **Yes** | `exposure: "deferred"` for `okf_links`, `okf_schema`, `okf_query`; shorter descriptions; optionally one `okf` facade |
| G7 | Token ledger: per call `tokens_returned` vs the whole files the response stands in for; **once per session per file**, **at most 8 files credited per call**, never echoed in the response (it "would burn tokens on every reply"); `efficiency_ratio` and a dashboard | Proves the saving without inflating it | **Yes** | Extend `src/usage.ts` (already records reads via `okf_read`, pi `read` and bash) with returned and counterfactual tokens |
| G8 | GCX1 wire format: tab-delimited, tokenizer-aware, −27% vs JSON | Cheaper structured output | **No** | `okf_read` already emits text lines; `details` is UI-only. The real duplication is frontmatter sent twice (P2) |
| G9 | Response re-cutting (`ctx_grep`, `ctx_slice`, `ctx_peek`, buffered ring) | Re-slice a large response without re-querying | **No** | pi truncates tool output; a section index makes re-cutting unnecessary |
| G10 | Edit without read (`edit_symbol`, `edit_file`, `base_sha` pipelining) | No read before edit | **No** | okf-god is read-only for docs |
| G11 | Cache friendliness: no time-of-day in the system prompt, stable prefixes, `if_none_match` → `not_modified` | Cache hits | **Partly** | Keep declarations and headers byte-stable; report a cache-warm bench arm, since real sessions are cache-warm |
| G12 | Session memory (`distill_session`, `surface_memories`) | Avoid re-deriving | **Later** | Usage tracking already knows what was read; a "what you already loaded" digest is a separate note |

Two gortex habits are worth copying verbatim: every response-shaping budget reports **what it
cut**, and the ledger's failure mode must be "looks worse than it is", never "invented savings".

## 3. The section model for markdown and HTML

Borrowed from gortex's prose extractor, adapted to OKF:

- **Markdown.** A heading opens a section that runs until the next heading of equal or shallower
  level (a stack walk, not a flat split — an H3 belongs to its H2). Text before the first heading
  forms a synthetic preamble section so leading prose is not lost. Each section records
  `{path, headingPath (root-first), level, startLine, endLine, chars, lead, flags}` where `lead`
  is the first prose sentence with inline markdown stripped and `flags` notes code blocks, tables
  and images. **Identity is the heading path**, so an edit above a section does not change its ID;
  line ranges are recomputed when the file's `{mtimeMs, size}` changes.
- **HTML (OKF-HTML v0.1).** Same model over the text `reader.ts` already extracts: headings are
  block boundaries there, so sections are heading-delimited in the extracted text; `id`
  attributes and heading text both serve as anchors. Entities stay as written (v0.1 contract).
- **Where it is built.** Either at scan time (cheap: headings plus a sentence per section) or at
  graph build, where every body is already read once per session and cached. Scan time is
  preferable: it makes `okf_search` body-aware without a graph build. Memory only — the largest
  real bundle here is 128 files (≈1,300 sections); no store is needed, consistent with the
  knowledge-graph note's "no graph database by default".
- **Sections are not concepts.** They carry no frontmatter and do not enter the catalog, the link
  graph or the typed-edge vocabulary; the index is keyed by concept path and lives beside the
  catalog. This keeps OKF §11 permissiveness and the ontology roadmap untouched.
- **Addressing in `okf_read`.** A section is addressed by heading path (`"Usage" > "Limits"`), by
  heading text when unique, or by an explicit line range. Line numbers are accepted but never
  stored as identity.

## 4. Proposed changes

Ordered by payoff over effort. Effort: S = under a day, M = a few days. Expected effects are
estimates from §1 and must be confirmed by §5.

### P1 — Tool surface diet (S)

Defer `okf_links`, `okf_schema` and `okf_query` (`exposure: "deferred"`, pi's built-in
`tool_search` finds them; `promptSnippet` keeps one line each in the system prompt), and shorten
the three remaining descriptions to what changes a decision. Keep `okf_search`, `okf_read`,
`okf_list` eager. Expected: ≈ −800 tokens per request (≈ −5k per cache-cold bench run of 6 calls;
in cache-warm sessions a smaller cache write and a shorter prefix). Precedent: G6.

### P2 — Stop paying for the wrapper (S)

`okf_read` strips the raw frontmatter block from the body it returns (the header already carries
type, status, trust, resource, generated, replaced-by, staleness and sources), emits the header
only in the default view, and moves the `Links:` line behind `links: true` (or into `okf_links`,
which is where the graph-minded user goes anyway). Expected: ≈ −80 to −150 tokens per read; on the
S fixture that halves the cost of a read. Precedent: G8's lesson (don't send the same fact twice).

### P3 — Section index and `okf_read(view: outline | section | skeleton)` (M)

```
okf_read parameters (proposed)
  path | name            as today
  view                  "auto" (default) | "outline" | "section" | "skeleton" | "full"
  section               heading path, unique heading text, or { fromLine, toLine }
  maxTokens             response budget; default 1,500 for auto, 3,000 for section
  links                 boolean, default false
auto view: frontmatter header + outline (headings with line ranges and sizes) + the preamble
           and the first section, then a cut report naming the sections not included.
outline:   header + headings only (≈ 2.7% of the body + leads).
section:   the slice only, no header, with its heading path as the first line.
skeleton:  headings + first sentence per paragraph + list heads + code blocks as
           "lang: first line" + table header rows.
full:      today's behaviour, for the rare case that needs it.
```

Expected on real docs: whole-file ≈ 2.2k tokens → outline + section ≈ 60 + 210 ≈ 0.3k (**≈ 8×**);
the median doc is 9.9× its median section, so ≈ 10× is the central estimate. Because each later
model call re-sends the context, a three-hop question read as sections saves on every later call,
not once. Risks and guards: §6. Precedent: G1, G2, G3, G4, G5.

### P4 — Body-aware `okf_search` (M)

Index markdown headings and section leads (P3's index) and let `okf_search` return **section
hits** — `path › heading path · lines · lead` — ranked with the existing weights plus a body
weight, behind `scope: "body"` or on by default when the frontmatter score is weak. A fact
question is then answered from the search result or from one section read, which removes one to
two calls per question. HTML entries already contribute `headings`; this gives markdown parity.
Precedent: G5's prose retrieval channel; G2's `plan_turn`.

### P5 — Token ledger (S)

Extend `src/usage.ts`: for every `okf_read` record `tokensReturned` (chars/4 of the content
returned) and `counterfactual` (chars/4 of the whole file); for pi `read` of a cataloged doc,
already detected by the `tool_call` hook, record it as a whole-file read with `saved = 0`. Credit
a file's counterfactual **once per session** and cap credits per call (gortex: 8 files); never
echo the numbers in a response. Show `efficiency_ratio` in the usage popup and `okf_list`'s
details. Precedent: G7.

### P6 — Bench: a large-document regime and a reading-efficiency metric (M)

- **L-doc regime.** Generate concept docs with real shape: 8–20 headings, 6–30k characters, facts
  placed in H3 sections under unrelated H2s, near-identical sibling sections, tables and code
  blocks; keep the typed suites' semantics. Sizes S (today), M, L stay; add "S-docs, L-body".
- **Metrics.** Per run: tokens, calls, **document-content tokens returned** (sum of read bodies),
  **needed tokens** (chars/4 of the gold section), `readingEfficiency = needed / returned`, and
  accuracy. Report the two arms' deltas as today.
- **Regimes.** Keep cache-cold (`--no-session`) and add a cache-warm arm (a session with a
  leading warm-up call) because fixed costs are ten times cheaper when cached and real sessions
  are warm.
- **Targets.** Parity or better on S cache-cold after P1–P2; ≥ 5× fewer content tokens on L at
  equal accuracy after P3–P4; the ledger's session ratio consistent with the bench.

### P7 — Budgeted bundle map (M, optional)

gortex's `get_repo_outline` and aider-style repo maps answer "what is in this bundle" in one
budgeted page: every concept's one-line description plus its heading outline, ranked by usage
(`usage.ts` already knows what the session read), link degree and trust, packed under
`maxTokens`. For yolp the full outline of all docs is ≈ 10.5k tokens; a 1,500-token map covers
the top ~15% by rank. Only if `okf_schema` / `okf_list` prove insufficient in practice.

### P8 — One `okf` facade (M, optional)

gortex's compact surface collapses ~180 tools into 21 names with `operation` parameters. If P1
leaves the prefix still heavy, collapse `okf_search` / `okf_read` / `okf_list` into one `okf`
tool with `operation: search | read | outline | list`. Defer until measured: a facade costs a
parameter on every call and hides the verb from the model's first glance.

## 5. Measurement plan

| Question | Method | Pass when |
| --- | --- | --- |
| Does P1 lower the fixed cost? | Bench S, cache-cold, before/after; check `Δ input per call` | per-call delta vs standard ≤ 400 tokens |
| Does P2 help where docs are tiny? | Bench S fact-qa | content + wrapper per read ≤ 1.3× body |
| Does P3 cut real reads? | Bench L regime, typed-multihop | content tokens returned ≤ 1/5 of the standard arm, accuracy 1.000 |
| Does P4 remove calls? | Bench L regime, fact-qa | calls per run ≤ standard |
| Do the ledger and the bench agree? | Same tasks through pi with the ledger on | session `efficiency_ratio` within ±20% of the bench ratio |
| Did anything regress? | Full vitest, `/okf-types --check`, negative-control suite | all green; negative-control still answers `not stated` |

Pitfalls: a cache-cold bench overstates fixed costs and understates context growth — report both
regimes; place fixture facts where a section read must choose between near-identical headings, or
the suite measures only outline size; keep gold sizes small enough that "needed" tokens are a
fair denominator.

## 6. Risks, limits, non-goals

- **Accuracy is the constraint.** A section read can miss the answer that a whole-file read would
  have contained. Guards: the default `auto` view always includes the outline and names every
  section it cut; `view: "full"` stays one call away; the negative-control and multi-hop suites
  must stay at 1.000 before any truncation default is lowered further.
- **Over-truncation costs calls.** A budget that is too tight turns one read into three; the
  bench's `calls per run` is the guard, and the defaults in P3 are starting points.
- **Headingless or flat documents.** No yolp doc lacks headings, but a bundle can. Fall back to
  paragraph windows of bounded size and say so in the outline line.
- **Heading text is not identity across duplicates.** Two H2s with the same text in one file get
  an ordinal suffix in their path (`Usage`, `Usage#2`), as gortex's breadcrumb implies.
- **HTML without `id`s.** Anchor on heading text in the extracted text; OKF-HTML v0.1 keeps
  entities undecoded, so anchors match the written form.
- **Not in scope.** Embeddings or semantic search (gortex ships them optionally; the keyword
  ranker plus leads comes first), HTML entity decoding, editing, cross-bundle section graphs,
  and anything that changes the OKF conformance rules or the typed-edge vocabulary.

## 7. Decisions

| # | Decision | Options | Lean |
| --- | --- | --- | --- |
| D1 | Which tools stay eager | (a) search, read, list; (b) search, read only; (c) all six | (a): `okf_list` is 74 tokens and the cheapest orientation |
| D2 | Default `okf_read` budget | 1,000 / 1,500 / 3,000 tokens; or chars as today | 1,500 tokens for `auto`, measured on L |
| D3 | Where the section index is built | scan time vs graph build | scan time, so search is body-aware without a graph build |
| D4 | Body hits in `okf_search` | opt-in `scope` vs default on | default on when the frontmatter score is weak; opt-in otherwise |
| D5 | Sequence | P1–P2 then P3–P4, or P6 first | P1–P2 land in a day and pay on the current bench; P6 in the same PR as P3 so the gain is measurable when it lands |

## 8. Sources

gortex, read locally on 2026-12-03 (`~/projects/gortex`, `main` @ `dd1b5ef59`, `v0.64.12-405`):

- `README.md` (headline claims, feature list, scale table, token savings dashboard).
- `docs/mcp.md`: "Compact MCP surface", "Tool discovery (lazy mode)", "Restricting the tool surface
  (presets)", "Coding workflow" (`get_symbol_source`), "Agent-optimized (token efficiency)"
  (`explore`, `smart_context`), "Response re-cutting", `get_file_summary`, `get_repo_outline`,
  `plan_turn`, `walk_graph`, `context_closure`.
- `docs/savings.md` (per-call and session accounting; the once-per-session and 8-file caps; the
  decision not to echo savings in responses; tiktoken with `chars/4` fallback).
- `docs/wire-format.md` (GCX1 goals and −27% result), `docs/semantic-search.md` ("Prose corpus").
- `BENCHMARK.md` §2 (token efficiency vs ripgrep+read) and `bench/token-efficiency/README.md`
  (the three pipelines, recall@k by token budget, curation rules).
- `internal/parser/languages/markdown.go` and `markdown_prose.go` (heading and code-block nodes,
  link edges, `KindDoc` prose sections with heading-path IDs, the synthetic preamble).
- `AGENTS.md` (the mandatory graph-tools-over-reads workflow).

pi 1.7.0: `docs/extensions.md`, "Tool Exposure" (`direct`, `model-only`, `codemode`, `deferred`,
`hidden`; `tool_search`; `prepareLoadout`; `defaultActive`) and the `promptSnippet` /
`promptGuidelines` rules.

okf-god, read locally: `src/index.ts` (tool declarations, `okf_read`, `linksSection`,
`textResult`, the `tool_call` / `tool_result` usage hooks), `src/reader.ts` (`DEFAULT_MAX_CHARS`,
truncation marker, HTML-to-text), `src/search.ts` (field weights, HTML `headings` only),
`src/catalog.ts` (`CatalogEntry`), `src/usage.ts`, `bench/README.md`, `bench/lib/fixtures.ts`,
`bench/results/2026-11-30T02-45-45-114Z/summary.md` and `raw.jsonl`,
`bench/results/full-rep3/summary.md`.

Measurements (scripts run ad hoc on 2026-12-03, `chars / 4` throughout): declaration sizes as the
source text of each `registerTool` block up to `execute`; per-call deltas from `raw.jsonl`
(`inputTokens / modelCalls`); corpus and section statistics over the S bench workspace,
`~/projects/yolp/docs`, `~/projects/pi-elephant-goldfish/docs`, this repo's `docs/` and the
auto-ontology query skill.

Related in this repo:

- [architecture.md](../architecture.md) — current design.
- [knowledge-graph-ontology-layer.md](./knowledge-graph-ontology-layer.md) — the typed graph and
  ontology roadmap; sections are deliberately kept out of it.
- [auto-ontology-assessment.md](./auto-ontology-assessment.md) — the other "ontology" tool
  assessed this week; its `retrieve` tool is a further precedent for outline-first reading.
