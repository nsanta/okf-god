---
type: Research
title: Knowledge graph and ontology layer for okf-god
description: Research into adding a typed knowledge graph and a three-layer ontology to okf-god, grounded in OKF v0.3, upstream proposals and prior art; ends with a recommended design and a phased roadmap.
tags: [research, knowledge-graph, ontology, typed-relationships, okf-v0.3]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-11-25T15:09:42Z" }
---

# Knowledge graph and ontology layer for okf-god

*Research note. Status: **draft**, agent-written, not human-reviewed. Local evidence was gathered on
2026-11-25 against `main` @ `70f9290`; upstream sources are listed in [§9](#9-sources). The
current design it builds on is [architecture.md](../architecture.md) and the
[README](../../README.md).*

## 0. Summary

- okf-god already has a **link graph** (OKF §6): untyped, directed edges from markdown and HTML
  links, with backlinks and bounded renderings. It is not yet a *knowledge graph*: edges carry no
  predicate, no properties and no lifecycle meaning, and nothing traverses beyond one hop.
- **OKF v0.3 shipped 18–19 November 2026** in a new standalone organization. It **defers typed
  relationships** (§12.2) and tells producers to experiment with links, path fields and extension
  keys. It also added what an ontology layer needs: path-field edges (§6.4), `superseded_by`
  (§5.4), bundle metadata in the root `index.md` (§8.1) and `x-<producer>-<name>` extension keys
  (§4.1). okf-god targets v0.2.
- The community has **six competing carriers for typed edges and no agreement** (path fields, two
  link-title conventions, HTML `rel`, frontmatter lists, flat keys). Field evidence from a
  230-concept bundle: **untyped links added no measurable retrieval value; a small closed typed
  vocabulary did**, with zero fabricated edges on negative-control questions.
- **Recommendation.** Read every carrier and normalize to one internal edge model. Author with the
  carriers that are already valid OKF today (v0.3 path fields, PGM link titles, HTML `rel`). Build
  the ontology in three layers (emergent, declared vocabulary, external grounding). Add
  `okf_query` and `okf_schema` tools with lifecycle-aware traversal. **Measure** the gain with
  typed and negative-control suites in `bench/`. Add no graph database by default: the largest real
  bundle on this machine is 107 concepts. **ArcadeDB** is the server-side option when a cross-bundle,
  searchable or shared graph is wanted ([§3.1](#31-storage-and-query-backend)).

## 1. Baseline: what okf-god has today

| Aspect | Today | Where |
| --- | --- | --- |
| Nodes | Catalog entries (frontmatter only); OKF `type` kept as `okfType` | `src/catalog.ts` |
| Edges | Markdown `[]( )` links and HTML `<a href>`; **untyped**; deduplicated per target; broken kept | `src/graph.ts` (`extractLinks`, `extractHtmlLinks`, `LinkEdge`) |
| Traversal | One hop: `outgoing`, `backlinks`, `neighbors` | `src/graph.ts` |
| Rendering | Degree-ranked Mermaid and ASCII overlay | `toMermaid`, `src/graph-ascii.ts`, `src/graph-popup.ts` |
| Lifecycle | `status` kept raw, trust tier, staleness | `src/trust.ts` |
| Surface | `okf_links`, `/okf-links`, `/okf-graph` | `src/index.ts` |

The graph build reads every body once per session (cached by `{mtimeMs, size}`), so body-borne
carriers are available at graph-build time; frontmatter-borne carriers are already available at
scan time.

### 1.1 Probe: current behavior against v0.3 rules and typed carriers

Measured on 2026-11-25 by calling the real `extractLinks` / `extractHtmlLinks` under vitest:

| Input | Expected under v0.3 or the carrier's spec | Current result |
| --- | --- | --- |
| `[b](./b.md "{type: depends_on, since: 2024}")` (PGM) | edge with predicate `depends_on`, property `since` | target kept, **title discarded**, edge untyped |
| `[c](./c.md "joins-with: on id")` (OKF #101) | predicate `joins-with` | title discarded |
| `[d][dref]` with `[dref]: ./d.md` | a link (v0.3 §6.1: reference-style links are links) | **missed** |
| `[e][]` with `[e]: ./e.md` | a link | **missed** |
| `[[f]]` | not a link | correctly ignored |
| `[g](my%20g.md)` | percent-decoded to `my g.md` (v0.3 §6 "Identifiers") | kept raw, never decoded |
| `[h](<./h.md>)` | valid CommonMark destination | **missed** |
| `<a href="/x" rel="depends_on">` | `rel` is the standard link-type attribute | `rel` **discarded** |
| `superseded_by: /metrics/x.md` | path field, graph edge (v0.3 §5.4, §6.4) | **not extracted** (`buildEntry` has no such field) |
| root `index.md` frontmatter (`okf_version`, …) | bundle metadata (v0.3 §8.1) | **never read** (reserved name is skipped) |
| links inside fenced code blocks and inline code | not CommonMark links (v0.3 §6.1); a parser never produces them | **extracted as edges**. Indexing this note injects 5 phantom broken edges from its examples. A prose bundle is unaffected (yolp: 456 link targets, 0 phantom). |
| link to an existing file that is not a concept (`../README.md`) | valid link, "does not refer to a concept" (v0.3 §6.1) | reported as **(broken)**, same as a missing file |

### 1.2 Scale

| Bundle | Typed concepts |
| --- | --- |
| `~/projects/yolp/docs` | 107 (135 files carry `type:`; reserved `index.md` files and `99-archive/` are skipped) |
| `pi-elephant-goldfish/docs` (OKF-HTML) | 4 |
| this repo | 2 (`architecture.md`, this note) |
| bench sizes | S = 30, M = 120, L = 500 (scaffold) |

No bundle here carries typed edges yet (no link titles, no `rel`, no relation keys). An ontology
layer therefore starts from **zero authored edges**: the emergent layer is the realistic first
deliverable.

## 2. Upstream state: the decisive external facts

### 2.1 OKF v0.3 (released 18–19 Nov 2026)

| Change | Relevance |
| --- | --- |
| §12.2 **Typed relationships deferred**: "Use links, path fields (§6.4), and extension keys (§4.1) until the community agrees on one form." | An okf-god ontology is a *profile*, not spec compliance. Read tolerantly, never reject. |
| §4.1 **Extension keys**: allowed at any level; future versions never define `x-` keys; SHOULD be named `x-<producer>-<name>`. | Declared-vocabulary keys should be `x-` prefixed unless adopted upstream. |
| §6.4 **Bundle graph**: path fields that resolve to a concept are edges (`resource`, `sources[].resource`, `computation`, `executor.resource`, `attester.resource`, `superseded_by`). | A first set of spec-defined, typed-by-field edges okf-god ignores today. |
| §5.4 **`superseded_by`** with `status: deprecated`; unknown `status` is not current. | Lifecycle-aware ("in-force") retrieval becomes possible. |
| §5.3 **Only current verifications count** (`at >= generated.at`). | **Breaking.** `deriveTrustTier` counts every verifier today. |
| §6.1 Reference-style links are links; `[[wikilinks]]` are not. Links are never parent/child; only the tree is hierarchy. | Extractor gap; do not invent `parent:` keys. |
| §6 One resolution rule: scheme, then `/` from bundle root, else from the file's directory; percent-encoding; case-sensitive. v0.2 fallback allowed when `okf_version` ≤ 0.2 or absent. | Needs `okf_version` from root `index.md`. |
| §8.1 Bundle metadata in root `index.md` (`okf_version`, `title`, `description`, `license` + extension keys). | Natural home for an ontology declaration (prefix, namespace, vocabulary resource). |
| §11.2 Consumer rules: scalar = one-item list; unparseable `stale_after` is never fresh. | Two small behavior changes (see Phase 0). |
| Announcement: **use cases** (`usecases/` folders: boundary, linking convention, agent behavior, worked example) are the path to core adoption; "extension keys are the place to experiment. We'd like your proposals." | okf-god can author the knowledge-graph use case. |
| Official `okf-consume` skill | Follows links for definitions, joins and policies; follows `superseded_by`; filters to `stable` or `draft`. No typed relations. |

### 2.2 Competing carriers for typed edges

| # | Carrier | Example | Proposed in | Assessment |
| --- | --- | --- | --- | --- |
| A | Path fields | `superseded_by: /metrics/gross-margin.md` | v0.3 §5.4, §6.4 | Spec-defined semantics. Fixed field set, no domain predicates. **Valid today.** |
| B | Link title, YAML flow mapping | `[raw](/tables/raw.md "{type: derived_from, since: 2024}")` | PGM 0.4.0 §5.3 | Zero new syntax, occurrence-level, arbitrary properties, degrades to a tooltip, no key collision. Needs a body read; predicates unregistered. **Valid today** (non-PGM readers see a plain link). |
| C | Link title, `token: context` | `[c](/tables/customers.md "joins-with: on id")` | OKF #101 | Human-readable. Must be disambiguated from B. **Valid today.** |
| D | HTML `rel` | `<a href="/x.html" rel="depends_on">` | HTML standard; okf-god's OKF-HTML profile | Standard attribute built for link types. Token list only, no properties. |
| E | Frontmatter list | `relations: [{type: supported_by, target: /p.md, evidence: id}]` | OKF #11 (new repo, 19 Nov, no comments), #183, Discussion #261, LOKF | Carries evidence, attribution and kind; available at scan time. Spelling unsettled (`relations` vs `relationships`, `type` vs `predicate`). Valid only as an extension key. |
| F | Flat keys | `supersedes: […]`, `contested_by: […]`, `touches: […]`, `dependsOn: […]`, `reads/writes/supports: [ex:Term]` | #148/#195, #120, LOKF, #494 | Simple to author and grep. Open vocabulary reintroduces prose ambiguity; inverse aliases invite direction bugs. Valid only as extension keys. |

PGM's interoperability exercise authors the same four claims through A-style frontmatter and through B and confirms they project field-for-field; which carrier is authoritative "if the two disagree" is an **open upstream decision**.

### 2.3 Field evidence worth designing around

From the OKF #148 thread (production bundles, not speculation):

- **Civic records, 230 concepts** (jdpavley): a prose-only link let a direction error ship. In a 60-run retrieval evaluation "the untyped link graph never differentiated from a plain curated corpus". With typed, directed edges (`serves`, `supplies`, `funds`), cross-entity questions were answered and the graph produced **zero fabricated cross-entity edges** on negative controls. Lessons: **a small, closed, profile-defined vocabulary beats an open one** (9 asymmetric verbs plus one symmetric `related_to`); **one canonical direction per verb, no inverse aliases**.
- **Data Olympus** (ajdelaguila): lifecycle edges are **executable retrieval policy**: superseded guidance should be *excluded* from in-force retrieval, not merely reranked. Edges should target a stable concept identity, not only a path.
- **Lexenne / Throughline** (andrewcrenshaw, inkxel): `supersedes` (asymmetric, exclude) vs `contested_by` (symmetric, surface both, never pick a winner). **Exclusion follows affirmation**: a proposed supersession must not remove the incumbent. Upstream convergence: "two registered edges with the query-time semantics attached" matters more than the spelling.
- **LEAP** (robonaissance, OKF #11): `supported_by`, `contradicted_by` (with `kind`: conflict, change over time, exception, disagreement), `qualified_by`. Derivation, replacement and verification are already covered by v0.3 fields and should not be duplicated as relations.

## 3. Prior art outside the OKF spec

| Project | Model | What okf-god should take | Maturity (Nov 2026) |
| --- | --- | --- | --- |
| **smolbren** | Emergent ontology: `type` becomes the node label; any frontmatter key whose value is a wikilink becomes a typed edge; rebuilt on every index; `types` / `edges` commands with counts | The zero-authoring "L0" ontology and its compact counts view | small, independent |
| **Typed Graph Schema (TGS) 0.6** | Schema *notes* in YAML frontmatter (`schema`, `schemas`, `edgeTypes`, `prefixes`); edges declare `from` / `to` / `properties`; CURIE prefixes resolve to IRIs; maps to SHACL; validation is advisory and never removes nodes | Shape of the declared vocabulary; advisory-only validation; prefix handling | v0.6 (11 Nov 2026), single editor, Obsidian plugin |
| **Ontomark** | `type: class` notes with `subclass-of`; OWL 2 EL reasoning with *named refusals*; "models propose, the vault decides": an LLM suggests facts grounded against the existing vocabulary, with a quote as evidence, and never writes | The propose-and-accept loop for a later phase | Rust/WASM, active |
| **PGM** (Property Graph Markdown) | Semantic profile of OKF 0.2; one relationship occurrence per concept link; properties from a YAML flow mapping in the title; occurrence IDs; JSON and Cypher exchange; optional relationship-trust profile; "Prototype" notes listing permitted relationships per type | The edge model, occurrence preservation, relationship trust profile | 0.4.0 public draft (Sep 2026), single vendor, little adoption |
| **LOKF** v0.9 | OKF v0.2 as a LinkML schema: 11 named relation fields pinned to schema.org, DCTERMS, PROV-O and RDFS (`references`, `dependsOn`, `derivedFrom`, `isPartOf`, `isReplacedBy`, `relatedTo`, …) plus a generic `relations: [{predicate, target}]`; JSON-LD to RDF; SPARQL through Oxigraph | A ready, IRI-grounded relation vocabulary for external grounding and export | v0.9.0 |
| **okf-schema** | `type` selects a JSON Schema in `_schema/`; lint materializes `links` / `backlinks` into frontmatter | Optional per-type validation; okf-god derives link metadata at read time instead | v0.18.1, Python |
| **Breadcrumbs / Dendron** (Obsidian) | Typed links through frontmatter (`up`, `down`, `next`) and hierarchical schemas | UI precedent for typed hierarchies | mature, not OKF |
| **GraphRAG-style** (kgmd, cortez, dotMD, Lattice, cortex-kg) | LLM entity and relation extraction into an embedded graph store plus vectors | The **negative** lesson: costly, non-deterministic and unverifiable. OKF bundles are curated and already linked, so extraction must not be the default | mixed |
| **pi-codegraph** (this harness) | tree-sitter to SQLite (`.codegraph/codegraph.db`, WAL, daemon) | The persistence precedent *if* scale ever demands it | installed here |

### 3.1 Storage and query backend

The graph is a **derived, disposable projection** over canonical markdown, which keeps "cat a file,
read OKF" true. That decides the default backend and the order in which the others earn their cost.
Facts below were checked on 25 Nov 2026 against the GitHub API, the npm registry and the projects'
docs.

| Tier | Option | Runs where | Query language | License | Status | When it earns its place |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | In-memory `Map`s (today) | in the extension process | hand-rolled traversal | — | current | Default. Largest real bundle: 107 concepts; bench ceiling 500; traversal takes microseconds. |
| 1 | **graphology** (npm) | in process, pure JavaScript | graph library API plus algorithm packages (metrics, shortest path, Louvain communities, ForceAtlas2 layout) | MIT | 0.26, active | Phase 1, when hubs and communities should not be hand-rolled. A library, not a store: the same lifetime as today's graph. |
| 2 | SQLite (`better-sqlite3`, already in the pi host) | in process, native addon | SQL, recursive CTEs | MIT | — | Only when a cross-session cache is wanted above roughly 10⁴ nodes. Precedent: pi-codegraph. |
| 3 | **ArcadeDB** | **separate server** (JVM 21 or 25, Docker, Kubernetes; experimental native image) | SQL, openCypher, Gremlin, GraphQL, MongoDB query language; HTTP/JSON, PostgreSQL wire, Bolt, Redis, gRPC | Apache-2.0, with commercial add-ons | 26.11.1 (4 Nov 2026), monthly releases, pushed today | Phase 2 sidecar: cross-bundle graphs, GraphRAG (Lucene full-text, HNSW vectors, hybrid search), Studio viewer, built-in graph algorithms, a team-shared graph, a server that enforces the declared ontology. |
| 4 | oxigraph (npm, WebAssembly) | in process | SPARQL 1.1 | Apache-2.0 or MIT | 0.5.13, active | Level 2 only, when RDF queries (property paths, transitive closure) must run locally without a server. About 8.8 MB unpacked, so a lazy optional import. |

Rejected:

- **Kùzu**: archived 10 Oct 2025 (company acquired by Apple). The npm package still installs, but
  an unmaintained native addon breaks on Node upgrades.
- **Neo4j**: GPL-3.0 for Community, JVM server. ArcadeDB covers the same ground under Apache-2.0
  with more wire protocols.
- **Memgraph, FalkorDB**: source-available licenses that are not OSI-approved.
- **TypeDB** (MPL-2.0): the most ontology-first engine (types, relations, rules), but a heavy server
  and a new query language for a layer that OKF keeps in frontmatter.

#### ArcadeDB in detail

[ArcadeDB](https://github.com/ArcadeData/arcadedb) is a multi-model database (a conceptual fork of
OrientDB, created 2021): graph, document, key-value, time-series, full-text and vector in one engine.

- **It cannot run inside okf-god.** The engine embeds on the JVM or, since 26.11.1, in Python (a
  native build loaded with `ctypes`, or the JVM through JPype). From Node it is always a server.
  What Node gets is excellent *clients*: `@arcadedb/driver` (HTTP, generated from the OpenAPI
  contract, Apache-2.0, one dependency, Node 20 or later), `@arcadedb/driver-grpc` (streaming, bulk
  inserts), the PostgreSQL wire protocol through `pg`, Neo4j's Bolt through `neo4j-driver`, or plain
  `fetch` against the HTTP/JSON API, which needs no dependency at all.
- **Its type system is the ontology.** `CREATE VERTEX TYPE` and `CREATE EDGE TYPE` with properties,
  schemaful or schemaless, so the Level 1 vocabulary can be enforced server-side while unknown
  types still load under a generic `Concept` type.
- **It has the pieces okf-god will not build**: Cypher variable-length paths and shortest paths,
  built-in graph algorithms (centrality, community detection, statistics), Lucene full-text, HNSW
  vector search and hybrid search, PromQL over time-series (a home for usage and verification
  events), and the Studio graph viewer.
- **It speaks MCP.** A built-in MCP server offers a `rag` profile (`list_databases`, `get_schema`,
  `query`, `sample_records`, `vector_search`, `hybrid_search`, `full_text_search`,
  `upsert_entity`, `upsert_relationship`) with every write permission off by default. pi already has
  an MCP adapter, so the agent could query the projection directly.
- **Precedents in this niche**: `obsidian-to-arcadedb` (a vault as `:Note` vertices and `[[wikilink]]`
  edges), `arcadedb-claude-skills`, and `backpack-connector` ("graph database projection
  connectors").
- **Costs**: a process to run and secure; JVM startup, with the README's sizing example starting
  at `docker run -m 512m`; a native image that is experimental and Linux-first; a second copy of the
  graph to rebuild when files change; commercial add-ons beside the Apache-2.0 core, so check which
  features sit behind them before relying on them.

**How it would plug in (Phase 2, opt-in).** As a target of the planned export, never as the source

of truth:

1. `.pi/okf.json` opt-in: `"graph": { "backend": "arcadedb", "url": "http://localhost:2480", "database": "okf" }`.
2. Mapping: concept → vertex of type = OKF `type` (made identifier-safe) or `Concept`; frontmatter
   scalars as properties; edge → edge of type = predicate, or `links` for untyped links;
   `superseded_by` as a lifecycle edge; tree relations as `child_of` edges marked `inferred: true`.
   Vertex key: the OKF Concept ID (bundle path).
3. Load: `/okf-reload` and a new `/okf-sync` upsert over HTTP/JSON with `fetch`, or emit a
   deterministic SQL script (`CREATE VERTEX TYPE …`, `CREATE EDGE …`) for review or the console.
   Vertices whose path no longer exists are deleted, so the projection converges to the files.
4. Writes never flow back from the server. The agent's proposals land in markdown first (titles,
   frontmatter) and are re-projected. Models propose, the bundle decides.
5. With a server configured, `okf_query` may proxy heavy traversals to Cypher while keeping one tool

**Verified during implementation (ArcadeDB 26.11.1, Docker image `arcadedata/arcadedb`).** A detached
container needs a TTY (`docker run -t -d`) or its console exits on EOF; the root password must be
at least 8 characters. The `CREATE VERTEX TYPE` / `CREATE EDGE TYPE` grammar takes `IF NOT EXISTS`
*after* the type name (`CREATE VERTEX TYPE \`Concept\` IF NOT EXISTS EXTENDS …`), not before it as
the JavaScript quickstart shows. `DELETE FROM` inside a mixed DDL+DML `sqlscript` resolves its type
before the script's own DDL lands, so the standalone export script uses `TRUNCATE TYPE … UNSAFE` per
vertex type (it does not cascade to subtypes). `DELETE FROM \`Concept\`` as its own command is
polymorphic and is what the live sync uses. Readiness is `GET /api/v1/ready` → HTTP 204. The bulk
endpoint `/api/v1/batch/{database}` (NDJSON, vertices before edges) and the SQL export reproduced
identical projections in `scripts/arcadedb-smoke.ts`.

   surface; without one, everything stays in memory.

**Decision.** Keep tier 0 as the default. Decide graphology (tier 1) in Phase 1. Treat ArcadeDB
(tier 3) as the server-side answer when a use case needs cross-bundle graphs, vector or full-text
search over the graph, a real viewer or a team-shared graph, and prefer it to Neo4j, Memgraph and
FalkorDB on license and protocol grounds.

## 4. What "knowledge graph" and "ontology layer" should mean here

**Knowledge graph** = the existing link graph, upgraded to a labelled property multigraph:

1. nodes with a class (`type`), status, trust tier and staleness;
2. edges with a **predicate**, optional **properties**, the **carrier** they came from and the
   **occurrence** that asserted them;
3. **lifecycle-aware traversal**: default to in-force concepts, follow `superseded_by`;
4. **structural navigation** from the directory tree (parent, children, siblings) kept *separate*
   from concept edges, because v0.3 says only the tree defines hierarchy;
5. queries the model can use: neighborhood by predicate, shortest path, impact (reverse closure),
   hubs.

Tags stay a search facet. Shared tags are not edges: they would turn every tag into a clique.

**Ontology layer** = three levels, each useful on its own:

| Level | Name | Source of truth | Authoring cost | Delivers |
| --- | --- | --- | --- | --- |
| L0 | **Emergent** | Derived on every build from `type` values, the tree, link predicates already present, observed from-type → to-type pairs | none | A map of the bundle before searching: classes with counts, edge types with counts, hubs, orphans, broken-link hot spots |
| L1 | **Declared vocabulary** | Schema notes in the bundle (concepts of a schema type) plus the root `index.md`; small, closed, one canonical direction per verb | a handful of notes | Advisory validation (wrong direction, unknown predicate, disallowed from/to types), descriptions agents can read, inverse views derived, never authored |
| L2 | **External grounding** | CURIE prefixes in the schema notes (`dcterms:`, `schema:`, `prov:`, `skos:`); an `ontology` declaration in root `index.md` | prefixes only | Export to JSON-LD / Turtle (LOKF-compatible), SHACL-shaped rules, interoperability with RDF tools, without a reasoner in the runtime |

## 5. Recommended design

### 5.1 Principles

1. **Read all carriers, write few.** Normalize A–F into one edge model. Author with A (path fields),
   B (PGM link titles) and D (HTML `rel`), which are valid OKF v0.3 today and need no extension key.
2. **Never invent a type.** An untyped link has `kind: undefined`, never `related_to`. Unknown
   predicates and types are kept as written (§11.2) and flagged only in diagnostics.
3. **Carriers are additive.** The same assertion in two carriers yields two tagged occurrences.
   Precedence, where upstream has none, is not chosen silently; conflicts are reported.
4. **Exclusion follows affirmation.** Only `status: deprecated` with a resolved `superseded_by`
   removes a concept from in-force results. `supersedes` extension edges are informational.
5. **Validation is advisory.** Diagnostics never remove nodes or edges (TGS, PGM).
6. **Derived edges are marked.** Inverses, tree relations and anything inferred carry `inferred` and
   are never written back to files.
7. **Markdown stays canonical.** The graph and ontology are rebuilt from files and disposable.

### 5.2 Data model (sketch)

```ts
export type EdgeCarrier = "link" | "link-title" | "rel" | "frontmatter" | "path-field";

export interface GraphEdge {
  sourcePath: string;                       // OKF Concept ID: bundle path (v0.3 §2)
  targetPath?: string;                      // resolved; undefined when unresolvable
  entry?: CatalogEntry;                     // resolved target; undefined when broken
  broken: boolean;
  kind?: string;                            // predicate; undefined = untyped
  props?: Record<string, unknown>;          // title mapping, rel tokens, list entry
  carrier: EdgeCarrier;
  field?: string;                           // path-field name (superseded_by, sources.resource, …)
  occurrence?: { line: number; heading?: string };
  inferred?: boolean;
}

export interface Ontology {
  version?: string;                         // okf_version
  classes: Map<string, ClassInfo>;          // type value → count, description?, uri?, declared
  edgeTypes: Map<string, EdgeTypeInfo>;     // predicate → count, fromTypes, toTypes, carriers, inverseOf?, declared
  prefixes: Map<string, string>;            // CURIE prefix → IRI (declared)
}
```

`extractLinks(body): string[]` is public and tested. Keep it as the deduplicated-target view and
add an occurrence-preserving extractor that returns titles; PGM §5.2 requires that repeated
assertions survive.

### 5.3 Carriers and how each is read

| Carrier | Read at | Rules |
| --- | --- | --- |
| Path fields | scan (`buildEntry`) | Resolve per v0.3 §6. Edge when it resolves to a concept. `superseded_by` is the only one with lifecycle semantics. |
| PGM link title | graph build | Title trimmed; if it starts `{` and parses as one YAML flow mapping, it is `props`; a non-empty string `type` is `kind`. A brace-leading title that fails to parse keeps the baseline link and warns. |
| #101 link title | graph build | Title matching `^([\w-]+):\s*(.*)$` where the token is a declared or already-seen predicate gives `kind`; otherwise it is an ordinary title. |
| HTML `rel` | graph build | Tokens split on whitespace; the first declared predicate wins, others kept in `props.rel`. |
| Frontmatter list / flat keys | scan | Only keys the declared vocabulary names, so that arbitrary keys never become edges. Entries need `target`; `type` or `predicate` gives `kind`. |

### 5.4 Declared vocabulary (L1)

Two homes, both ordinary OKF:

- **Root `index.md`** (v0.3 §8.1): `okf_version`, plus extension keys for the vocabulary binding
  and prefixes, for example `x-okf-god-ontology: { vocabulary: /ontology/index.md, prefixes: { dcterms: "http://purl.org/dc/terms/" } }`.
- **Schema concepts** in an `ontology/` folder, indexed like any other concept and readable with
  `okf_read`. One concept per predicate with the direction, allowed from and to types, a
  description written for agents, an optional IRI, and its inverse *derived*, never authored.

Starter vocabulary, aligned with LOKF names and OKF #11 so that files round-trip:

| Predicate | Canonical direction | IRI (L2) | Status source |
| --- | --- | --- | --- |
| `references` | A → B | `dcterms:references` | link title, `rel` |
| `depends_on` | A → B | `dcterms:requires` | link title, `rel`, list |
| `derived_from` | A → B | `prov:wasDerivedFrom` | in-bundle `sources[].resource`, list |
| `part_of` | A → B | `dcterms:isPartOf` | link title, list |
| `replaces` | A → B | `dcterms:isReplacedBy` (inverse view) | inverse of `superseded_by` |
| `supported_by` | A → B | local | list (#11) |
| `contradicted_by` | A ↔ B | local | list (#11, #148 `contested_by`) |
| `qualified_by` | A → B | local | list (#11) |
| `related_to` | A ↔ B | `dcterms:relation` | the only symmetric escape hatch |

LOKF also offers `hasPart` beside `isPartOf`. okf-god accepts both spellings on read and
normalizes to the canonical direction internally, so no inverse alias is ever written.

### 5.5 Surface

| Surface | Change |
| --- | --- |
| `okf_schema` (new tool) | Ontology overview: classes with counts, edge types with counts and observed from → to pairs, hubs, orphans. `type?` describes one class or predicate. `declared?` returns the vocabulary and its diagnostics. |
| `okf_query` (new tool) | `{ from, via?, direction?, depth? (1–3), current? (default true), types?, max? }`; `via` is a predicate, `"link"` for plain links, or `parent` / `children` / `siblings` for tree relations. `{ between: [a, b] }` gives the shortest path(s). `{ impact: name }` gives the reverse closure. |
| `okf_links` | Optional `type?` filter; each result shows `target (kind) [carrier]`. |
| `okf_read`, `okf_search` | "Replaced by …" when `deprecated` with `superseded_by`; optional `current` filter. |
| `/okf-graph` | Typed edges (`A -- depends_on --> B`), nodes grouped by `type`, hubs highlighted. |
| `/okf-types` | Class and predicate table. |
| Export | JSON (edges and ontology), typed Mermaid, JSON-LD / Turtle through the LOKF context, an ArcadeDB load script or live sync when configured ([§3.1](#31-storage-and-query-backend)). |

### 5.6 In-force policy

```ts
isCurrent(entry) => entry.status === "stable" || entry.status === "draft";
// deprecated → follow superseded_by (resolved path field), else say no replacement is declared
// unknown status → not current (v0.3 §5.4)
```

### 5.7 Prove it helps: bench suites

`bench/` already has `fact-qa` and `multi-hop` (answers reachable only through 2–3 links).
Add, following the #148 evaluation design:

| Suite | What it measures |
| --- | --- |
| `typed-multihop` | Answers that need a specific predicate ("what does X depend on?"), unreachable by untyped navigation alone |
| `in-force` | The deprecated concept must not be returned; its replacement must |
| `negative-control` | Questions that bait a fabricated edge; gold answer is "not stated" |

Arms: standard pi, okf-god untyped (today), okf-god typed. This turns the claim "typed edges help
retrieval" into a measured result for okf-god instead of an inherited assumption.

### 5.8 Layering

```mermaid
flowchart TB
    subgraph carriers["Edge carriers (read all, tag each)"]
        A["path fields<br/>superseded_by · sources[].resource"]
        B["link title<br/>{type: depends_on, since: 2024}"]
        C["link title<br/>joins-with: on id"]
        D["HTML rel"]
        E["frontmatter list / keys<br/>(declared vocabulary only)"]
        F["plain links (untyped)"]
    end
    subgraph core["okf-god core (pure modules)"]
        G["graph.ts — GraphEdge[]<br/>occurrence-preserving, carrier-tagged"]
        O["ontology.ts — Ontology<br/>classes · edgeTypes · prefixes"]
        T["traverse.ts — query · path · impact · hubs · tree"]
        P["policy.ts — isCurrent · follow superseded_by"]
    end
    subgraph surface["Surface"]
        Q["okf_query · okf_schema · okf_links(type?)"]
        R["/okf-graph (typed) · /okf-types"]
        X["export: JSON · Mermaid · JSON-LD"]
        BN["bench: typed-multihop · in-force · negative-control"]
    end
    carriers --> G
    G --> O
    G --> T
    P --> T
    O --> T
    T --> Q
    O --> R
    G --> R
    O --> X
    T --> BN
```

## 6. Options considered

| Decision | Options | Trade-off | Recommendation |
| --- | --- | --- | --- |
| D1 Authoring carrier | A path fields · B PGM title · E list · F flat keys | E and F are the community's apparent direction but have no agreed spelling; B is valid today, occurrence-level and collision-free | **A + B + D now**; write E only once upstream converges |
| D2 Vocabulary | open vs closed | open = prose ambiguity one level up; closed = small to maintain | **read open, declare closed** (9–11 predicates) |
| D3 Node identity | bundle path vs stable id | v0.3 keeps path = Concept ID; a stable id needs a new key and migration | **path**, with the existing name ladder in `src/resolve.ts`; revisit if #120 lands |
| D4 Vocabulary home | root `index.md` only vs schema concepts vs a sidecar file | sidecar breaks "cat a file"; index-only cannot be navigated | **root `index.md` for binding and prefixes, schema concepts for predicates** |
| D5 Edge trust | none vs inherit endpoint tier vs PGM relationship-trust profile | inheritance is forbidden by PGM §5.6; the profile adds real complexity | **defer**; show the source concept's tier beside each edge |
| D6 Storage | in-memory vs graphology vs SQLite vs ArcadeDB sidecar vs Kùzu vs Neo4j | see §3.1 | **in-memory by default; ArcadeDB as the opt-in Phase 2 sidecar** |
| D7 Hierarchy | directory tree vs `parent:` keys | v0.3: only the tree is hierarchy; #120 was not adopted | **tree**, exposed as separate structural relations |
| D8 LLM extraction | default vs opt-in vs never | costly, non-deterministic, unverifiable | **opt-in later**, proposals only, with a quote as evidence (Ontomark) |

## 7. Phased roadmap

### Phase 0 — v0.3 conformance prerequisites (behavior changes; update tests first)

| Item | Change | Where |
| --- | --- | --- |
| Trust currency | Ignore verifications older than `generated.at` | `src/trust.ts`, `tests/trust.test.ts` |
| `superseded_by` | Extract as a path field; resolve as an edge; follow it | `src/catalog.ts`, `src/graph.ts` |
| Unknown status | Add `isCurrent`; keep showing the raw value | `src/trust.ts` |
| Reference-style links, percent-decoding, angle destinations | Extractor fixes | `src/graph.ts` |
| CommonMark-aware extraction | Ignore code fences and inline code; tell a non-concept target apart from a missing one | `src/graph.ts` |
| Bundle metadata | Read root `index.md` frontmatter without indexing it; gate the v0.2 path fallback on `okf_version` | `src/catalog.ts`, `src/roots.ts` |
| Scalar list values | One item = list of one | `readTags` and friends |
| Unparseable `stale_after` | Not fresh; show as malformed | `src/trust.ts` |
| `verified` entries | Require `by` and `at` | `src/trust.ts` |

### Phase 1 — Typed graph and emergent ontology

- Occurrence-preserving, carrier-aware `GraphEdge`; PGM and #101 titles; HTML `rel`.
- `ontology.ts` with L0 discovery; `traverse.ts` with query, path, impact, hubs, tree relations.
- `okf_query`, `okf_schema`, `okf_links` `type?`, typed `/okf-graph`, `/okf-types`.
- Bench suites from §5.7; update [architecture.md](../architecture.md) and the [README](../../README.md).

### Phase 2 — Declared vocabulary and grounding

- Schema concepts and root `index.md` binding; advisory diagnostics; derived inverses.
- CURIE prefixes; JSON-LD / Turtle export aligned with the LOKF context.
- Optional, opt-in: project the graph to an ArcadeDB server ([§3.1](#31-storage-and-query-backend))
  for cross-bundle queries, vector and full-text search, and the Studio viewer.
- Propose a `usecases/` knowledge-graph guide upstream, with okf-god as the reference consumer.

### Phase 3 — Optional

- LLM-proposed edges with evidence quotes, accepted by a person only.
- Community detection for the graph view; cross-bundle bundles of bundles.

## 8. Risks and open questions

- **Upstream may pick a different spelling** for the frontmatter list. Mitigated by reading all
  carriers and confining authoring to A, B and D.
- **PGM maturity**: a single-vendor public draft. Only its carrier rule is adopted; nothing depends
  on its tooling.
- **Phase 0 changes visible behavior** (trust tiers can only go down; unparseable `stale_after`
  becomes stale). Both are v0.3 requirements and should land before any graph work that relies on
  them.
- **Zero authored edges today**: L0 delivers a map, not typed answers, until bundles adopt titles.
  The bench fixture is the right place to seed them.
- **Ontology scope creep**: OWL reasoning, SHACL validation and SPARQL stay outside the runtime.
  Export is enough.

Questions that need an owner's decision before Phase 1:

1. Confirm D1 (author with path fields + PGM titles + `rel`).
2. Confirm the starter vocabulary in §5.4, or trim it.
3. Phase 0 first, or fold it into Phase 1?
4. Should the next step be an EGM brief (`/egm-brainstorm`) for Phase 1?

## 9. Sources

Upstream specification and announcements:

- OKF v0.3 spec: [open-knowledge-format/open-knowledge-format SPEC.md](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) (§4.1, §5.3–5.5, §6, §8.1, §11.2, §12.2, §13).
- OKF v0.2 spec (what okf-god targets today): [knowledge-catalog/okf/SPEC.md](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md).
- [Introducing OKF v0.3](https://cloud.google.com/blog/products/data-analytics/introducing-okf-v0-3) (Google Cloud blog, 18–19 Nov 2026).
- Official consumer skill: [skills/okf-consume](https://github.com/open-knowledge-format/open-knowledge-format/tree/main/skills/okf-consume).

Typed-relationship proposals and discussion:

- [OKF #11 — Typed concept relations: a possible extension shape, following §12.2](https://github.com/open-knowledge-format/open-knowledge-format/issues/11).
- [knowledge-catalog #148 — Proposal: Typed relationships between concepts](https://github.com/GoogleCloudPlatform/knowledge-catalog/issues/148) (field evidence).
- [knowledge-catalog #195 — propose typed relationship edges (supersedes, contested_by)](https://github.com/GoogleCloudPlatform/knowledge-catalog/pull/195).
- [knowledge-catalog Discussion #261 — Should OKF support ontology-linked typed relationships?](https://github.com/GoogleCloudPlatform/knowledge-catalog/discussions/261).
- [knowledge-catalog #494 — frontmatter keys that tie concepts to an ontology (reads, writes, supports)](https://github.com/GoogleCloudPlatform/knowledge-catalog/issues/494).
- [knowledge-catalog #183](https://github.com/GoogleCloudPlatform/knowledge-catalog/issues/183), [#120](https://github.com/GoogleCloudPlatform/knowledge-catalog/issues/120), [#101](https://github.com/GoogleCloudPlatform/knowledge-catalog/issues/101).

Prior art:

- PGM: [Property Graph Markdown specification](https://github.com/property-graph-markdown/specification) (SPEC.md §3–6, pgm-schema, interop/okf-relationship-carriers).
- TGS: [Typed Graph Schema 0.6](https://typedgraph.org/spec/tgs/v0.6/).
- Ontomark: [DreamLab-AI/ontomark](https://github.com/DreamLab-AI/ontomark).
- LOKF: [Linked Open Knowledge Format](https://lokf.nolan-nichols.com/) and [Typed relationships](https://lokf.nolan-nichols.com/guide/relationships/); [nicholsn/lokf](https://github.com/nicholsn/lokf).
- smolbren: [Ontologies: types and edges auto-discovered from frontmatter](https://smolbren.com/concepts/ontology).
- okf-schema: [OKF-Schema vs. OKF Specification](https://okf-schema.readthedocs.io/en/stable/reference/okf-schema-vs-spec.html).
- Vault-LD: [Vault-LD Specification](https://vault-ld.org/SPEC/).
- Kùzu status: [kuzudb/kuzu](https://github.com/kuzudb/kuzu) (archived 10 Oct 2025).

Backends:

- ArcadeDB: [ArcadeData/arcadedb](https://github.com/ArcadeData/arcadedb) (README, `docs/native-image.md`),
  [JavaScript quickstart](https://docs.arcadedb.com/arcadedb/tutorials/javascript-quickstart),
  [MCP server](https://docs.arcadedb.com/arcadedb/reference/mcp/mcp/),
  [embedded Python bindings](https://docs.arcadedb.com/arcadedb-python/), and the npm packages
  `@arcadedb/driver` 0.4.0 and `@arcadedb/driver-grpc` 0.4.0.
- graphology: [graphology/graphology](https://github.com/graphology/graphology) and its algorithm packages on npm.
- oxigraph: [oxigraph/oxigraph](https://github.com/oxigraph/oxigraph), npm `oxigraph` 0.5.13.
- Peer licenses from the GitHub API: neo4j/neo4j (GPL-3.0), typedb/typedb (MPL-2.0).

Local evidence:

- `src/graph.ts`, `src/catalog.ts`, `src/trust.ts`, `src/index.ts` at `main` @ `70f9290`.
- Extractor probe run under vitest on 2026-11-25 (table in §1.1).
- Bundle counts from `rg '^type:'` over the doc roots listed in §1.2.
