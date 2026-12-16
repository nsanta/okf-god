---
type: Architecture
title: Architecture
description: "Implementation notes for the okf-god pi extension: how the pieces fit, what each module owns, and the decisions behind the shape."
tags: [architecture, design]
generated: { by: "pi/glm-5.4", at: "2026-11-29T03:52:39Z" }
---

# Architecture

Implementation notes for the okf-god pi extension: how the pieces fit, what each module owns, and
the decisions behind the shape. The user-facing surface is documented in the
[README](../README.md); this document verifies the design against the code (`src/`, 27 modules,
~9200 lines).

## Design principles

1. **Lazy everything.** The default-export factory (`src/index.ts`) registers tools, commands, and
   event handlers and does *no* filesystem work. The catalog and the link graph are memoized
   promises (`ensureCatalog` / `ensureGraph`) built on first use or after `session_start`. No
   scans, watchers, or timers run in the factory body. A failed build resets its memo so the next
   call retries instead of caching the rejection.
2. **Frontmatter-only indexing.** `scanCatalog` reads each file once and retains its frontmatter,
   its character length (`rawChars`, one number, for the usage ledger) and, for OKF-HTML, its
   headings — never bodies. Bodies are loaded strictly on demand: by `okf`'s read operation → `readResource`,
   by its opt-in search `scope: "body"`, which takes each pool entry's section index from
   the same lazy memo the read operation's outline and section views use, and by `okf_map`, which asks
   that memo only for the shown entries whose outline the remaining budget could hold — never at
   scan time, so the catalog stays small.
3. **Permissive conformance (OKF §11).** Nothing is ever rejected: unknown fields and types are
   ignored, missing frontmatter yields a minimal entry, broken links are kept as edges, and
   malformed lifecycle values fall back to safe defaults. Which normative sentence of OKF v0.3
   okf-god meets, partially meets or misses is recorded row by row in
   [okf-v0.3-conformance.md](okf-v0.3-conformance.md).
4. **Thin wiring.** `src/index.ts` owns only orchestration: memoization, resolution, formatting,
   and pi-API glue. All parsing, trust derivation, ranking, graph logic, and persistence live in
   pure, independently tested modules.
5. **Defensive handlers.** Every tool `execute`, command handler, and event handler is wrapped so a
   failure degrades to a warning notification or an error text result — it never crashes the
   session. Widget and `appendEntry` failures are swallowed by design.

## Component map

```mermaid
flowchart TB
    subgraph pi["pi runtime (ExtensionAPI v1.2.0)"]
        tools["Tools: okf (find · search · read · list)<br/>deferred: okf_links · okf_schema · okf_query · okf_map · okf_scaffold · okf_check<br/>hidden: okf_search · okf_read · okf_list (registered, never declared)"]
        commands["Commands: /okf-list · /okf-links · /okf-graph · /okf-usage · /okf-reload · /okf-types · /okf-doctor · /okf-check · /okf-export · /okf-sync"]
        events["Events: session_start · tool_call · tool_result<br/>(tool_result: the usage ledger, then the write-time check)"]
        widget["TUI widget (placement: belowEditor)"]
        sm["sessionManager.getBranch()"]
        ae["pi.appendEntry('okf-god:usage', event)"]
    end

    subgraph wiring["src/index.ts — factory wiring"]
        factory["okfGodExtension(pi)"]
        ec["ensureCatalog() — memoized promise"]
        eg["ensureGraph() — memoized promise"]
        nad["native activity detection<br/>(toolCallId → pendingReads)"]
        wc["write-time check<br/>(tool_result, second step: a written or edited doc → checkText → one notification)"]
        ru["recordUsage() → registry + appendEntry + widget"]
    end

    subgraph pure["Pure modules"]
        fm["frontmatter.ts"]
        tr["trust.ts"]
        cat["catalog.ts"]
        ro["roots.ts"]
        se["search.ts"]
        rd["reader.ts<br/>(readResource · SectionIndexCache · the views' budgets and cuts)"]
        sn["sections.ts<br/>(parseSections · skeletonLines)"]
        mp["map.ts<br/>(mapBundle · rankForMap · describeEntry · sectionLine · capped)"]
        gr["graph.ts"]
        us["usage.ts"]
        bu["bundle.ts"]
        po["policy.ts"]
        ex["export.ts"]
        ad["arcadedb.ts"]
        sc["scaffold.ts"]
        ck["check.ts"]
        vo["vocabulary.ts"]
        on["ontology.ts"]
        tv["traverse.ts"]
        dc["doctor.ts<br/>(doctorBundle · describeDoctor)"]
    end

    fs[("Filesystem: OKF markdown files")]

    tools --> factory
    commands --> factory
    events --> factory
    factory --> ec
    factory --> eg
    factory --> nad
    factory --> wc
    factory --> ru
    wc --> ck
    wc --> ec
    ec --> ro
    ec --> cat
    ec --> bu
    cat --> fm
    cat --> tr
    cat --> fs
    ro --> fs
    eg --> cat
    eg --> gr
    tools --> se
    tools --> rd
    tools --> po
    tools --> sn
    tools --> mp
    mp --> rd
    rd --> sn
    sn --> gr
    rd --> fm
    on --> ex
    commands --> ex
    commands --> ad
    commands --> dc
    dc --> gr
    dc --> on
    dc --> vo
    dc --> tr
    tools --> sc
    tools --> ck
    on --> sc
    eg --> ck
    gr --> ex
    tools --> on
    tools --> tv
    eg --> on
    gr --> vo
    rd --> fs
    gr --> fs
    ru --> us
    ru --> ae
    ru --> widget
    ae --> sm
    sm --> events
```

## Module reference

All export names below are verified against `grep '^export' src/*.ts`; which OKF clause each
module's behaviour answers is recorded in [okf-v0.3-conformance.md](okf-v0.3-conformance.md), the
clause coverage of these modules.

