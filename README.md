# okf-god

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that indexes skills, docs, and
agents written in the **Open Knowledge Format v0.3** (OKF,
[GoogleCloudPlatform/knowledge-catalog](https://github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf)),
loads them on demand (requirement-based lazy loading), lets the model **navigate the bundle link
graph**, tracks which resources the agent actually used, and displays that usage in the TUI.

- **Frontmatter-only indexing** at scan time; bodies are read strictly on demand.
- **Graph navigation** (OKF §6): markdown links between concepts are directed edges; the model can
  walk outgoing links and backlinks, and you can render the bundle as bounded Mermaid.
- **Knowledge graph and ontology**: edges carry predicates from every carrier (PGM link titles,
  `token:` titles, HTML `rel`, `relations:` lists, OKF path fields); `okf_schema` maps the types,
  predicates, hubs and sections; `okf_query` traverses by predicate, finds chains, measures impact.
- **Declared vocabulary, diagnostics, export**: `type: Edge Type` / `type: Class` schema concepts and
  `x-okf-god-*` keys in the root `index.md` extend the vocabulary; `/okf-types --check` reports undeclared
  predicates and direction violations as advice; `/okf-export` writes JSON, Mermaid, JSON-LD, N-Triples or
  an ArcadeDB SQL script; `/okf-sync` projects the graph into ArcadeDB.
- **OKF v0.3 trust & lifecycle surfaced**: `type`, `resource`, `status`, `stale_after`,
  `generated.at`, and derived trust tiers (`unverified` / `machine-confirmed` / `human-reviewed`).
- **Permissive conformance** (OKF §11): unknown fields, unknown types, missing frontmatter, and
  broken links are tolerated — never rejected.

## Install

The npm package is `pi-okf-god` (pi packages take the `pi-` prefix); the extension is okf-god.

```bash
# from npm (recommended)
pi install npm:pi-okf-god

# or the one-liner from GitHub: pi clones the repo, installs runtime deps, registers the extension
pi install https://github.com/nsanta/okf-god

# for development: clone and load in place (your dependency tree, your edits)
git clone https://github.com/nsanta/okf-god
cd okf-god && npm install
pi install ./okf-god        # or: pi install /absolute/path/to/okf-god
```

`@earendil-works/pi-tui`, `typebox`, and the other `@earendil-works/*` packages are
supplied by the pi host (declared as peer dependencies) — only `yaml` is vendored.
For development, load a single file directly with `pi --extension ./src/index.ts`.

The default-export factory (`src/index.ts`) receives `ExtensionAPI`; the factory body does **no**
filesystem work — the catalog and link graph build lazily on first use or on `session_start`.

## What gets indexed

| Kind   | Default roots                                                                        | Names from                          |
| ------ | ------------------------------------------------------------------------------------ | ----------------------------------- |
| skill  | `<cwd>/.pi/skills`, `<cwd>/.agents/skills`, `~/.pi/agent/skills`, `~/.agents/skills` | frontmatter `name`, else directory  |
| doc    | `<cwd>/docs`                                                                         | filename slug                       |
| agent  | `<cwd>/.pi/agents`, `~/.pi/agent/agents`, `~/.agents`                                | frontmatter `name`, else filename   |

Skipped everywhere: `node_modules/`, `99-archive/`, hidden directories, and the reserved OKF
filenames `index.md` / `log.md` / `index.html` / `log.html` (§3.1).

**OKF-HTML v0.1**: `.html` documents are indexed alongside `.md` in every root per the
[OKF-HTML v0.1 profile](docs/okf-html.html) — `<title>` plus `okf:` metas supply the metadata,
doc slugs are the filename minus extension, an `.md`/`.html` slug collision keeps both entries
(name-based lookup prefers the `.html` one; exact paths are unambiguous), and skills stay
Markdown (`SKILL.md`). Markdown is the canonical OKF format; OKF-HTML is a per-document exception
and an export target, not the default for new documents.

Override roots per project or user with `.pi/okf.json` (cwd) or `~/.pi/agent/okf.json`:

```json
{
  "skills": ["knowledge/skills"],
  "docs": ["docs"],
  "agents": ["~/my-agents"],
  "exclude": ["drafts"]
}
```

Relative paths resolve against cwd; `~` is expanded; missing roots are skipped silently.

A project's `.pi/okf.json` is committed input: its roots are confined to the project directory
(symlinks included), so a repo cannot point `okf_read`/`okf_search` at files outside it. Root
overrides outside cwd work from the user-level `~/.pi/agent/okf.json`, or when the operator sets
`OKF_ALLOW_OUTSIDE_ROOTS=1`.

## Model tools

| Tool         | Parameters                                        | What it does                                                                                         |
| ------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `okf` | `operation` (`search` \| `read` \| `list`); then, for `search`: `query`, `kind?`, `current?`, `scope?` (`frontmatter` \| `body`); for `read`: `path`/`name?`, `view?` (`auto` (default) \| `full` \| `outline` \| `skeleton` \| `section`), `section?`, `maxChars?`/`maxTokens?` (one budget per view: 20,000 characters for `full`, `outline` and `skeleton`, 6,000 for `auto`, 12,000 for `section`; a token is 4 characters), `links?` (default true); for `list`: `kind?` | The one declared tool: each operation reads only its own parameters. `search`: weighted ranking (tags ×3, name ×2.5, title ×2, description/section ×1), top 8, with trust/status. `scope: "body"` also scores each document's sections (heading path ×2, first sentence ×1; the best section's score is added to the entry's) and names that section on the line, `doc/usage-guide · stable · unverified › Usage > Options · L9-11 · score 3.0` — a heading path `okf { operation: "read", section: … }` takes; a body hit needs the word in a heading or in a section's first sentence. `read`: resolves the entry by exact path or unique name and returns the view's text with the OKF summary (type/status/trust/stale/sources) + `Links:` section (dropped with `links: false`); records usage. `view: "auto"` is the summary, the outline (one line per heading section: label, file lines, chars, lead) and the opening text — the preamble and the first heading section — within the budget; `view: "skeleton"` is the summary plus the document's skeleton (headings, first sentence per paragraph, list heads, `lang: first line` per code block, table header rows); `view: "full"` the whole body without its frontmatter block; `view: "outline"` the outline alone; `view: "section"` (or `section` alone) one section's slice only — a heading path such as `Usage > Options`, or a heading text unique in the document — and a miss returns the outline. Every view but `full` that leaves text out ends with a report naming the sections left out and the `okf` read call that gets each. `list`: compact table: name / kind / description (80 chars) / status. |
| `okf_links` (deferred) | `path?`/`name?`, `direction?`, `type?` (predicate or `link`), `max?` (10) | Graph navigation: every edge with its predicate (path fields); `broken` and `not a concept` targets marked.                     |
| `okf_map` (deferred) | `maxTokens?` (1500) | The bundle in one budgeted page (4 characters per token): a line per concept, `kind/name · status · trust` (an `okf { operation: "read" }` path), then ` · used N time[s] this session` only for a concept this session used, ranked by this session's usage, then link degree, then trust; then, with what remains of the budget, the heading outline of the top entries (each label that call's `section` value, at most 5 lines per entry); a last `truncated` line names what the budget left out and the call that gets more. Records no usage. |
| `okf_schema` (deferred) | `type?`, `diagnostics?` | The map before searching: concept types with counts, predicates with carriers and observed from → to types, hubs, orphans, section tree. |
| `okf_query` (deferred) | `from?`, `via?`, `direction?`, `depth?`, `current?`, `types?`, `max?`, `to?`, `impact?` | Traversal without reading bodies: a predicate-filtered neighborhood, the shortest chains between two concepts, what points at a concept, or the directory tree around it. |
| `okf_scaffold` (deferred) | `title`, `type?`, `section?`, `root?`, `name?`, `format?`, `description?`, `tags?`, `links?` (a name or path, or `{ target, predicate }`), `suggest?` (5), `actor?`, `write?` | Proposes a new concept from the live bundle (path, slug, type like its neighbours; Markdown, or OKF-HTML on request) and renders its skeleton with honest provenance (`status: draft`, `generated.by/at`, no `verified`). An `Edge Type` draft declares `from: []`, `to: []` under an "Allowed from / to / inverse" section and a `Class` draft gets a "Synonyms (tags)" section, both behind a `description: ""` slot. After the header it prints suggested typed links — the declared predicates the type may emit, then `predicate → kind/name (score N.N · k siblings)`, one per concept the title's search finds or a same-type sibling reaches through a typed link — printed, never written. A `links` entry may carry a predicate, rendered as a PGM title (`[Runbook](../runbook.md "{type: depends_on}")`, an HTML `rel` in OKF-HTML); a known predicate whose declared `from` excludes the concept's type refuses the call, one nothing declares is kept with a warning. Writes only on request, never overwrites; the body stays yours. |
| `okf_check` (deferred) | `path` | The gate before a draft enters the bundle: required type, provenance, lifecycle values, links, predicates, name shadowing. Advisory; nothing is modified. |

**Deferred tools.** `okf_links`, `okf_schema` and `okf_query` navigate the typed link graph,
`okf_map` orients in a whole bundle, and `okf_scaffold` and `okf_check` write documentation, so all six are
not declared in every prompt. They
stay registered and unchanged, but in a default session the system prompt does not name them and the
model gets no hint that they exist. The one declared tool, `okf`, costs about 555 tokens per request (2,218
chars, pinned by a test; 2,415, ≈ 604 tokens, as the three lookup tools it collapses, and 1,822 before their
`maxTokens`, `auto`, `skeleton` and `scope` parameters), against about 1,060 with six tools. To reach a
deferred tool:

- `pi --tools +okf_links,+okf_schema,+okf_query` (likewise `+okf_map,+okf_scaffold,+okf_check`), or once in
  settings (`"defaultTools": ["+okf_links", "+okf_schema", "+okf_query", "+okf_map"]`).
- `tool_search`, pi's built-in tool that ranks the tools that are not declared and makes the matches
  active for the next call. It is off by default: turn it on with `pi --tools +tool_search` or
  `"defaultTools": ["+tool_search"]`.
- `codemode`, also off by default: a script can call a deferred tool as `tools.okf_links(…)`, but
  deferred tools are not listed in its description, so the model must already know the name
  ([pi's codemode documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/codemode.md)).
- The slash commands always work without activation: `/okf-links`, `/okf-types`, `/okf-graph`,
  `/okf-check`, `/okf-doctor`.

**Hidden tools.** `okf_search`, `okf_read` and `okf_list` are registered but `hidden`: pi never declares
them, and no activation reaches them (`--tools +name`, the `defaultTools` setting and an extension's
`setActiveTools` ignore a hidden name), `tool_search` cannot find them and codemode cannot call them. The
migration is `okf { operation: "search" | "read" | "list", … }`. They stay registered with their results
unchanged — the reference the parity test compares `okf` against — so a later version that re-registers
one as `direct` brings it back as it was, never pointing the model at `okf`.

A read (`okf { operation: "read" }`) summarizes a document's frontmatter block once, in the header, and sends the body without
the block; the budget counts that body: `maxChars`, or `maxTokens` counted as characters ÷ 4 (the
smaller of the two when both are given), defaulting to the view's — 20,000 characters for `full`,
`outline` and `skeleton`, 6,000 for `auto`, 12,000 for `section`. Only `view: "full"` ends a
truncated body with the marker naming the file path, so the model can read the rest itself. The
other views keep whole lines within the budget and end with a report of what was left out and the
`okf` read call that gets it: the sections left out, each with the exact `section` value to ask for
(`okf { operation: "read", section: "<label>" }`), then `okf { operation: "read", view: "full" }` for the
whole document (a section slice names how much of it is left and asks for a larger budget). `links: false`
drops the `Links:` line. A read whose path or name resolves to nothing names
`okf { operation: "search" }` as the way to find resources.

Lifecycle (OKF v0.3): the read operation names the replacement of a deprecated concept (`Replaced by:`),
marks a status outside `stable`/`draft` as `(not current)`, and treats a `stale_after` it cannot
parse as not fresh (`malformed`). A search with `current: true` leaves deprecated and unknown
statuses out.

## Commands

| Command           | Effect                                                                 |
| ----------------- | ---------------------------------------------------------------------- |
| `/okf-list [kind]`| Catalog table in the UI (kind completion provided).                    |
| `/okf-links <name>`| Graph neighbors for one entry, same resolution as the tool.           |
| `/okf-types [name]`| The schema: types, predicates, hubs, orphans, sections; one type or predicate in detail; `--check` adds diagnostics. |
| `/okf-doctor [section]` | Read-only report of what the bundle asserts but does not declare: untyped links by source type → target type, docs without a `type`, undescribed schema concepts, unused predicates, the diagnostics, orphaned docs, broken links, stale concepts. One section in full. |
| `/okf-export [format] [--force] [file]` | Write the graph as json, mermaid, jsonld, ntriples or an ArcadeDB SQL script (default `./okf-graph.json`); an existing file is refused unless `--force`. |
| `/okf-sync`      | Project the graph into the ArcadeDB server configured in `.pi/okf.json` (`graph.backend`). |
| `/okf-check <file>` | Check a draft and print its findings (same as the tool). |
| `/okf-graph`      | Bounded Mermaid `flowchart LR` of the bundle graph (degree-ranked; `--mermaid` labels typed edges). |
| `/okf-usage`      | Per-kind distinct-usage counts for this session, and the token ledger line `saved X / Y tokens (Z%)` when a read is booked. |
| `/okf-reload`     | Invalidate catalog + graph caches and rescan.                          |

## Knowledge graph and ontology

Every way a bundle can assert a relation is read into one edge model, each edge tagged with its
carrier and, when it has one, its predicate:

| Carrier | Example | Predicate comes from |
| --- | --- | --- |
| OKF path field (§6.4) | `superseded_by: /metrics/gross-margin.md` | the field (`superseded_by`, `source`, `resource`, …) |
| PGM link title | `[raw](/tables/raw.md "{type: depends_on, since: 2024}")` | the `type` of a YAML flow mapping; the mapping becomes edge properties |
| `token:` link title | `[customers](/tables/customers.md "joins-with: on customer_id")` | the token, only when it is a known predicate |
| HTML `rel` | `<a href="/tables/raw.html" rel="depends_on">` | the first known predicate among the tokens |
| `relations:` list | `relations: [{type: supported_by, target: /policies/margin.md, evidence: margin-policy}]` | `type` / `predicate` / `rel` of each entry; the entry becomes properties |
| plain link | `[notes](./notes.md)` | none: an untyped edge, never `related_to` by default |

Predicates are normalized through a small vocabulary (`src/vocabulary.ts`): `dependsOn`,
`depends-on` and `depends_on` are one predicate; aliases map onto a canonical name; inverses are
declared, never authored (`supersedes` is the inverse of `superseded_by`, so `okf_query` with
`via: superseded_by, direction: in` finds what a concept replaces). Unknown predicates keep their
spelling. OKF v0.3 defers typed relationships (§12.2); this is the experiment it asks for, and the
rationale is in the [knowledge-graph research note](https://github.com/nsanta/okf-god/blob/main/docs/research/knowledge-graph-ontology-layer.md).

- `okf_schema` is the map before searching: concept types with counts, predicates with their
  carriers and observed from → to types, hubs, orphans, and the section tree (the only hierarchy
  OKF defines). Nothing in it is authored; it is discovered from the graph on every build.
- `okf_query` traverses without reading bodies: a predicate-filtered neighborhood (`from` + `via`,
  1–3 hops), the shortest chains between two concepts (`from` + `to`), what points at a concept
  (`impact`), or the directory tree around it (`via: "tree"`). Deprecated concepts are traversed
  through but left out of the results unless `current: false`.
- `/okf-graph --mermaid` labels typed edges (`A -- depends_on --> B`); `/okf-types` prints the schema.

### Declared vocabulary

The emergent ontology needs no authoring. A bundle can go further and *declare* its vocabulary with
ordinary concepts, read by `okf_schema`, `okf_query` and the graph:

```markdown
---
type: Edge Type
title: Feeds into
description: Output of this concept flows into the target.
from: [Service, Job]
to: [Table, Topic]
inverse_of: fed_by
uri: ex:feedsInto
---
```

- `type: Edge Type` declares a predicate: named by `predicate`, else by its file slug; `from`/`to`
  list the OKF types it may connect; `symmetric`, `inverse_of`, `uri` (IRI or CURIE) are optional.
- `type: Class` declares a concept class (named by `class`, else `title`).
- The root `index.md` grounds them: `x-okf-god-prefixes: { ex: "https://example.org/ontology#" }`
  and `x-okf-god-base: "https://acme.example/knowledge/"` (extension keys, OKF v0.3 §4.1).
- Declared predicates are "known": they unlock `token:` link titles, HTML `rel` tokens and flat
  frontmatter keys (`feeds_into: [/tables/events.md]`) as edge carriers.
- `/okf-types --check` and `okf_schema` with `diagnostics: true` compare what the bundle asserts
  with what it declares: predicates in use that nothing declares, edges that leave or arrive at a
  type a declared `from`/`to` excludes, duplicate declarations, inverses that do not exist. All of
  it is advice; nothing is ever removed.
- `/okf-doctor [section]` is the maintenance view of the vocabulary: what the bundle asserts
  but does not declare, turned into to-dos. Ten sections, each a count line and its items —
  untyped links grouped by source OKF type → target type with example edges (the candidate
  predicates; every line ends "declare an Edge Type for this pair, or type the links"),
  documentation without a `type` and orphaned documentation (both documentation concepts
  only, since pi skills and agents never carry `type`), `Edge Type` / `Class` concepts without
  a `description`, the predicates no edge carries (starter or declared), the diagnostics
  above, broken links (`missing` or not a concept) and stale concepts. The whole report shows
  at most five items per section; `/okf-doctor <section>` (completion provided) prints one in
  full. It changes nothing: no file is written, and it is a command, not a tool.

### Export and the ArcadeDB projection

`/okf-export [json|mermaid|jsonld|ntriples|arcadedb] [--force] [file]` writes the graph (an existing
file is refused unless `--force`): a JSON document
(nodes, every edge occurrence, bundles, ontology), typed Mermaid, JSON-LD with an inline context
(`@vocab` okf, the bundle base, CURIE prefixes, every predicate grounded to its IRI), RDF
N-Triples, or an ArcadeDB SQL script that rebuilds the projection from scratch.

`/okf-sync` projects the graph into an ArcadeDB server (opt in with `.pi/okf.json`):

```json
{ "graph": { "backend": "arcadedb", "url": "http://localhost:2480", "database": "okf" } }
```

Because `.pi/okf.json` is committed input, the URL must be `https://` unless the host is loopback
(`localhost`, `127.0.0.1`, `::1`) and the database name must be a plain identifier
(`[A-Za-z0-9_][A-Za-z0-9_.-]*`); anything else is ignored and `/okf-sync` reports no configured
backend.

The API token or password come from the environment only (`OKF_ARCADEDB_TOKEN`,
`OKF_ARCADEDB_PASSWORD`). The projection is replaced on every sync so it converges to the files;
nothing flows back into the bundle. Inside ArcadeDB the OKF `type` of a concept is its vertex type
(`Reference EXTENDS Concept`), each predicate is an edge type, and Cypher answers what the bundle
only implied: `MATCH (a:Concept {id: 'ingestion'})-[:depends_on*2]->(c) RETURN c`.
`scripts/arcadedb-smoke.ts` runs the whole round trip against a live server. From a git checkout:
`node --experimental-strip-types scripts/arcadedb-smoke.ts`; from an installed package (Node refuses to strip
types under `node_modules`), use the TypeScript loader pi ships: `~/.pi/agent/npm/node_modules/.bin/tsx
~/.pi/agent/npm/node_modules/pi-okf-god/scripts/arcadedb-smoke.ts`. Set `ARCADEDB_URL`,
`ARCADEDB_USER` and `ARCADEDB_PASSWORD` and pass the workspace directory to project.

### Contract and gate: scaffold and check

okf-god does not write documentation; it owns the contract around it. `okf_scaffold` proposes where a
new concept goes and what its frontmatter must say, taken from the live bundle (section tree, slug,
the neighbours' type), renders Markdown by default (OKF-HTML on request as a per-document exception),
and records provenance honestly: `status: draft`,
`generated: { by: pi/<model>, at }`, and never a `verified` entry. The body is a placeholder for the
author, with links to concepts that exist. Three things the bundle knows shape a draft: an `Edge Type`
or `Class` request gets a skeleton of its own (`from: []`, `to: []` and an "Allowed from / to /
inverse" section; a "Synonyms (tags)" section), the result prints suggested typed links — the declared
predicates the type may emit and the concepts the title's search and the same-type siblings' typed
links point at, `predicate → kind/name (score)`, never written into the file — and a `links` entry may
carry a predicate (`{ target: "runbook", predicate: "depends_on" }`), rendered as a PGM link title: a
known predicate whose declared `from` excludes the concept's type refuses the call with the allowed
types named, one nothing declares is kept with a warning. `okf_check` (`/okf-check <file>`) reads a
draft the way okf-god will read it once cataloged and reports what a consumer would trip over: a
missing `type`, `generated.at` without `generated.by`, a generator that verifies its own content, an
unknown status, a malformed `stale_after`, a `superseded_by` that does not resolve, links that break,
predicates nothing declares, a name another concept would shadow. Nothing is modified and nothing is
rejected.

The same check runs by itself after a `write` or `edit`: when the file pi wrote is a cataloged doc, or
a `.md` file under a documentation root that is not a reserved name (`index.md`, `log.md`), okf-god
checks it against the live catalog and shows the findings as one notification — errors and warnings
with their line, infos only counted — `warning` when there is one, else `info`. It changes nothing:
the file, the tool result and the catalog are as they were, and a concept written in the session is
cataloged at the next `/okf-reload`. Skill and agent files (they never carry `type`), a non-cataloged
`.html`, files outside the documentation roots and a failed call are not checked.

Why okf-god stops at the gate instead of generating documentation:
[doc-generation assessment](https://github.com/nsanta/okf-god/blob/main/docs/research/doc-generation-and-artifact-forger.md).

## Usage display & persistence

A `belowEditor` widget shows live counts, e.g. `OKF ▸ 2 skills · 1 doc · 1 agent (this session)`,
hidden when zero. Every usage event is appended to the session as a custom entry
(`okf-god:usage`) and reconstructed on `session_start` from `ctx.sessionManager.getBranch()`.

Usage sources (six): `okf_read` (a read through `okf`'s read operation; the source keeps that name
because it is a persisted session value, written by every entry before the three tools collapsed),
`skill_read` / `agent_read` / `doc_read` (native read-shaped
tool calls whose path matches a cataloged `SKILL.md`, agent file or doc), `bash_read` (cataloged files
a bash-shaped command names) and `agent_spawn` (subagent-style tool calls naming a cataloged agent).
Detection is defensive: unknown event shapes never throw.

**Token ledger.** Every read is booked against the whole file it stands in for, as an estimate of
characters ÷ 4: a read through `okf` (booked under the `okf_read` source) counts the complete text it
returns (summary, `Links:` line, body — or, for
its `auto`, `skeleton`, `outline` and `section` views, the opening text with its outline, the skeleton,
the outline or the slice, report included) against the file as it sits on disk; a native or bash read is a whole-file read with `saved = 0`. A file's
counterfactual is credited once per session — by the first call that surfaces it, at most 8 files
per call — and a read of unknown length books nothing, so the ledger under-reports rather than
invents savings. `/okf-usage` shows `saved X / Y tokens (Z%)` (X saved of Y counterfactual, Z a whole
percent) in the popup, or under the counts line without a UI, and nothing when no read is booked.
The numbers are an estimate, never a tokenizer's count, and never appear in a tool result.

## OKF v0.3 alignment

okf-god reads OKF v0.3 and keeps v0.2 bundles working through the §12.1 fallbacks. The
clause-by-clause record of what that meets — every normative sentence of §3–§12 and Appendix B, with
the test that pins it or the gap and its follow-up — is [docs/okf-v0.3-conformance.md](docs/okf-v0.3-conformance.md),
kept honest by `tests/conformance.test.ts`.

| Spec                              | Where in okf-god                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §4.1 frontmatter fields           | `CatalogEntry.okfType/resource/staleAfter/generatedAt/supersededBy/trustTier`                                                                               |
| §5.2–5.3 trust tiers              | `src/trust.ts`: `deriveTrustTier` counts only verifications at or after `generated.at`; every `verified` entry needs `by` and `at`; `team:` is non-human   |
| §5.4 status & `superseded_by`     | `src/trust.ts` (`isCurrent`: `stable` and `draft` only), `src/policy.ts` (`replacementFor`); the `okf` read operation prints `Replaced by:` and marks other statuses `(not current)` |
| §5.5 staleness                    | `stalenessState`: `none`, `fresh`, `stale`, or `malformed` (a present value that does not parse is never fresh)                                              |
| §6 links and paths                | `src/graph.ts`: inline, full/collapsed/shortcut reference links to `.md` and `.html` concepts, `<angle>` destinations, percent-decoding; fenced code, inline code and images hold no links |
| §6.2, §6.4 path fields            | `superseded_by`, `resource`, `computation`, `executor.resource`, `attester.resource`, `sources[].resource` become edges when they resolve; v0.2 bundles may fall back to the bundle root |
| §3.1 reserved filenames           | `index.md` / `log.md` / `index.html` / `log.html` skipped at scan; a root `index.md` frontmatter is read as bundle metadata (§8.1)                           |
| §8.1 bundle metadata              | `src/bundle.ts`: `okf_version`, `title`, `description`, `license` and extension keys of each scan root's `index.md` (or OKF-HTML `index.html`)             |
| OKF-HTML v0.1 profile             | `src/htmlmeta.ts` (never-throw parser); `.html` scanning in `src/catalog.ts` (incl. `headings`); anchor-link graph + format-agnostic `/name` resolution in `src/graph.ts`; readable text for the `okf` read operation in `src/reader.ts`; heading search terms in `src/search.ts` ([docs/okf-html.html](docs/okf-html.html)) |
| §11 permissive conformance        | no document is ever rejected; unknown keys/types ignored; a scalar list value is one item                                                                   |
| §3.2 type-less files and assets   | [conformance matrix, §3](docs/okf-v0.3-conformance.md#3--bundle-structure)                                                                               |
| §4 frontmatter syntax             | [conformance matrix, §4](docs/okf-v0.3-conformance.md#4--concept-documents)                                                                                |
| §5 timestamps                     | [conformance matrix, §5](docs/okf-v0.3-conformance.md#5--provenance-trust-and-lifecycle)                                                                   |
| §5.1 sources                      | [conformance matrix, §5](docs/okf-v0.3-conformance.md#5--provenance-trust-and-lifecycle)                                                                 |
| §6.3 references/                  | [conformance matrix, §6](docs/okf-v0.3-conformance.md#6--links-and-paths) — a naming convention, with no rule to meet                                    |
| §7 actor convention               | [conformance matrix, §7](docs/okf-v0.3-conformance.md#7--actor-convention)                                                                                 |
| §9 log.md                         | [conformance matrix, §9](docs/okf-v0.3-conformance.md#9--log-files)                                                                                        |
| §10 attested computations         | [conformance matrix, §10](docs/okf-v0.3-conformance.md#10--attested-computations)                                                                          |
| §11.2 consumer rules              | [conformance matrix, §11](docs/okf-v0.3-conformance.md#11--conformance)                                                                                  |
| §12.1 earlier-version bundles      | [conformance matrix, §12](docs/okf-v0.3-conformance.md#12--versioning)                                                                                   |
| Appendix B v0.1 fallbacks         | [conformance matrix, Appendix B](docs/okf-v0.3-conformance.md#appendix-b--changes-from-v01-to-v02)                                                          |

One deliberate deviation: a `.md` file without `type` is still indexed as a generic concept. OKF §3.2
lets a consumer skip such files, but pi skills and agents never carry `type`, so okf-god keeps them
and shows `type: unknown`.

`sources` (§5.1) are not retained in the catalog (size); the `okf` read operation summarizes their count.
## Development

```bash
npm test          # vitest over tests/*.test.ts
npm run typecheck # tsc --noEmit (strict)
```

Pure modules (`frontmatter`, `trust`, `catalog`, `roots`, `search`, `reader`, `sections`, `graph`, `usage`) are
fully unit-tested with `mkdtemp` fixture trees; `src/index.ts` wiring is covered by mock-based
tests. See [docs/architecture.md](docs/architecture.md) for the design, diagrams, and decisions.

No commits are made by agents; delivery is an ordinary repository decision.

## Benchmark

`bench/` measures token consumption and exact-match retrieval accuracy of okf-god vs standard pi:
same model, same synthetic OKF fixture, byte-identical prompts, alternating arm order.

Suites: `fact-qa` and `multi-hop` run by default. Three opt-in suites (`--tasks`) measure the
knowledge graph: `typed-multihop` (the only route is a chain of `depends_on` edges; an untyped
link leads to a decoy), `in-force` (a retired value beside its current one), and
`negative-control` (a question the documentation does not answer; gold is the literal
`not stated`). They live in a second bundle root, `typed/`, that the workspace `.pi/okf.json`
adds beside `docs/`.

```bash
node --experimental-strip-types bench/run.ts        # print the plan; no model calls, exits 0
node --experimental-strip-types bench/run.ts --yes  # live run — spends real API tokens
npx vitest run --config bench/vitest.config.ts      # bench unit tests (no pi spawned)
```

With `--yes`, results land in `bench/results/<timestamp>/`: `raw.csv` + `raw.jsonl` per-run records,
`summary.md` (per arm × suite stats, two-arm deltas, honesty notes), `plan.json`, and the fixture
kept under `workspace/`. Module map and verified pi `--mode json` contract:
[bench/README.md](bench/README.md).
