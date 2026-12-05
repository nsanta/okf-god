## [Unreleased]

### Added

- `okf_map` (deferred): the whole bundle in one budgeted page. One optional parameter, `maxTokens` (default 1,500; a token is 4 characters, so 6,000 characters; a value that is not a finite number > 0 falls back to the default, by the rule `resolveCap` applies), bounds the whole text. The page is a header (`OKF map — N concepts, S shown (budget T tokens):`), one line per concept — `kind/name · status · trust`, an `okf_read` path, then ` · used N time[s] this session` only for a concept this session used — ranked by the number of usage events on its path this session (every source, a resumed session's restored events included), then link degree, then trust tier, then kind, name and path in code-unit order (status printed, never ranked; a deprecated concept is listed, not demoted); then, with what remains of the budget, the heading outline of the top entries in rank order — the lines `okf_read`'s `view: "outline"` prints, indented, at most 5 per entry then `… and N more sections` — whole blocks only; and when the budget left anything out, a last `truncated` line naming what (`N of M concepts omitted`, or `all M concept[s] shown; outlines omitted for the last K entries`) and the call that gets more. Coverage comes first: nothing is outlined while a concept is unnamed. `details` is `{ concepts, shown, omitted, truncated }`; no usage is recorded and no ledger number appears. The ranking, budgeting and rendering live in the pure `src/map.ts` (`mapBundle`, `rankForMap`), which also takes over the line formatters the tools share (`describeEntry`, `sectionLine`, `capped`); the catalog, the graph (a failed build degrades to degree 0 with a warning) and the section indexes are requested only inside `execute`, an index only for a shown entry whose outline the remainder could hold. The declared set and its 2,415-character pin are unchanged; six tools are now deferred.
- Token ledger (`src/usage.ts`): every documentation read books `tokensReturned` — an estimate, characters ÷ 4, of the complete text `okf_read` returned — against `counterfactual`, the whole file as it sits on disk, from the one read the reader already makes; a native `read` and a bash-matched file are whole-file reads with `saved = 0`, measured by the length the catalog scan now records per entry. A file's counterfactual is credited once per session (by the first call that surfaces it), at most 8 files per call, and a read of unknown length books nothing. `/okf-usage` and the usage popup show `saved X / Y tokens (Z%)` when a read is booked; the numbers ride the `okf-god:usage` session entries, survive a resume, and never enter a tool result.
- Benchmark: `--docs S|L` selects the fixture's document flavour (default `S`, unchanged); `--docs L` writes 6,000–30,000-character concept documents with the gold fact in an H3 whose titles do not reveal it, and every dry-run and live run writes `manifest.json` — the gold section per task (file, heading path, line range, chars) — beside `tasks.json`.
- Benchmark: `summary.md` gains `Content tok`, `Needed tok`, `Efficiency` and `Calls/run` columns in both tables — chars/4 of the `okf_read` and `read` results the model received, of the gold section in `manifest.json`, their ratio, and every tool result per invocation — and every `raw.jsonl` / `raw.csv` record gains the same figures (`contentTokens`, `neededTokens`, `readingEfficiency`, `toolCalls`, `readCalls`, a per-tool `tools` breakdown, `warm`). A new `--warm` flag runs a fixed warm-up prompt in the same session before every measured prompt (cache-warm regime, recorded in `plan.json`, the raw records and the summary); the default stays cache-cold.
- `okf_read` views over a lazy section index (`src/sections.ts`, `SectionIndexCache` in `src/reader.ts`): `view: "outline"` returns the summary and `Links:` header (that line follows the `links` switch) plus one line per heading section (label, file lines, chars, lead; capped at 100 lines); `view: "section"` (or `section` alone) returns one section's slice — a heading path such as `Usage > Options`, or a heading text unique in the document — and a miss returns the outline with the candidates. Markdown is split at ATX headings with a stack walk (an H3 belongs to its H2; a `(preamble)` section before the first heading; same-text siblings get `#2`), OKF-HTML at its `h1`–`h6`; line numbers are file lines, so they match pi's `read`. The index is built per entry from one read, only when a view asks for it, keyed by `{mtimeMs, size}`, and dropped by `/okf-reload`; sections never enter the catalog, the link graph or the vocabulary. Each view is booked in the token ledger as the full view is, the text it returns against the whole file. With `view` unset the output was the full view's until `auto` became the default (see Changed).
- `okf_read` `view: "skeleton"`: the summary and `Links:` header, then the document's skeleton — headings as written, the first sentence of each paragraph (inline markdown kept), the head of each list (a nested list opens, a loose list stays one list), `lang: first line` per fenced code block (`code` when the fence names no language), table header rows — and nothing else: no later sentence or item, code body, quote body, separator row or continuation line (`skeletonLines` in `src/sections.ts`, pure). An OKF-HTML entry gets the heading and paragraph rules only over its readable text; lists and code are unmarked there (a v1 limit).
- `okf_read` `maxTokens`: a budget in tokens, counted as characters ÷ 4, resolved with `maxChars` into one cap per call — a valid `maxChars` gives its floor, a valid `maxTokens` its tokens × 4, the smaller when both are valid, an invalid value is ignored — defaulting to the view's: 6,000 characters for `auto`, 12,000 for `section`, 20,000 for `full`, `outline` and `skeleton` (`resolveCap` in `src/reader.ts`). The full view hands the cap to the reader as `maxChars`, so it stays byte-identical for every call that passes no `maxTokens`.
- `okf_read` cut reports: every view but `full` keeps whole lines within the cap and, when it left text out, ends with a report after a blank line — `[... N characters left out after L<n>. Each line below is a section left out; ask for it with okf_read { section: "<label>" }:]`, one line per section left out (`label · L<first>-<last> · chars`, the one the cut falls in marked `shown to L<n>`; at most 100 lines, then `… and N more sections`), then `For the whole document, call okf_read with view: "full".`. `outline` and `skeleton` report the lines they dropped and the sections those sit in; a `section` slice cut by the cap ends with `[... <left> of <total> characters of this section are left after L<k>. Call again with a larger maxTokens or maxChars, or with view: "full".]`; a heading-less document cut by `auto` gets the short form without sections. `details.truncated` is true on every cut.
- Declared size: with `maxTokens`, the `auto` and `skeleton` literals and three descriptions rewritten to stay true, `okf_read` measures 923 → 1,264 chars (+341: the parameter 120, the literals 70, the `view` description 89, `maxChars` 44, the tool 18); the three declared tools measure 2,074 → 2,415 chars (≈519 → ≈604 tokens; 1,822 → 2,415 across this and `okf_search`'s `scope`) per request, `okf_search` and `okf_list` unchanged by this change. Pinned by a test.
- Declared size: `okf_read` grows by exactly its two new parameters (374 chars); the three declared tools measure 1,448 → 1,822 chars (≈362 → ≈456 tokens) per request, `okf_search` and `okf_list` unchanged. Pinned by a test.
- `okf_search` gains an optional `scope` parameter (`frontmatter`, the default, or `body`). With `scope: "body"` every entry the tool ranks has its best section added to its score — per query token a section's heading path ×2 and its first sentence ×1, the maximum over its sections rather than a sum — and its line names that section, `doc/usage-guide · stable · unverified › Usage > Options · L9-11 · score 3.0`, a heading path `okf_read` takes as `section`; the header notes `(scope: body)`. The sections come from the lazy section index: one read per pool entry on the first body search of a session, then one stat each, never at scan time and never with the default scope, whose output and scores are unchanged; `details` is unchanged and no usage is recorded. Declared size: the parameter costs 252 chars (110 plus its description), so the three declared tools measure 1,822 → 2,074 chars (≈456 → ≈519 tokens) per request. Pinned by a test.

### Changed

- `okf_map` ends a concept line with ` · used N time[s] this session` only for a concept with a usage event this session; a concept the session did not use ends its line at the trust tier, with nothing after it (the tail used to print for every concept, `used 0 times this session` on a fresh session). With the shorter lines the default budget now names all of a 128-concept bundle (about 4,800 characters; about 90 before), and a one-concept bundle whose outline is cut reads `all 1 concept shown` rather than `all 1 concepts shown`.
- `okf_read`'s default view is `auto`: with `view` unset (and no `section`), the result is the summary and `Links:` header, the outline (one line per section, as `view: "outline"` prints it, 100-line cap included), then the body's lines from the preamble's first line (else the first heading's) to the first heading section's last line — nested lines included — within `auto`'s budget, and a report of the sections left out when anything follows the cut. A document without a heading prints no outline and its body as the full view sends it (byte-identical when it fits). `section` alone still means the section view; `view` takes `auto`, `full`, `outline`, `skeleton` and `section` in that order.
- The truncation marker naming the file path (`The full file is at <path> — read it from there for the rest.`) is now printed by `view: "full"` only, byte for byte. The other views end with a report of what was left out and the `okf_read` call that gets it (see Added); `outline` and `section` no longer cut their header with the body — the header sits outside the budget and a section slice longer than the cap ends with the new tail instead of the path marker.
- Prompt cost: `okf_links`, `okf_schema` and `okf_query` are registered `deferred` (declared only when made active with `--tools +name`, the `defaultTools` setting or `tool_search`; callable from codemode; not named in a default session's system prompt; `/okf-links`, `/okf-types` and `/okf-graph` unchanged). The declared set is `okf_search`, `okf_read` and `okf_list`, with shorter descriptions: 1,381 chars (≈350 tokens) per request, down from 4,229 (≈1,060). The sizes are pinned by a test.
- `okf_read` sends a document's body without its frontmatter block: `readResource` (`src/reader.ts`) strips a leading block that parses and returns it as `frontmatter`, the summary header (type, status, trust, staleness, `Replaced by:`, the `sources:` count) is built from that single parse, and `maxChars` and the truncation marker count the stripped body. A file whose block does not parse (none, unclosed, invalid YAML, non-map root) and every OKF-HTML entry are returned as before.
- `okf_read` gains an optional `links` parameter (default `true`): `links: false` omits the `Links:` line and skips the link-graph build; `details` is unchanged. With the parameter the three declared tools measure 1,448 chars (≈362 tokens) per request, and the pin rose by exactly its cost.

### Fixed

- Benchmark: a `typed-multihop` chain could ask for the base metric of its own A concept, so A's `# Facts` stated a third value for the chain's question key before a single hop and the task was ill-posed. Affected chains: `typed-chain-6` and `typed-chain-12` at `--size M`; `typed-chain-6`, `-12`, `-18`, `-24`, `-30`, `-36`, `-42` and `-48` at `--size L`; each now asks for `capacity` instead of `quota`. `--size S` has no such chain and its `typed/` tree is unchanged, while the M and L `typed/` trees change by design: `typed-multihop` results recorded at M and L before this fix were read from an ill-posed suite.

## [0.1.3] - 2026-11-30

### Changed

- Prompt cost: `okf_scaffold` and `okf_check` are registered `deferred` (declared only when activated with `--tools +name`, the `defaultTools` setting, or `tool_search`); every tool description was shortened. The six declared tools cost about 1,060 tokens per request, down from about 1,930, and the sizes are pinned by a test.
- The npm tarball no longer includes `docs/research/` (draft research notes with local paths); the README and architecture links to them now point at GitHub.
- The package description and keywords mention the knowledge graph and ontology; `engines.node >= 20` is declared; the pi devDependency matches the host (1.7.0).

### Fixed

- README: the ArcadeDB smoke script cannot run with `node --experimental-strip-types` from an installed package (Node refuses type stripping under `node_modules`); the documented command now uses the TypeScript loader pi ships.

## [0.1.2] - 2026-11-30

### Fixed

- Packaging: `scripts/` ships with the package, so `scripts/arcadedb-smoke.ts` (referenced by the README) is present after `pi install`; the repository's manual test fixture `docs/testing/` is no longer published.

## [0.1.1] - 2026-11-30

First release on npm, as `pi-okf-god` (never published under `okf-god`). It contains everything below, including the reader fix that carried this version number locally on 2026-11-24.

### Added

- `superseded_by` (§5.4): recorded on entries, surfaced as `Replaced by:` in `okf_read`, and resolvable without a graph build (`replacementFor`).
- Path fields that resolve to concepts are graph edges (§6.4): `superseded_by`, `resource`, `computation`, `executor.resource`, `attester.resource`, `sources[].resource`, each with its predicate; `okf_links` shows predicates and structured `details.edges`.
- Bundle metadata (§8.1): a root `index.md` frontmatter (`okf_version`, `title`, `description`, `license`) is read without indexing the file; `okf_version` gates the v0.2 bundle-root fallback for path fields (§6.2, §12.1).
- Unresolved links are classified as `(broken)` (missing) or `(not a concept)` (exists but not indexed).

- Knowledge graph: edges carry predicates from every carrier: PGM link titles (YAML flow mappings), `token: context` titles for known predicates, HTML `rel` tokens, and `relations:` / `relationships:` frontmatter lists (`LinkEdge.kind`, `kindSource`, `props`).
- Predicate vocabulary (`src/vocabulary.ts`): a closed starter set with descriptions, aliases, declared inverses and IRIs; `dependsOn`, `depends-on` and `depends_on` are one predicate; unknown predicates are kept as written.
- Emergent ontology (`src/ontology.ts`) and the `okf_schema` tool plus `/okf-types` command: concept types, predicates with carriers and observed from → to types, hubs, orphans, section tree.
- Traversal (`src/traverse.ts`) and the `okf_query` tool: predicate-filtered neighborhoods (1–3 hops), shortest chains between two concepts, impact (reverse closure), and the directory tree around a concept. `okf_links` gains a `type` filter and reports the asserting line.
- Typed rendering: `/okf-graph --mermaid` labels typed edges; the ASCII overlay names predicates.
- Benchmark: opt-in suites `typed-multihop`, `in-force` and `negative-control` (`--tasks`), generated in a second bundle root `typed/`; the default plan is unchanged.
- Tests: the native-activity detection tests poll for the recorded event instead of sleeping, which removes a load-dependent flake.

- Declared vocabulary: `type: Edge Type` and `type: Class` schema concepts plus `x-okf-god-prefixes` / `x-okf-god-base` in the root `index.md` extend the starter vocabulary (`loadVocabulary`); declared predicates unlock `token:` titles, HTML `rel` and flat frontmatter keys as carriers.
- Advisory diagnostics (`diagnose`): undeclared predicates, declared `from`/`to` violations, duplicate declarations, unknown inverses; `okf_schema` gains `diagnostics`, `/okf-types --check`.
- `/okf-export`: JSON, typed Mermaid, JSON-LD (inline context, predicates grounded to IRIs), RDF N-Triples and an ArcadeDB SQL script (`src/export.ts`).
- `/okf-sync`: opt-in ArcadeDB projection over HTTP/JSON (`graph.backend` in `.pi/okf.json`; secrets from the environment), replacing the projection on every sync; `scripts/arcadedb-smoke.ts` verifies the round trip against a live server.
- `okf_links` details report `kindSource`.
- `okf_query` takes `from` + `to` for the chains between two concepts instead of a tuple parameter: OpenAI-compatible providers reject JSON-Schema tuple `items` (observed as a 400 from the model API under the real pi host).

- `okf_scaffold`: proposes a new concept from the live bundle (section, slug, type like its neighbours, the bundle's majority format) and renders a Markdown or OKF-HTML skeleton with honest provenance (`status: draft`, `generated.by/at`, no `verified`); writes only on request and never overwrites.
- `okf_check` and `/okf-check`: the gate before a draft enters the bundle (required type, provenance, lifecycle values, links, predicates, name shadowing); advisory, nothing modified.
- Markdown concepts link HTML concepts (mixed bundles are bidirectional) was released in the same change set; `FRONTMATTER_RESERVED_KEYS` is exported for the gate.

### Changed

- The npm package is named `pi-okf-god` (`pi install npm:pi-okf-god`), following the `pi-` prefix of pi packages; it was never published under the old name `okf-god`.
- `okf_scaffold` renders Markdown by default, the canonical OKF format; OKF-HTML only on request. OKF-HTML profile rule 7 and its status (v0.1.2) follow.
- OKF v0.3 §5.3: trust tiers count only verification events at or after `generated.at`; every `verified` entry needs `by` and `at` (§5.2). Tiers can only go down.
- OKF v0.3 §5.4: only `stable` and `draft` are current; any other status is kept as written and marked `(not current)`; `okf_search` gains `current: true`.
- OKF v0.3 §5.5: a `stale_after` that cannot be parsed is treated as not fresh and reported as malformed.
- Link extraction is CommonMark-shaped (§6.1): inline, reference-style (full, collapsed, shortcut) links; `<angle>` destinations and percent-escapes decoded; fenced code, inline code and images hold no links.

### Fixed

- Reader: drop UI-chrome element content (nav, buttons, controls) from the readable text extracted for `.html` OKF-HTML sources.
- Mixed bundles link in both directions: a Markdown concept linking an `.html` concept (`[pi](./pi.html)`) is a graph edge; previously only `.md` targets counted from Markdown sources (OKF-HTML v0.1 rule 6).

## [0.1.0] - 2026-11-24

### Added

- OKF-format knowledge catalog as a pi extension: index skills, docs, and agents (OKF v0.2), with `okf_search`, `okf_read`, `okf_links`, and `okf_list` tools.
- Requirement-based lazy loading: resources load on demand with usage display instead of being preloaded into context.
- Trust and lifecycle surfaced: `type`, `resource`, `status`, `stale_after`, `generated.at`, and derived trust tiers (`unverified` / `machine-confirmed` / `human-reviewed`).
- OKF-HTML v0.1: index `.html` documents alongside markdown, with metadata parsing and UI-chrome-free readable text.
- Link-graph navigation (`okf_links`, both directions) and ASCII link-graph overlay rendered in `/okf-graph`.
- Usage tracking: docs read natively and catalog files touched via bash are surfaced in usage display.
- Permissive conformance (OKF §11): unknown fields, unknown types, missing frontmatter, and broken links are tolerated — never rejected.