| Module | Exports | Role |
| --- | --- | --- |
| `frontmatter.ts` | `parseFrontmatter`, `FrontmatterResult` | Parses a leading `---` YAML block. Result is `{ ok: true, data, body }` or `{ ok: false, error }` — it **never throws**. Handles a leading BOM, CRLF delimiters, and empty blocks (→ `{}`); non-map roots are an error result, per §11. |
| `trust.ts` | `deriveTrustTier`, `isStale`, `stalenessState`, `normalizeStatus`, `isCurrentStatus`, `isCurrent`, `normalizeVerifiedList`, `parseInstant`, `isAbsentValue`, types `TrustTier`, `StalenessState` | OKF §5 trust & lifecycle per v0.3. `deriveTrustTier(verified, generatedAt)`: only events at or after `generated.at` count, and every event needs `by` and a parseable `at`; any current `human:` verifier ⇒ `human-reviewed`, else any current verifier ⇒ `machine-confirmed`, otherwise `unverified`. A bare `{ by, at }` mapping is one event (§5.2). `stalenessState`: `none` / `fresh` / `stale` (`now >= stale_after`) / `malformed` (present but unparseable: never fresh, §5.5). `isCurrent`: `stable` or `draft` only (§5.4). Timestamps are RFC 3339: a date-only value is the start of that day in UTC; a date-time without an offset is invalid. |
| `limits.ts` | `MAX_DOC_BYTES`, `readTextBounded`, type `BoundedRead` | The read cap: `MAX_DOC_BYTES` (2 MiB) is the largest document okf-god reads. `readTextBounded(path, maxBytes)` allocates one buffer of `maxBytes + 1` and stops as soon as the file is known to fit or not, so a huge `.md` never decides the memory used; returns `{ text, truncated }`. Used by the scan, the reader, the section index and the draft check. |
| `catalog.ts` | `scanCatalog`, `CatalogCache`, `buildEntry`, `entryIsStale`, `readString`, `readMap`, `readTags`, `CATALOG_KINDS`, `EXCLUDED_SEGMENTS`, `RESERVED_FILENAMES`, types `CatalogEntry`, `CatalogKind`, `CatalogRoots`, `ScanOptions`, `CatalogCacheStat`, `TrustTier` | Recursive per-kind walk. Skips hidden dirs, `node_modules/`, `99-archive/`, config `exclude` segments, and reserved `index.md`/`log.md` (§3.1); only `.md` files; skills only `SKILL.md`. Name resolution: skill → frontmatter `name` else directory name (degenerate root-level `SKILL.md` → root basename); agent → `name` else filename slug; doc → filename slug. Duplicates keyed `kind:name`, **first wins**. Extracts `okfType` (`type`), `resource`, `staleAfter`, `generatedAt` (`generated.at`), `trustTier` (`verified`, current events only), `supersededBy` (`superseded_by`), `section`, `root`. A scalar list value (`tags: sales`) is one item (§11.2). Files larger than `MAX_DOC_BYTES` (2 MiB) are skipped at scan time. `CatalogEntry.status`/`trustTier` are optional **only at the type level** (so hand-built test/tooling entries type-check); `scanCatalog` always populates them via `buildEntry`. `CatalogCache` reuses parsed entries while `{mtimeMs, size}` is unchanged. The scan also records each file's character length as `CatalogEntry.rawChars` (the decoded text, not the stat bytes; refreshed on rescan; a hand-built entry has none). |
| `roots.ts` | `defaultRoots`, `resolveRoots`, `loadConfig`, `configExclude`, `OkfConfig`, `ConfigSource` | Default roots mirror pi's discovery: skill `<cwd>/.pi/skills`, `<cwd>/.agents/skills`, `~/.pi/agent/skills`, `~/.agents/skills`; doc `<cwd>/docs`; agent `<cwd>/.pi/agents`, `~/.pi/agent/agents`, `~/.agents` (project pi-native first, Agent Skills/agents spec locations last). `loadConfig` reads `<cwd>/.pi/okf.json` then `~/.pi/agent/okf.json` (first existing wins) and returns the root overrides, `exclude`, and the optional `graph` backend settings (secrets never: those are environment-only); `resolveRoots` overrides a kind only when its array is non-empty, expands `~`, and resolves relative paths against cwd. Missing/malformed config is ignored. `loadConfig` records where it read the file (`source: "project" | "user"`): `resolveRoots` confines a project config's root overrides to `cwd` (a root outside it is dropped, and an existing root's `realpath` must stay inside, so a symlink cannot escape); the user-level config may name any path, and `OKF_ALLOW_OUTSIDE_ROOTS=1` lifts the confinement for the operator. |
| `search.ts` | `searchEntries`, `tokenize`, `DEFAULT_SEARCH_LIMIT`, `SearchMatch`, `SearchOptions`, `SectionMap` | Weighted ranking: tags ×3, name ×2.5 (whole-token exact), title ×2, description/section ×1 (token prefix), summed per query token. Predicate split: **identity fields (tags/name) own exact words**; prose fields contribute prefix (inflection) hits, and an exact-word prose hit is suppressed when an identity field already claimed that token. This set is contract-derived and documented in the `src/search.ts` doc comment. Zero-token queries match nothing; results sort by score desc, capped at 8. Given a `SectionMap` (the data of the search operation's `scope: "body"`), an entry's score is its unchanged metadata score plus the highest score among its sections: per query token, a section's heading path ×2 (token prefix, a trailing `#n` ordinal ignored) and its lead ×1 — the maximum over the sections, not a sum — and the best section (first in document order among equals) rides on the match only when it scored. The ranker does no I/O; the caller reads the sections. |
| `reader.ts` | `readResource`, `limitText`, `DEFAULT_MAX_CHARS`, `ReadResult`, `SectionIndexCache`, `EntryIndex`, `ReadView`, `VIEW_MAX_CHARS`, `resolveCap`, `isBound`, `cutLines`, `cutSection` | Reads a body, truncating to `maxChars` (default 20000). A markdown file's leading frontmatter block is stripped when `parseFrontmatter` parses it and returned as `ReadResult.frontmatter` (one read, one parse; the caller builds the summary header from it); a block that does not parse is returned as read, and `.html` entries are unchanged (readable text, no `frontmatter`). `rawChars` is the whole file's character length from the same read (the usage ledger's counterfactual for a read), while `totalChars` counts the returned text. `limitText` is the full view's cut, the only one that points at the file: a head of `maxChars` ending with `[... truncated N of M characters. The full file is at <path> — read it from there for the rest.]`. The other views share one budget: `resolveCap(view, maxChars, maxTokens)` gives the call's one cap in characters — a valid `maxChars` (its floor) or `maxTokens` (× 4), the smaller when both are valid, else the view's default (`VIEW_MAX_CHARS`: 6000 for `auto`, 12000 for `section`, 20000 for the rest; an invalid value is ignored — `isBound`, the finite-number-greater-than-zero rule `okf_map`'s budget shares) — and `cutLines` keeps the longest prefix of lines whose join with newlines fits it (the `outline`, `skeleton` and `auto` views; a first line longer than the cap keeps nothing), while `cutSection` cuts a section slice to a head of the cap and a tail naming how much of the section is left after its last reached line. `SectionIndexCache` is the lazy per-entry section index memo: built from one untruncated read only when the read operation runs a view other than `full`, the search operation runs with `scope: "body"` or `okf_map`'s outline walk asks for a shown entry's index, reused while the file's `{mtimeMs, size}` is unchanged, dropped by `/okf-reload` and a scaffold write with the other caches. Markdown is indexed from the body after the frontmatter block, numbered from the file line the body starts at; OKF-HTML from the readable text, with the headings `extractHtmlHeadings` reads from the same file. An unreadable file yields an empty index and caches nothing. `readResource` and `SectionIndexCache` read through `readTextBounded` (`src/limits.ts`): a file over 2 MiB is cut at the cap with an explicit marker (the index stays empty). The index also carries the whole file's `rawChars`, the ledger's counterfactual for every view but `full`. |
| `sections.ts` | `parseSections`, `htmlSections`, `findSection`, `sliceSection`, `sectionLabel`, `truncate`, `skeletonLines`, `PREAMBLE_LABEL`, types `Section`, `SectionIndex`, `SectionLookup`, `SkeletonLine`, `SkeletonOptions` | The pure section index. `parseSections(text, firstLine)` splits markdown at ATX headings (up to three leading spaces, one to six `#`; setext and a `#` inside a `maskCode` fence are prose) with a stack walk: an H3 belongs to its H2, every range ends at its last non-blank line, and the lines before the first heading are a level-0 `(preamble)` section. Each `Section` carries its label path, label, level, first and last line, `chars` and a `lead` (first sentence of its own text, inline markdown stripped, capped at 120). Same-text headings under one parent get `#2`, `#3`…. `htmlSections(text, headings)` slices the readable text of an OKF-HTML document at heading lines matched in order, flat at level 1. `findSection` resolves a query: a label first, else a unique last label component (a trailing `#n` tolerated); several are `ambiguous`, none `unknown`. `skeletonLines(index, { html })` renders a document's skeleton from its index, one trimmed line per kept element with its file line: markdown keeps the index's headings as written, one line per paragraph run (joined with spaces, cut after its first sentence, inline markdown kept), each list's head only (a nested list opens, a loose list stays one list), `lang: first line` per fenced block — fences read exactly as `maskCode` reads them, so a `#` inside one is code — and table header rows, dropping blockquotes, thematic breaks, reference definitions, HTML comments and continuation lines; the readable text of OKF-HTML gets the heading and paragraph rules only (lists and code are unmarked there — a v1 limit). Never throws; a non-string input yields no sections or lines, and nothing here reads a file. |
| `graph.ts` | `extractLinkOccurrences`, `extractLinks`, `extractHtmlLinkOccurrences`, `extractHtmlLinks`, `extractPathFields`, `maskCode`, `LinkGraph`, `buildLinkGraph`, `LinkEdge`, `LinkOccurrence`, `HtmlLinkOccurrence`, `PathFieldSeed`, `GraphStats`, `BuildGraphOptions`, `TargetState`, `EdgeCarrier` | OKF §6 directed graph per v0.3 (see [Link graph](#link-graph)): CommonMark-shaped concept links to `.md` and `.html` targets (inline + reference style; code and images excluded), OKF-HTML `<a href>` with `rel`, §6.4 path-field edges, and `relations:` lists. Link titles are read as predicates (PGM flow mappings; `token:` titles for known predicates) through the vocabulary; every edge carries `carrier`, `kind`, `kindSource`, `props` and a file-relative `line`. Occurrences are preserved; unresolved targets are kept as `missing` or `non-concept`. `toMermaid` renders a bounded `flowchart LR`, optionally with typed edges. Exports also `extractRelations`, `parseLinkTitle`, `kindFromRel`, `TypedCarrier`, `RelationSeed`, `KindSource`. |
| `bundle.ts` | `readBundleMeta`, `readBundleMetaAll`, `bundleAllowsRootFallback`, `versionAtLeast`, types `BundleMeta`, `BundleMetaOptions` | OKF v0.3 §8.1 bundle metadata: the frontmatter of a scan root's `index.md` (or the `okf:` metas of `index.html`), never indexed as a concept. `okf_version` gates the §6.2/§12.1 bundle-root fallback for path fields. Missing, unreadable, or frontmatter-less indexes yield `undefined`; never throws. |
| `policy.ts` | `isCurrent`, `isCurrentStatus`, `replacementFor`, type `Replacement` | OKF v0.3 §5.4 lifecycle policy: which concepts are current (`stable`, `draft`) and what replaces a retired one (`replacementFor` resolves `superseded_by` against the catalog without a graph build). Nothing is excluded here; callers decide. |
| `vocabulary.ts` | `DEFAULT_PREDICATES`, `PREDICATE_ALIASES`, `normalizePredicate`, `defaultVocabulary`, `lookupPredicate`, `isKnownPredicate`, `inversePredicates`, `expandCurie`, types `PredicateDef`, `Vocabulary`, `PredicateSource` | The predicate vocabulary: spelling normalization and aliases onto canonical names; a closed starter vocabulary (OKF path-field predicates plus `references`, `depends_on`, `derived_from`, `part_of`/`has_part`, `supported_by`, `contradicted_by`, `qualified_by`, `joins_with`, `related_to`, `supersedes`) with descriptions, `symmetric`, `inverseOf`, `from`/`to`, IRIs and CURIE prefixes; `loadVocabulary` merges a bundle's `type: Edge Type` / `type: Class` schema concepts and the root `index.md`'s `x-okf-god-prefixes` / `x-okf-god-base`. Unknown names keep their normalized spelling; duplicate declarations and unknown inverses become diagnostics. |
| `ontology.ts` | `discoverOntology`, `describeOntology`, `UNKNOWN_TYPE`, types `Ontology`, `ClassInfo`, `EdgeTypeInfo`, `HubInfo`, `SectionInfo`, `DiscoverOptions`, `DescribeOptions` | The emergent ontology (see [Knowledge graph and ontology](#knowledge-graph-and-ontology)): classes, predicates with carriers and observed from/to types, untyped count, section tree, hubs, orphans, bundles; a compact model-facing overview or one type/predicate in detail. Never throws. |
| `traverse.ts` | `neighborhood`, `shortestPaths`, `impact`, `treeAround`, `MAX_DEPTH`, `DEFAULT_MAX_RESULTS`, `UNTYPED_LINKS`, types `TraverseOptions`, `Reach`, `PathResult`, `TreeInfo`, `Direction` | In-memory traversal under a predicate/direction/depth/current/types filter; inverse predicates are traversed in the opposite direction; non-current concepts are traversed through but filtered from results. |
| `export.ts` | `exportGraph`, `projection`, `uniqueConceptIds`, `conceptId`, `baseIri`, `arcadeTypeName`, `arcadeEdgeTypeName`, `sqlLiteral`, `EXPORT_FORMATS`, `EXPORT_FILE_NAMES`, `OKF_VOCAB`, `UNTYPED_EDGE`, types `ExportFormat`, `ExportInput`, `Vertex`, `ProjectionEdge`, `Projection` | One projection model (a vertex per concept with an id unique across bundle roots; one edge per source/predicate/target with occurrence counts) rendered as `json`, `mermaid`, `jsonld`, `ntriples`, `arcadedb` (SQL script). Markdown stays canonical; exports are derived and never written back. |
| `arcadedb.ts` | `readArcadeConfig`, `syncToArcade`, `batchLines`, `ARCADEDB_TOKEN_ENV`, `ARCADEDB_PASSWORD_ENV`, `ARCADEDB_DATABASE_NAME`, `ARCADEDB_TIMEOUT_MS`, `arcadeUrlProblem`, `arcadeConfigProblem`, types `ArcadeConfig`, `SyncResult`, `SyncDeps` | Opt-in HTTP/JSON projection into ArcadeDB: exists → create → schema (`sqlscript`) → clear → bulk NDJSON (`/api/v1/batch`). Token and password from the environment only; errors carry status and message, never the secret. A config is refused (`readArcadeConfig` returns undefined; `syncToArcade` throws) when the URL is not `https://` on a non-loopback host, has another scheme, or the database name is not `[A-Za-z0-9_][A-Za-z0-9_.-]*` — the project config is untrusted and must not be able to redirect credentials or inject SQL. Every request carries `AbortSignal.timeout(10_000)`. Contract verified against `@arcadedb/driver` 0.4.0 and a live 26.11.1 server. |
| `scaffold.ts` | `slugify`, `proposeScaffold`, `renderScaffold`, `skeletonKind`, `isSchemaConcept`, `sameTypeSiblings`, `siblingEdgesOf`, `mayEmit`, `allowedPredicates`, `settleLinks`, `suggestLinks`, `suggestionCount`, `suggestionBlock`, `suggestionLine`, `suggestedLinkDetails`, `DEFAULT_TYPE`, `DEFAULT_SUGGEST`, types `ScaffoldRequest`, `ScaffoldProposal`, `ScaffoldFailure`, `ScaffoldResult`, `ScaffoldLink`, `NamedLink`, `SettledLinks`, `SiblingEdge`, `OutgoingView`, `SuggestedLink`, `SuggestedLinkDetails`, `SuggestionSet`, `SkeletonKind`, `ScaffoldFormat`, `TypeSource` | The contract half of documentation generation: where a new concept goes (section, slug, never a reserved or shadowed name), its type (explicit, else the section's, else the root's, else `Reference`), its format (Markdown, the canonical OKF format; OKF-HTML only on request), and a skeleton with honest provenance only: `status: draft`, `generated.by/at`, no `verified`, a placeholder body, links relative to the file. The skeleton follows the type (`skeletonKind`, trimmed and lowercased): an `Edge Type` draft adds `description: ""`, `from: []`, `to: []` and an "Allowed from / to / inverse" section, a `Class` draft `description: ""` and a "Synonyms (tags)" section; OKF-HTML keeps the generic skeleton. `settleLinks` reads each resolved `links` entry's predicate against the vocabulary (`mayEmit`: an empty `from` is any type, otherwise exact after trim): a known one the type may not emit refuses, an unknown one is kept under its normalized spelling with a warning, and one with a double quote is dropped from a Markdown title (a bare YAML scalar only for a plain word, else single-quoted; an HTML `rel` otherwise). `allowedPredicates` tiers the predicates a type may emit (declared with a `from` naming the type, declared for any type, then `related_to`, the starter relations and the spec predicates; never `superseded_by` or `supersedes`); `suggestLinks` ranks the suggested targets — the ones same-type siblings reach through an allowed predicate first, by distinct siblings, search score and catalog order, then the search hits for the title and the description that no sibling reached — and `suggestionBlock` renders the lines. `siblingEdgesOf` reads a proposal's same-type siblings' typed edges off the graph through `outgoing` alone. All of it takes the vocabulary, the entries and the sibling edges as data. |
| `check.ts` | `checkDocument`, `describeFindings`, types `Finding`, `Severity`, `CheckOptions` | The gate before a draft enters the bundle: reads the file as the catalog will (frontmatter or `okf:` metas) and reports errors (unreadable, no frontmatter, `type` required, reserved name), warnings (`generated.by` missing, invalid or self `verified` entries, unknown status, malformed `stale_after`, unresolved or misused `superseded_by`, broken links, unknown predicates, shadowed or case-twin names) and infos (no description, no `generated`, stale, links to non-concepts). Advisory only; never modifies a file. |
| `usage.ts` | `UsageRegistry`, `isUsageEvent`, `estimateTokens`, `ledgerLine`, `LEDGER_MAX_FILES_PER_CALL`, `UsageEvent`, `UsageSource`, `UsageCounts`, `UsageLedger` | Session usage tracking and the token ledger. Events are kept newest-first; `counts()` is **distinct resources per kind** (set of `kind:name`). Sources: `okf_read` (the source of a read through `okf`; it keeps the name of the hidden tool that wrote every entry before the collapse), `skill_read`, `agent_read`, `agent_spawn`, `doc_read`, `bash_read`. A booked read carries `tokensReturned` and `counterfactual` (`estimateTokens`: characters ÷ 4); `recordCall` applies the credit rules (once per session per path, at most 8 reads per call, unknown length books nothing), `ledger()` derives the sums, `ledgerLine` formats `saved X / Y tokens (Z%)`. `isUsageEvent` is the defensive guard shared by deserialization and session replay; invalid payloads, a malformed ledger pair included, degrade to an empty registry. |
| `map.ts` | `mapBundle`, `rankForMap`, `mapCap`, `describeEntry`, `sectionLine`, `sectionRange`, `sectionSize`, `capped`, `DEFAULT_MAP_MAX_TOKENS`, `MAP_OUTLINE_CAP`, types `MapInput`, `MapResult`, `MapDetails` | The budgeted bundle map of `okf_map`, pure. `rankForMap` orders every catalog entry (all kinds and statuses) by the session's usage events on its path — every source, a resumed session's restored events included — then by link degree (`LinkGraph.neighbors(path).length`, 0 for a path the lookup does not hold), then by trust tier (`human-reviewed` before `machine-confirmed` before `unverified`), then by kind, name and path in code-unit order; status is printed, never ranked. `mapBundle` spends one cap, `mapCap` = `floor(maxTokens × 4)` characters (6,000 by default; a value that is not a finite number > 0 gives the default — the rule `isBound` shares with `resolveCap`), on whole lines only, every fit through `cutLines`: the header, then the longest prefix of the concept lines `kind/name · status · trust` — with ` · used N time[s] this session` after the trust tier only for a concept with at least one usage event this session; an unused concept's line ends at the tier — that fits after it (so a map in which everything fits is never cut to make room for a report); when every line fit, the outline blocks of the shown entries in rank order, each whole — `  kind/name:` then at most `MAP_OUTLINE_CAP` section lines indented by four, then `… and N more sections` — with an index requested only while the remainder could hold the heading and one shortest section line, and the walk stopping at the first block the remainder refuses; when anything was left out, a blank line and a `truncated` line naming the cut and the call that lifts it follow the kept text, made room for by dropping printed blocks before any concept line (a cut among the concept lines means no outline at all). `details` is `{ concepts, shown, omitted, truncated }`. The module also owns the line formatters the tools share — `describeEntry` (`kind/name · status · trust`: the concept line of the search operation and of the map), `sectionLine` with `sectionRange` and `sectionSize` (the read operation's outline line and the reports' section addresses) and `capped` (every `… and N more sections` line, at its caller's cap) — so there is one spelling of each. It does no I/O (the only way it reaches a file is the `sectionsOf` lookup it is given) and never throws on a hand-built entry without status, tier or degree. |
| `view.ts` | `readPathFrom`, `toolResultText`, `outlineHeadings`, `displayPath`, `isCheckedWrite`, `withoutInfoLines`, `usageSourceForKind`, `wholeFileRead`, `countSources`, `isQuery`, `bestSectionOf`, `viewOf`, `scopeOf`, `readUsage`, `readDetails`, `readSummary`, `outlineLines`, `leftOutReport`, `shortReport`, `innermostSections`, `lineView`, `leftOutChars`, `autoText`, `headingLessText`, `sectionMiss`, `stalenessLine`, `countByKind`, `boundText`, `HIDDEN_HINTS`, `OKF_HINTS`, `FIND_LIMIT`, types `TextResult`, `SearchParams`, `ReadParams`, `FindParams`, `ListParams`, `LookupHints`, `IncludedText` | The pure view layer of the tools, split out of `index.ts`: the read header (`readSummary`), the `outline`/`skeleton`/`auto` views and their cut reports (`lineView`, `leftOutReport`), the call-shape hints (`HIDDEN_HINTS` vs `OKF_HINTS`), and the small formatting helpers (display path, check filtering, summary counts). No state, no I/O; `index.ts` keeps the memoized catalog/graph/usage and the tool and command wiring. |
| `doctor.ts` | `doctorBundle`, `describeDoctor`, `DOCTOR_SECTIONS`, `DOCTOR_ITEM_CAP`, types `DoctorReport`, `DoctorSection`, `UntypedPair`, `BrokenLink`, `StaleConcept`, `DoctorOptions` | The report behind `/okf-doctor`: what the bundle asserts but does not declare, read off a built graph and its ontology (never rebuilt here, no file read). `doctorBundle(graph, ontology, { now })` returns `stats` and ten sections in `DOCTOR_SECTIONS` order: `untyped-pairs` (every edge without a predicate grouped by the source's OKF type → the target's, `(unknown)` for a type-less or unresolved side, with the count and up to three example edges in edge order; the counts sum to the ontology's `untyped`), `missing-types` and `orphans` (documentation concepts only — pi skills and agents never carry `type` — so their count lines say "docs only"), `undescribed` (`Edge Type` and `Class` concepts without a `description` of their own, never the vocabulary's fallback), `unused-predicates` (every vocabulary predicate no edge carries, starter or bundle-declared), `undeclared-observed`, `direction-violations` and `declaration-problems` (`diagnose`'s list split by code, a stable partition, so the doctor never shows less than `/okf-types --check`), `broken-links` (`missing` against `non-concept`) and `stale` (`stalenessState` at `now`, the current time by default). `describeDoctor(report, section?)` prints one count line per section and its items: the whole view is a header from the stats, then every section — at most `DOCTOR_ITEM_CAP` (5) items, then `… and N more (/okf-doctor <section>)` only when items were left out — or the single line `OKF doctor: nothing to report (N concepts, M edges).` when all ten are empty; a section view is complete. It reports and never fixes: a command, not a tool; nothing is written and no usage is booked. Pure, and it never throws on an empty graph or a hand-built entry. |
| `index.ts` | default `okfGodExtension` | The factory: registers the ten tools (`okf`, `okf_search`, `okf_read`, `okf_links`, `okf_list`, `okf_map`, `okf_schema`, `okf_query`, `okf_scaffold`, `okf_check`): `okf` is the declared tool (`direct`), one `operation` dispatching to the find, search, read and list handlers (`findView` answers a question with the section that holds it, so locating and reading one section stay one call); `okf_links`, `okf_map`, `okf_schema`, `okf_query`, `okf_scaffold` and `okf_check` are `exposure: "deferred"`, declared only when activated; `okf_search`, `okf_read` and `okf_list` are `exposure: "hidden"`, registered but unreachable and unchanged — the reference the parity test compares `okf` against. Then ten commands, and four event handlers (`session_start`, `tool_call`, `tool_result` — the ledger, then the write-time check, then the adoption hint — and `before_agent_start`, the one-line hint that names the one-call route until the session uses `okf`); owns memoized state (catalog, vocabulary, graph, ontology, the lazy section index memo), entry resolution (`resolveCatalogEntry` with the calling tool's search call in its not-found messages), one handler per operation shared by `okf` and its hidden tool (`searchView`, `readView`, `listView`, each taking the call form its hints name: `HIDDEN_HINTS` or `OKF_HINTS`, so every hint is built in the caller's form and no result is rewritten), the read views (`readSummary` for every header, `outlineLines`, `lineView` assembling the `outline`, `skeleton` and `auto` texts and the reports of what each left out; `resolveCap`, `cutLines` and `cutSection` do the cutting), the search body pass (each pool entry's index requested through the memo, in pool order, then handed to the pure ranker), the `okf` dispatch (a missing, unknown or query-less operation is an error result answered before any scan; the parameters of another operation are ignored), the `okf_map` handler (which gathers the catalog, the session's events, the degrees from the graph memo or 0 for all after a warning, and a `sectionsOf` lookup over the section index memo, and hands them to `mapBundle`; no ranking, budgeting or rendering of its own, and no usage recorded), native activity detection (the `tool_result` handler's first step; then the write-time check after a `write` or `edit`, then the one-shot adoption hint after a `read` of a cataloged concept or a grep-style `bash` that touched a doc root), the usage widget, `/okf-export` (refuses an existing target unless `--force`), `/okf-sync`, `/okf-check` and `/okf-doctor` (the doctor report of `src/doctor.ts`, whole or as one section, as a warning when it lists something and as info otherwise; never through `boundText`, whose note names the `okf_*` tools). |

## Data flow: discovery → lazy load → navigation

```mermaid
sequenceDiagram
    autonumber
    participant M as Model
    participant X as index.ts wiring
    participant F as Filesystem
    participant S as Session (entries + widget)

    M->>X: okf { operation: "search", query, kind?, current?, scope? }
    Note over X: first use: ensureCatalog()<br/>loadConfig → resolveRoots → scanCatalog (frontmatter only)
    X-->>M: ranked entries (score · status · trust)

    M->>X: okf { operation: "search", …, scope: body }
    X->>X: SectionIndexCache.get(entry) for each pool entry, in pool order<br/>only for a query with tokens; one read per {mtimeMs, size} change, none at scan time
    X-->>M: ranked entries; a line whose best section scored reads<br/>kind/name · status · trust › label · L<first>-<last> · score<br/>details unchanged: { results: [{ kind, name, path }] }

    M->>X: okf { operation: "read", path | name, view?, section?, maxChars?, maxTokens?, links? }
    X->>X: dispatch on operation: find | search | read | list, each handler shared with its hidden tool where one exists<br/>a missing, unknown or query-less operation is an error result, answered before any scan
    X->>X: resolveEntry (exact path, else unique name)
    X->>X: viewOf: view, else section → section, else auto · resolveCap(view, maxChars, maxTokens) → one cap in characters
    par view full: the whole body, the only cut that names the file
        X->>F: readResource(entry, cap) → body without its frontmatter block + its parse
    and graph (skipped when links: false, failure tolerated → undefined)
        X->>X: ensureGraph()
    end
    X->>S: recordUsage([read: returned vs whole file], source okf_read — the hidden tool's name, kept) → appendEntry + widget
    X-->>M: OKF summary (type/status/trust/Replaced by/stale/sources)<br/>+ Links: →out / ←back (unless links: false) + body

    M->>X: okf { operation: "read", view: auto (default) | outline | skeleton | section, section?, maxChars?, maxTokens?, links? }
    X->>X: SectionIndexCache.get(entry) — one read per {mtimeMs, size} change, requested by every view but full<br/>parseSections(body, firstLine) · htmlSections(text, headings)
    X->>S: recordUsage(read, same source), booked like the full view — never on a miss
    X-->>M: section: `label · L<first>-<last>` + the slice (cut to the cap, with a tail naming what is left; no summary)<br/>a miss: error line + `Outline:` + the same section lines
    X->>X: auto, outline, skeleton: ensureCatalog() for the header the full view prints (and ensureGraph() unless links: false)
    X-->>M: outline: the same summary + Links: (unless links: false), then one line per section, cut to the cap<br/>skeleton: the same header, then the skeleton lines (headings, first sentences, list heads, `lang: first line`, header rows)<br/>auto: the same header, the outline, then the preamble and the first heading section's lines within the cap<br/>each: `[... N left out after L<n>. …]` + the sections left out (`section` values) + `view: "full"` when lines were dropped

    M->>X: okf { operation: "list", kind? }
    X->>X: ensureCatalog()
    X-->>M: the catalog table, at most 50 rows<br/>details: { count, entries }; no usage recorded

    M->>X: okf_map { maxTokens? } (deferred: orientation in a whole bundle)
    X->>X: ensureCatalog() · usage.events() · ensureGraph() (a failed build → degree 0 for every entry, warning)<br/>no usage recorded, nothing booked
    X->>X: mapBundle(entries, events, degreeOf, maxTokens, sectionsOf) in src/map.ts — pure ranking, one cap, whole lines
    X->>X: SectionIndexCache.get(entry) only for shown entries whose block the remainder could hold; the walk stops at the first refused block
    X-->>M: `OKF map — N concepts, S shown (budget T tokens):` + one line per shown concept (usage, degree, trust)<br/>+ the outline blocks of the top entries (whole, ≤ 5 section lines each) + `truncated: …` when the budget cut<br/>details: { concepts, shown, omitted, truncated }

    M->>X: okf_links { path | name, direction?, max? }
    X->>X: ensureGraph()
    X-->>M: every edge with its predicate; unresolved targets marked<br/>"(broken)" (missing) or "(not a concept)"
```

Details worth noting:

- `resolveEntry` matches exact path first, then unique `name`; ambiguous names return an error
  listing `kind:name (path)` so the model can fall back to an exact path.
- The read operation (`okf { operation: "read" }`) parses frontmatter once, in the reader: `readResource` strips the block when it
  parses, returns it as `frontmatter`, and sends the body without it; the summary header —
  including the `sources` count (§5.1) — is built from that parse, and the budget counts the
  stripped body. A file whose block does not parse goes out as read.
- `links: false` omits the `Links:` line and never requests the graph; `details` is
  `{ kind, name, path, truncated }` either way.
- A read has one budget per call, resolved by `resolveCap` (`src/reader.ts`): the character cap
  of the view — 6,000 for `auto`, 12,000 for `section`, 20,000 for `full`, `outline` and `skeleton`
  — replaced by a valid `maxChars` (its floor) or `maxTokens` (× 4), the smaller when both are
  valid, and left alone by an invalid value. The full view hands it to the reader as `maxChars`,
  so its cut is unchanged: a head of the cap and the marker naming the file. The other views never
  split a line and never name the file: `outline`, `skeleton` and `auto` keep the longest prefix of
  lines whose join fits the cap (`cutLines`; a first line longer than the cap keeps nothing), with
  the header, the outline inside `auto` and every report outside the budget; `section` keeps a head
  of the cap and ends with a tail naming how much of the section is left after its last line reached
  and the calls that get it. `truncated` is true on every cut.
- Every view but `full` gets its sections from `SectionIndexCache` (`src/reader.ts`): the index is
  parsed by the pure `src/sections.ts` from one read per `{mtimeMs, size}` change, only when a view
  — the search operation's body scope or `okf_map`'s outline walk — asks for it, and is dropped by
  `/okf-reload` and a scaffold write with the other caches. All of
  them print the header the full view prints (summary, and `Links:` unless `links: false`) except
  `section`, which prints `label · L<first>-<last>` and the slice only; a miss (not found, ambiguous,
  or no `section` given) is an error line followed by `Outline:` and the same section lines, and
  records no usage. `outline` prints the outline, capped at 100 lines plus `… and N more sections`;
  `skeleton` prints the skeleton lines (`skeletonLines` in `src/sections.ts`); `auto` prints the
  outline and then the body's lines from the preamble's first line (else the first heading's) to
  the first heading section's last line — nested lines included, so an H1's section runs to the next
  H1 — and a document without a heading prints no outline and its body as the full view sends it
  (byte-identical when it fits). Each view books its text in the token ledger as the full view does,
  against the whole file's length from the index's own read. With `view` unset the view is `auto`
  (`section` alone still means the section view), and `full` never requests the index.
- A view that left lines out ends with its report (after a blank line): `[... N characters left
  out after L<n>. Each line below is a section left out; ask for it with okf { operation: "read",
  section: "<label>" }:]` for `auto` — one line per section ending after the last kept line, the one the
  cut falls in marked `shown to L<n>` — or `[... k lines of the outline|skeleton left out (N
  characters). …]` naming the sections whose lines were dropped; at most 100 section lines (no
  lead: the label is the exact `section` value), then `… and N more sections`, then `For the whole
  document, call okf { operation: "read", view: "full" }.`. A heading-less document cut by `auto` gets the short
  form, which asks for a larger budget or the full view. Only the full view's marker points at the
  file path.
- Section line numbers are lines of the file on disk — the body is numbered from the line after the
  frontmatter block — so they match pi's `read` on the same path; for OKF-HTML they count the
  extracted readable text, from line 1. The skeleton of an OKF-HTML entry reads its readable text
  with the heading and paragraph rules only: a `<pre>` line that reads like a fence is a paragraph
  line, and lists and code are unmarked there (a v1 limit).
- The search operation with `scope: "body"` is the second on-demand reader of bodies: it asks
  `SectionIndexCache` for every pool entry's index (after the `kind` and `current` filters), one at
  a time in pool order and only for a query that has tokens, so the first body search of a session
  costs one read per entry and later ones one stat each, and nothing is read at scan time. The
  ranker adds the best section's score (heading path ×2, lead ×1, the maximum rather than a sum)
  and the line names it with the same `label · L<first>-<last>` spelling the read operation prints, so the
  path is a valid `section` argument; `details` stays `{ results: [{ kind, name, path }] }` and no
  usage is recorded. With the scope unset the index is never requested and the output is the
  frontmatter-only search's.
- The `Links:` section caps names at 5 per direction (`LINK_NAME_CAP`); `okf_links` caps per
  direction at `max` (default 10) and marks unresolved targets `(broken)`.

## Link graph

```mermaid
flowchart TD
    S["file text"] --> F{"frontmatter<br/>(parsed once per read)"}
    F -- "§6.2 path fields" --> PF["superseded_by · resource · computation ·<br/>executor.resource · attester.resource · sources[].resource"]
    PF --> PR{"resolves to a<br/>catalog concept?"}
    PR -- "yes" --> PE["path-field edge<br/>{ carrier: path-field, kind, field }"]
    PR -- "no: URL, scope, dangling" --> X["not an edge (§6.4)"]
    S --> B["body after maskCode()<br/>(fenced + inline code blanked)"]
    B --> L["inline [t](x.md title) · reference links<br/>through their definitions · images skipped"]
    L --> C{"target is a<br/>.md concept link?"}
    C -- "no: URI scheme or pure anchor" --> Z["skipped (not a graph edge)"]
    C -- "yes" --> D{"starts with '/'?"}
    D -- "bundle-relative (§6.1)" --> R0["candidates: entry root first,<br/>then each root of the entry's kind"]
    R0 --> E{"in catalog?"}
    D -- "relative" --> H["join(dirname(entry.path), decode(target))<br/>(fragment and angle brackets stripped)"]
    H --> E
    E -- "yes" --> R["resolved edge<br/>{ entry, targetState: resolved }"]
    E -- "no" --> ST{"file exists?"}
    ST -- "yes" --> NC["non-concept<br/>{ broken: true, targetState: non-concept }"]
    ST -- "no" --> Bk["missing<br/>{ broken: true, targetState: missing }"]
```

- **Occurrence-preserving.** Every concept-link occurrence is an edge: two links to the same
  target are two edges, each with its carrier (`link`, `html`, `path-field`), the markdown title or
  HTML `rel` tokens, and a file-relative line. `extractLinks` / `extractHtmlLinks` remain the
  deduplicated first-seen views the renderers use.
- **Only CommonMark links.** `maskCode` blanks fenced blocks (backtick or tilde; an unclosed fence
  runs to the end of the file) and inline code before scanning, so documentation that *shows* link
  syntax adds no phantom edges; images are not links. Reference definitions are collected first
  (labels match case-insensitively), then full, collapsed and shortcut references resolve through
  them. A target ending in `.md` or `.html` is a concept link from either format, so a mixed
  bundle links in both directions (OKF-HTML rule 6); extension-less targets are not, outside the
  OKF-HTML profile.
- **Path fields are edges only when they resolve (§6.4).** They are read from the frontmatter of
  the same file read that supplies the body, are listed before body links, and carry a predicate by
  definition (`superseded_by`, `source`, `resource`, `computation`, `executor`, `attester`). A
  URL, a scope descriptor (`all queries in project X`), or a dangling path is not an edge.
- **Resolution follows §6**: scheme means external; `/` resolves from the bundle root (the entry's
  own scan root, then each root of its kind); anything else from the source file's directory.
  Targets are URI references: percent-escapes are decoded and `<angle>` destinations unwrapped;
  extension-less values probe `.html` then `.md` (OKF-HTML rule 6).
- **The v0.2 fallback is version-gated (§6.2, §12.1).** A path field that misses from its own
  directory is retried from the bundle root only when the bundle's root `index.md` declares
  `okf_version` 0.2 or earlier, or no version.
- **Broken links are data, not errors** (§6.1): an unresolved target stays with `broken: true`, and
  `targetState` tells `missing` (knowledge not yet written) from `non-concept` (a file exists but
  is not a catalog concept: an asset, a reserved `index.md`, a file outside every root).
- `LinkGraph.rebuild` mirrors `CatalogCache` invalidation: per-file `{mtimeMs, size}` fingerprints
  skip unchanged files, and cache entries for vanished files are dropped. `/okf-reload` invalidates
  both memoized promises and rebuilds catalog + graph from disk.
- `toMermaid` ranks nodes by degree (highest first, ties broken by path), caps nodes at 40, draws
  each distinct edge once and only between selected nodes, and caps drawn edges at 120.

## Knowledge graph and ontology

| Carrier | Read by | Edge fields |
| --- | --- | --- |
| OKF path field (§6.4) | `extractPathFields` at graph build (frontmatter of the same read) | `carrier: "path-field"`, `kind` = field predicate, `field`, `kindSource: "field"` |
| PGM link title, YAML flow mapping | `parseLinkTitle` (`yaml` parses the mapping) | `kind` = normalized `type`, `props` = the mapping, `kindSource: "title"` |
| `token: context` title | `parseLinkTitle`, only when the token is a known predicate | `kind`, `props: { context }`, `kindSource: "title"` |
| HTML `rel` | `kindFromRel` | `kind` = first known token, `rel` kept, `kindSource: "rel"` |
| `relations:` / `relationships:` list | `extractRelations` (mapping entries, JSON strings for OKF-HTML metas, bare path strings) | `carrier: "frontmatter"`, `kind`, `props` = entry, `field`, `kindSource: "entry"` |
| plain link | as in Phase 0 | no `kind`, never a default predicate |

- **Vocabulary** (`src/vocabulary.ts`): `normalizePredicate` folds case, `-`/`_` and camelCase and
  maps aliases (`isPartOf` → `part_of`); `PredicateDef` carries a description written for agents,
  a `symmetric` flag, an `inverseOf`, an optional IRI and its `source` (`okf-v0.3` for path-field
  predicates, `okf-god` for the starter relations, `declared` for a bundle's own schema, Phase 2).
  `isKnownPredicate` gates the `token:` title and `rel` carriers, so "Figure: the schema" never
  becomes an edge type; an unknown `type` in a PGM mapping is kept as written.
- **Ontology** (`src/ontology.ts`): `discoverOntology(entries, graph, { bundles, vocabulary })`
  counts classes (OKF `type`, `(unknown)` for type-less concepts), predicates (count, resolved,
  carriers, observed from/to types, declared flag), untyped links, sections (root-relative
  directory with subsections), hubs (degree desc, path asc) and orphans. `describeOntology`
  renders the overview or one type/predicate. `okf_schema` and `/okf-types` expose it; the
  memoized promise is invalidated with the catalog and graph.
- **Traversal** (`src/traverse.ts`): `neighborhood` is a breadth-first search under a `TraverseOptions`
  filter; `via` names a predicate, `"link"` the untyped links, or nothing for every edge; an edge
  whose predicate is declared as the inverse of the requested one is traversed in the opposite
  direction. `depth` is clamped to 1–3 (`MAX_DEPTH`). Non-current concepts are traversed through
  and filtered from results by `current` (default true). `shortestPaths` walks edges in either
  direction and returns every minimal chain; `impact` is the reverse closure (direction `in`,
  depth 3); `treeAround` derives siblings, the parent section and subsections from `section`.
- **Rendering**: `toMermaid(maxNodes, { typed })` draws `A -- predicate --> B` once per distinct
  pair and predicate; the ASCII overlay names the predicate in parentheses.

### Declared vocabulary, diagnostics, export, projection

- **Declared vocabulary** (`loadVocabulary` in `src/vocabulary.ts`): `type: Edge Type` and
  `type: Class` concepts are re-read (frontmatter only, so the catalog stays lean) and merged over
  the starter vocabulary; the root `index.md` supplies `x-okf-god-prefixes` and `x-okf-god-base`.
  `PredicateDef` gains `from`/`to`; `uri` CURIEs are expanded through the prefixes. Duplicate
  declarations and unknown inverses are recorded in `Vocabulary.diagnostics`, never thrown.
  `ensureVocabulary()` memoizes it beside the catalog, and the graph, the ontology and
  `okf_query` all use the same instance, so a declared predicate is known everywhere at once.
- **Flat keys** (`extractFlatRelations`): a frontmatter key that names a known predicate and points
  at concept paths is a carrier (`feeds_into: [/tables/events.md]`); OKF's own keys and the path
  fields are reserved so `resource: /tables/x.md` yields one edge, not two.
- **Diagnostics** (`diagnose` in `src/ontology.ts`): `unknown-predicate`, `direction-violation`
  (against declared `from`/`to`, counted per offending type), plus the vocabulary diagnostics.
  Surfaced by `okf_schema` (`diagnostics: true`) and `/okf-types --check`; advisory only.
  `/okf-doctor` (`src/doctor.ts`) is the third surface: it splits the same list by code into
  three sections of its report, beside the OKF type pairs untyped links connect, the
  documentation concepts without a `type` (docs only), the schema concepts without a
  `description`, the predicates no edge carries, the orphaned documentation (docs only), the
  broken links and the stale concepts. It reports, never fixes — a command, not a tool: it
  writes nothing.
- **Export** (`src/export.ts`): one projection model (a vertex per concept keyed by a Concept ID
  that is unique across bundle roots; one edge per source/predicate/target with its occurrence
  count) rendered as `json` (lossless occurrences), `mermaid`, `jsonld` (inline context, IRIs for
  every predicate), `ntriples`, and `arcadedb` (SQL script: vertex types `EXTENDS Concept`, edge
  types, `TRUNCATE TYPE … UNSAFE`, vertices, edges). `/okf-export` writes a file.
- **Projection sync** (`src/arcadedb.ts`): `readArcadeConfig` reads `graph.backend = "arcadedb"`
  from `.pi/okf.json`; secrets only from the environment. `syncToArcade` checks
  `GET /api/v1/exists/{db}`, creates the database (`POST /api/v1/server`, `create database`),
  applies the schema as one `sqlscript`, clears the previous projection (`DELETE FROM Concept`,
  polymorphic), and bulk-loads NDJSON through `POST /api/v1/batch/{db}` (vertices first, edges
  referencing the same payload's ids). Verified on a live 26.11.1 server; its grammar puts
  `IF NOT EXISTS` after the type name.

### Contract and gate

- **Scaffold** (`src/scaffold.ts`): `proposeScaffold` decides root (explicit, else the doc root with the
  most concepts), section (validated relative path), name (explicit, else `slugify(title)`; reserved and
  colliding names fail with suggestions; case-only twins warn), type and format as above.
  `renderScaffold` emits the skeleton, shaped by the type in Markdown (an `Edge Type` draft declares
  `from: []` and `to: []`, a `Class` draft a synonyms section; OKF-HTML keeps the generic skeleton).
  `okf_scaffold` resolves `links` through the catalog — a string, or `{ target, predicate }`, whose
  predicate `settleLinks` checks against the vocabulary the handler already loads: a known one whose
  declared `from` excludes the concept's type refuses the call before anything is built or written,
  an unknown one is kept under its normalized spelling with a warning — and renders a predicated link
  as a PGM title (an HTML `rel`). With suggestions on (`suggest`, 5 by default, 0 for none), the
  handler, past every refusal and the existing-file check, builds the lazy graph, hands `suggestLinks`
  the vocabulary, the catalog and the typed edges (`siblingEdgesOf`) of the proposal's same-type
  siblings, and prints the block after the header (`Predicates a <type> may emit: …`, then one line per
  suggestion), between two blank lines; without a block the text is today's. A failed build costs the
  suggestions only, with one `note:` line. Links are written relative to the new file,
  and the file only with `write: true`, after `stat` proves it absent; a write invalidates the caches
  so the next call reads the new concept. The default `generated.by` is `pi/<ctx.model.id>` (the
  session's model) or `pi/unknown`.
- **Check** (`src/check.ts`): the same readers the graph uses (`parseFrontmatter`, `parseHtmlMeta`,
  `extractLinkOccurrences`, `extractHtmlLinkOccurrences`, `extractRelations`, `parseLinkTitle`) applied to
  one file against the live catalog, vocabulary and roots; targets resolve as §6 does (catalog first,
  then the file system, so a README outside the roots is a non-concept, not a broken link). Findings
  carry a line number where the key or the link sits.
- **Write-time check** (the second step of the `tool_result` handler, `src/index.ts`): the same check runs
  by itself after pi's `write` or `edit` tool returns, through the one core `okf_check` and
  `/okf-check` share (`checkText`), so no rule, code or severity is added. It applies when the call did
  not fail and its path is a cataloged doc, or a `.md` file under a documentation root that is not a
  reserved name (`index.md`, `log.md`); skill and agent files (they never carry `type`), a `.html`
  file that is not cataloged, a file outside the documentation roots and every other tool are left
  alone. The user sees one notification: what `/okf-check` prints without its `info` lines — errors
  and warnings with their line, infos counted in the header — `warning` when a finding is an error or
  a warning, else `info`. It advises and rescans nothing: the file, the tool result and the catalog
  are untouched, the handler returns nothing pi could apply, and a concept written in the session is
  cataloged only at the next `/okf-reload` (until then a link to it is an info, `link-non-concept`, not
  a warning). A failure anywhere in the step is one `warning` naming the file and the error, never a
  throw.
- The two compose with upstream `okf-generate`, which owns authoring; see
  [doc-generation-and-artifact-forger.md](https://github.com/nsanta/okf-god/blob/main/docs/research/doc-generation-and-artifact-forger.md).


## Usage tracking and persistence

```mermaid
flowchart TB
    subgraph sources["Usage sources (six)"]
        A["a read through okf, every view<br/>source okf_read: the hidden tool's name, kept<br/>returned: the complete text it returns<br/>whole file: rawChars (the reader's, or the section index's)"]
        B["native read of a cataloged skill, doc or agent file<br/>(skill_read / agent_read / doc_read)<br/>whole-file read: the entry's rawChars, saved 0"]
        C["bash-shaped call naming cataloged files<br/>(bash_read)<br/>whole-file read: the entry's rawChars, saved 0"]
        D["agent-shaped call naming an agent<br/>(agent_spawn)<br/>not a read: no numbers"]
    end
    A -->|recorded once its text is assembled| RU
    B -->|tool_result: one call, its files in order| RU
    C -->|tool_result: one call, its files in order| RU
    D --> RU
    RU["recordUsage(events, ctx): the one recording path"]
    RU --> REG["UsageRegistry.recordCall<br/>credit gate; events newest first"]
    RU --> AE["pi.appendEntry('okf-god:usage', event)<br/>one per recorded event (best-effort, never throws)"]
    RU --> W["setWidget(id, lines, { placement: 'belowEditor' })<br/>hidden (undefined) when total is 0"]
    AE --> SE[("session entries")]
    SE -- "session_start, before first widget render" --> RB["getBranch() replay:<br/>filter type=custom, customType='okf-god:usage',<br/>isUsageEvent guard → record(); appends nothing"]
    RB --> REG
    RB --> W
    REG --> L["ledger() → ledgerLine():<br/>saved X / Y tokens (Z%)"]
    L --> U["/okf-usage: the popup's summary line,<br/>or under the counts line without a UI"]
```

- **What a booked read carries.** `tokensReturned` and `counterfactual`, both or neither, each an
  estimate of characters ÷ 4 rounded down (`estimateTokens`, the ledger's one measure — no
  tokenizer). A read through `okf` (booked under the `okf_read` source, the hidden tool's name): the
  complete text it returns (summary, `Links:` line, blank line, body,
  truncation marker) against the whole file as it sits on disk — frontmatter block and markdown
  syntax included, raw markup for OKF-HTML — taken from the one read `readResource` already makes
  (`rawChars`). Its `auto`, `skeleton`, `outline` and `section` views are booked the same way: the
  text each returns, report included, against the whole file's length, which the section index
  carries from its own read (`EntryIndex.rawChars`). A native or bash read is a whole-file read: both numbers are the character length
  the catalog scan recorded for the entry (`CatalogEntry.rawChars`), so `saved = 0`; a native read
  with `offset` / `limit` is booked the same way, because the hook cannot see what the tool
  returned. `agent_spawn` is not a read and carries no numbers.
- **Credit rules (`recordCall`).** A file is identified by its path, and its counterfactual is
  credited **once per session**, by the first call that surfaces the path. A read is booked only
  when all three hold: it is among the first 8 reads of its call (`LEDGER_MAX_FILES_PER_CALL`); its
  path was not surfaced yet, by an earlier event of the session or by an earlier read of the same
  call; both numbers are present. Every other read is recorded without its numbers — it still
  counts as usage and surfaces its path, and is never credited later. So a second read of a
  file books nothing; a file first read natively or through bash is never credited, that read
  having taken the credit with `saved = 0`; the 9th and later files of a large call stay out of the
  ledger. A call that credits nothing still records its reads.
- **Aggregates, derived like the counts.** `ledger()` sums the booked reads — one booked event per
  path, so a replayed copy counts once — and stores nothing beside the events: `saved =
  counterfactual − tokensReturned`, never clamped (a header heavier than its file shows a negative
  saving); `efficiencyRatio = saved / counterfactual`, or `0` when nothing was credited.
- **Under-reporting by design.** The `tool_call` and `tool_result` handlers open no file for the
  ledger: they use the length the scan already holds, so a file deleted since the scan still books
  its scan-time numbers, and an entry without a recorded length books nothing. The numbers are an
  estimate, and they never enter a tool result or a `details` object: the read operation's `details` stays
  `{kind, name, path, truncated}` and its text has no savings line.
- **Persistence and restore.** The numbers ride the `okf-god:usage` session entries. `isUsageEvent`
  drops a malformed pair — one number alone, a negative, a fraction, a non-finite value — as it
  drops any invalid payload. The `session_start` replay keeps its mechanism (the active branch
  only, the registry's plain `record`, nothing appended) and rebuilds both the sums and the
  surfaced set from the replayed events: a file booked before a resume is not credited again, a
  double replay leaves the aggregates unchanged, and an entry without numbers — including one
  written before the ledger existed — still counts as usage and marks its file surfaced.
- **Display.** `ledgerLine` formats the sums as `saved X / Y tokens (Z%)` — X is `saved`, Y is
  `counterfactual`, Z a whole percent, rounded and possibly negative — or as nothing when both sums
  are 0. `/okf-usage` passes the line to the popup (after the rows and the scroll indicator, before
  the close hint); without a UI it places the line directly under the counts line, ahead of the
  recent events that the 1,200-character cap can cut. The below-editor widget is unchanged.
- The `tool_call` handler is `async` and awaits catalog lookup so `pendingReads` is settled before
  the matching `tool_result` can fire; `tool_result` deletes the map entry and records the call's
  files, in the order listed, only on success. That is the handler's first step and the only one that
  touches `pendingReads`; it completes synchronously, before the handler's first `await`. The second
  step is the write-time check ([Contract and gate](#contract-and-gate)), with its own guard and its
  own single notification, so a failure in one step neither skips nor changes the other.
- Agent spawns resolve the input name against cataloged agents; an unmatched name is still
  recorded (with an empty path) so usage never silently disappears.
- `session_start` refreshes `cwd` from `ctx.cwd`, replays **only the active branch** (`getBranch()`,
  never abandoned branches), and renders the widget afterwards — so restored counts are visible in
  the first render.
- The widget line reads `OKF ▸ N skills · N docs · N agents (this session)`; counts are distinct
  resources per kind, so re-reading the same skill does not inflate it.

## Key decisions and trade-offs

| Decision | Rationale / trade-off |
| --- | --- |
| `sources` (§5.1) not retained at scan | Keeps the catalog frontmatter-only and small regardless of bundle size; the read operation reads the block once, in the reader (`readResource` returns it as `frontmatter`), builds its summary header from that parse and sends the body without the block. |
| The ledger credits a file at its first surfacing, not at its first booking | The simpler rule to state and the rarer corner to hit: a path surfaced without numbers — beyond a call's first 8 reads, with an unknown length, or by an entry written before the ledger — is never credited later. It never over-reports `saved`; it can show a higher percentage than a ledger that also puts a later whole-file read of such a file into its denominator. |
| Search predicate split (identity exact vs prose prefix) | Keeps "test" from double-crediting "tests" via two fields at once; the set is contract-derived and pinned by `tests/search.test.ts`, documented in `src/search.ts`. |
| `/okf-graph` degrades to a bounded notify | pi 1.2.0 command handlers return `Promise<void>` (no model-facing return channel), so the Mermaid source is surfaced via `ctx.ui.notify`, text-capped at 1200 chars. |
| Tool results carry `details` `{kind, name, path}` | Programmatic consumers (and codemode) get stable structured identity alongside the model-facing text. |
| Reserved filenames skipped everywhere | OKF §3.1 `index.md`/`log.md` are navigational, not concepts; skipping them at the walker keeps them out of every kind uniformly. |
| Memoized promises reset on rejection | A transient scan failure does not poison the session; the next tool call retries from scratch. |
| Reviewer model selection | User-owned host-side configuration with no ambient fallback — a process concern, not this repository's concern; noted here only to record the boundary. |
| Type-less markdown stays indexed | OKF v0.3 §3.2 lets a consumer skip a `.md` without `type`; pi skills and agents never carry `type`, so okf-god indexes them as generic concepts and shows `type: unknown`. A strict mode can follow if a bundle needs it. |
| Malformed `stale_after` is not fresh | v0.2 read an unparseable value as never stale; v0.3 §5.5 says a consumer MUST NOT treat it as fresh. The summary says `malformed` so the model knows why. |
| Unresolved targets are classified | §6.1 tolerates unresolved links; `missing` (not yet written) and `non-concept` (exists but not indexed) get different labels so the model does not chase a README as a missing concept. |
| Trust tiers are self-declared, not signed | `verified: human:<id>` in a concept's own frontmatter is an assertion by the file, not proof: any writer can claim `human-reviewed` and consumers cannot distinguish it from a real sign-off. okf-god reports the tier the file declares and never treats it as an authorization; signing or a trusted-key registry is out of scope. |
| Issue text is untrusted model input | The factory feeds GitHub issue bodies, comments and review feedback into agents, and a forged `report.html` is a projection of that text: the report validator escapes issue lines against `PROSE_TAGS`, rejects unpinned CDN tags and unbalanced `<script>` tags, and the dashboard serves reports under a sandbox CSP. Branch code is untrusted too: the gate installs with `--ignore-scripts` and runs the checks and `git` with `GH_TOKEN`, `GITHUB_TOKEN`, `OKF_ARCADEDB_*`, agent sockets and npm tokens removed from the environment. |
| Trust tiers can only go down | Counting only verifications at or after `generated.at` (§5.3) means an agent edit after a human sign-off lowers the tier to at most `machine-confirmed`, the safe direction; no fallback is needed. |
| Typed carriers are read, never chosen | OKF defers typed relationships; rather than bet on one spelling, every carrier is normalized into the same edge, each tagged with its carrier. Authoring guidance still favors the carriers that are valid OKF today (path fields, PGM titles, HTML `rel`). |
| A `token:` title must name a known predicate | Otherwise any "Figure: the schema" title would become an edge type. Unknown predicates still arrive through PGM mappings and `relations:` entries, where the intent is explicit. |
| Emergent before declared | The ontology is discovered from what the bundle already says (types, predicates, sections), so it is useful with zero authoring; declared vocabularies (Phase 2) add validation and grounding on top. |
| Non-current concepts are traversed through, left out of results | A deprecated concept may still be the only bridge to a current one; `okf_query` follows it but does not list it unless `current: false`. |
| The projection replaces, it does not upsert | A whole-graph replace (`DELETE FROM Concept`, then one batch) converges to the files with no id-mapping bookkeeping, and at these sizes it is sub-second. Incremental upsert can come with a stable-id scheme. |
| Secrets never come from the config file | `.pi/okf.json` is committable; the ArcadeDB token/password are read from `OKF_ARCADEDB_TOKEN` / `OKF_ARCADEDB_PASSWORD` at call time. |
| Export scripts `TRUNCATE`, sync `DELETE` | On a live server, `DELETE FROM` inside a mixed DDL+DML script resolves its type before the script's own DDL lands, so the standalone script truncates each vertex type (`UNSAFE`, not cascading); the sync deletes in a separate, polymorphic command. |
| Concept IDs are made unique across bundles | An OKF Concept ID is bundle-relative; two roots can both hold `notes.md`, so colliding ids get their bundle directory as a prefix (`docs/notes`, `typed/notes`). |
| Markdown is canonical; OKF-HTML is an exception | Owner decision (2026-11-29): the OKF spec, its skills and every other consumer read Markdown; OKF-HTML stays a per-document exception and an export target. The scaffold therefore defaults to Markdown, and okf-god does not orchestrate a renderer (a renderer, if ever, is selected explicitly per call or in config). |
| A bundle is bounded input | Every bundle file is read through `readTextBounded` (`MAX_DOC_BYTES` = 2 MiB): the scan skips a larger file, the reader cuts it and adds a marker, the section index yields an empty index, and `okf_check` reports an `oversize-file` warning. A clone with a multi-gigabyte `.md` cannot pull more than the cap into memory. |
| Project config never redirects credentials | `.pi/okf.json` is untrusted (it ships with the repo) while the ArcadeDB token/password come from the environment: the URL must be `https://` unless loopback, and the database name must match `ARCADEDB_DATABASE_NAME`, so a repo cannot exfiltrate the token or inject SQL into `create database`. |
| Writes never overwrite | `okf_scaffold` creates with `O_EXCL` (`flag: "wx"`) so the stat-then-write gap cannot replace an existing or symlinked concept; `/okf-export` refuses an existing target unless `--force`. |
| The dashboard is a loopback-only, read-only view | It binds `127.0.0.1`, rejects a `Host`/`Origin` that is not loopback (DNS rebinding), checks every served file with `realpath` containment (symlinks cannot escape `factory/`), lists no symlinked job files, and sends CSP + `nosniff` + `X-Frame-Options: DENY` + `Referrer-Policy: no-referrer`; the dashboard bundle gets `default-src 'self'`, while generated reports (charts, inline styles) run in a `sandbox` opaque origin so a forged report cannot read the `/jobs/` listings. |
| Scaffold proposes, it never authors | The skeleton carries a placeholder body and only the metadata the bundle or the caller supplied; nothing is guessed (`stale_after`, sources, verification). The content remains the author's responsibility under `okf-generate` rules. |
| Graph and writing tools are deferred; the lookups are one declared tool | `okf_links`, `okf_schema`, `okf_query`, `okf_map`, `okf_scaffold` and `okf_check` are declared only when activated (`--tools +name`, `defaultTools`, `tool_search`), because declarations are paid in every prompt of every session; pi's system prompt lists only active tools, so a default session gets no hint of the deferred tools and the slash commands are the always-on route. The declared tool, `okf`, is pinned at 2,192 chars (≈548 tokens; 2,218 before `find` and read's `query`, whose descriptions were rewritten shorter to pay for them; 2,415 ≈ 604 for the three lookup tools it collapses, 2,074 before their `maxTokens`, `auto` and `skeleton` additions, which cost exactly 341 chars, 1,822 before the `scope` parameter, which costs exactly its 252 schema chars, 1,448 before `view` and `section`, which cost exactly their 374, 1,381 before `links`; ≈1,060 with six declared tools; ≈1,930 tokens before 0.1.3) by `tests/wiring.test.ts`. |
| One `okf` tool with an `operation`; the three lookups stay registered, hidden | The three declared lookup tools cost 2,415 chars (≈604 tokens) per request; their union as one tool costs 2,218 (≈555): two names, descriptions and snippets disappear, and `operation` (its 112-char schema and the 108-char description saying which parameters each operation takes) and the descriptions `current` and `name` gain take a little back. It costs a parameter on every call and hides the verb from the model's first glance, so it was taken only after the deferral above left the residual cost dominant (issue #10). Every hint that names the next call is built where it is built, in the calling tool's form — `okf_search`, `okf_read` and `okf_list` pass their own names, `okf` passes `okf { operation: "read", … }` — so no result text is rewritten and a document that quotes an old hint comes back as it is. The old tools stay registered with `exposure: "hidden"`: pi has no way to unregister a tool, an un-hidden tool must work as it did, and they are the reference the parity test compares `okf` against (equal text and `details` once their hints take the `okf` form, equal usage events). Removing them is a follow-up that needs the same escalation. |
| Sections are not concepts | A heading-delimited section is a view of one file, not a node of the knowledge graph: the section index lives beside the catalog (a lazy per-entry memo in `src/reader.ts`, parsed by the pure `src/sections.ts`), never in `CatalogEntry`, the link graph or the vocabulary, and is built only when the read operation runs a view other than `full`, the search operation runs with `scope: "body"` or `okf_map`'s outline walk asks for a shown entry — lazy like the graph, `{mtimeMs, size}`-fingerprinted like the catalog, so scan-time cost stays frontmatter-only. Markdown sections are ATX-only and HTML sections flat in v1; a follow-up can read `<hN>` levels without touching the catalog. |
| Body search is opt-in, reads every pool entry, and keeps the maximum | The default search scope scores the catalog alone, so the prompt-paid default never reads a body. `scope: "body"` asks the memo for each pool entry's index — one read per entry on the first body search of a session, one stat each after — with no prefilter (one would need the very text it avoids reading) and no cap; at the largest real bundle (~130 files) that is milliseconds once. An entry's score adds the highest score among its sections, not a sum, so a document whose many headings repeat one word does not outrank the one precise section; and only a section's heading path and first sentence are scored, so a fact buried further down still needs `okf` with `operation: "read"`. The label and range are printed on the line the model reads and not added to `details`. |
| `auto` is the default view | The outline alone can miss and a whole-file read is ten times too much: with `view` unset, a read sends the header, the outline and the opening text (the preamble and the first heading section) within a 6,000-character budget, so one call shows the document's shape and its start, and the sections after the cut are one `section` call away. The full view stays one explicit `view: "full"` away and byte-identical; a document without a heading is sent as the full view sends it, since there is nothing to outline. |
| A cut is reported, never pointed at pi's `read` | Only the full view's marker names the file path. Every other view that leaves text out ends with a report of what was left out and the `okf { operation: "read", … }` call that gets it — the exact `section` values, bounded like the outline, then `view: "full"` — because a budget without a report sends the model to the whole file, which is the leak the section views exist to close; and the report sits outside the budget so the outline is always present. |
| The budget is one cap in characters per call | `maxTokens` (characters ÷ 4) and `maxChars` resolve to one character cap, the smaller when both are valid, defaulting to the view's (6,000 for `auto`, 12,000 for `section`, 20,000 for the rest): one rule to describe and to declare, and `full` stays byte-identical for every call that passes no `maxTokens`. The line views keep whole lines — a half line is harder to reason about than a clear stop — and a first line longer than the cap keeps nothing. |
| One budget for the whole map, coverage before depth, a cut reported | `okf_map` spends one cap (`maxTokens` × 4 characters, 6,000 by default, the rule a read uses) on the whole page — header, concept lines, outline blocks and the `truncated` line included — and pays every concept line before any outline: a session that only needs orientation gets every name that fits (every name of a 128-concept bundle fits the default budget, in about 4,800 characters), and a cut among the names leaves the remainder unused rather than trading names for depth. Outline blocks print whole or not at all, since a partial outline reads as a complete one, and the walk stops at the first block the remainder refuses (one read per call may belong to a block it does not print). A cut is reported with the call that lifts it — a larger `maxTokens` — and the per-entry `… and N more sections` line is no budget cut, since a larger budget would not lift it: `okf { operation: "read", view: "outline" }` would. The map records no usage and books nothing, so it cannot lift its own ranking; its lines are `okf` read paths and its outline labels that call's `section` values. |
| The gate is advice before the fact | `okf_check` reports what a consumer would trip over, with the rule and section quoted, and modifies nothing; `error` means the file would not be a concept, `warning` that a consumer would misread it, `info` is advice. |

## pi API notes (v1.2.0, verified against the installed `.d.ts`)

- `ToolDefinition.execute(toolCallId, params, signal, onUpdate, ctx)` →
  `Promise<AgentToolResult<TDetails>>`; results are `{ content, details }`.
- `pi.appendEntry(customType, data?)` is **positional** (`appendEntry<T>(customType: string,
  data?: T): void`).
- `registerCommand` handlers are `(args: string, ctx) => Promise<void>`;
  `getArgumentCompletions` returns `AutocompleteItem[] | null` (items are `{ value, label }`) or a
  promise of the same.
- `session_start` carries `reason` (plus an optional `previousSessionFile`); the working directory
  comes from `ctx.cwd`, and session history is read via
  `ctx.sessionManager.getBranch(): SessionEntry[]`, where persisted custom entries are
  `CustomEntry { type: "custom", customType: string, data?: T }`.
- `ctx.ui.setWidget(key, content: string[] | undefined, options?)` with
  `placement: "aboveEditor" | "belowEditor"`; passing `undefined` content hides the widget.
- `exposure` (verified in pi 1.7.0): a `direct` tool is active on registration; a `deferred` tool is
  registered but inactive — not declared, not listed by codemode though a codemode script can call it,
  found and made active by `tool_search` (itself `defaultActive: false`); a `hidden` tool is
  registered but unreachable — never declared, activation has no effect (`--tools +name`,
  `defaultTools` and `setActiveTools` ignore a hidden name), `tool_search` cannot find it and
  codemode cannot call it. The system prompt lists `promptSnippet`s and `promptGuidelines` only for
  active tools.
- `tool_result` (verified in pi 1.7.0) carries the call's arguments back in `event.input` (`write`:
  `{ path, content }`; `edit`: `{ path, edits: [{ oldText, newText }] }`), beside `toolName`,
  `toolCallId`, `content`, `details`, `structuredContent` and `isError`. pi awaits every handler and
  applies what it returns to the tool result (`content`, `details`, `structuredContent`, `isError`,
  `usage`); a handler that returns nothing leaves the result alone, and a handler that throws is
  reported, not propagated. `ctx.ui.notify(message, "info" | "warning" | "error")` shows a
  message to the user in the terminal, never to the model.

## Test strategy

- **Pure modules** (`frontmatter`, `trust`, `catalog`, `search`, `reader`, `sections`, `graph`, `usage`, `map`, `limits`, plus
  the `okf-fields` catalog-field suite) are unit-tested against `mkdtemp` fixture trees — no
  global filesystem state, each test builds and owns its directories.
- **Wiring** (`tests/wiring.test.ts`) installs the factory against a mock `ExtensionAPI`
  (captured tools, commands, event handlers, `appendEntry` calls, and UI calls) and drives tools,
  commands, and events end-to-end.
- **Write-time check** (`tests/write-check.test.ts`) loads the factory the same way, per test, with
  a fresh temporary workspace as the session's working directory, and drives the one `tool_result`
  handler to completion: the trigger (a successful `write` or `edit` with a path, nothing else), what
  qualifies (a cataloged doc or a `.md` under a doc root; not a skill, a non-cataloged `.html`, a
  reserved name), the text (errors and warnings with their line, infos counted, never listed), the
  level, the one-warning failure mode, and that nothing is rescanned or booked.
- **Conformance** (`tests/conformance.test.ts`) reads the vendored spec
  (`tests/fixtures/okf-v0.3-SPEC.md`, pinned by SHA-256 to one upstream commit, beside its license)
  and `docs/okf-v0.3-conformance.md`: it extracts every normative sentence of §3–§12 and Appendix B
  with the repo's own `maskCode` and `parseSections`, and fails, naming each offender, when a sentence
  has no row, when a row's sentence, clause or order is not the extractor's, or when a row cites a test
  file, an `it` name or a `src/` module that does not exist.
- Current state: `npm test` and `npm run typecheck` (`tsc --noEmit`, strict) are clean; the runner
  prints the test count — the one place it is written.
- Known non-blocking advisories from the approved native review — all informational, tracked as
  follow-up hygiene (line numbers as of this revision):

  | Advisory | Location |
  | --- | --- |
  | Agent-detection regex breadth: `/subagent\|agent/i` may over-match tool names containing "agent" | `src/index.ts:555` |
  | Config-gap tolerance: a kind absent or empty in `okf.json` silently keeps its default roots | `src/roots.ts` (`resolveRoots`) |
  | `pendingReads` map growth: entries for tool calls whose `tool_result` never fires are never cleaned | `src/index.ts:53` |
  | Resolve fallback: relative native-read paths resolve against the module-level `cwd` | `src/index.ts` (`resolveMaybeRelative`, ~616–622) |
  | Stale cwd: module `cwd` is captured at factory time and refreshed only on `session_start` | `src/index.ts:49`, `:529` |
  | Test-order coupling: the `/okf-reload` test counts fixtures written by earlier tests in the same file | `tests/wiring.test.ts` (~212–228) |
  | **WARNING** — pending-reads race: detection relies on the `tool_call` handler settling before `tool_result`; it is awaited today, but this is the sharpest edge of the design | `src/index.ts` (~578–614) |
