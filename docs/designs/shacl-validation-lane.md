---
type: Design
title: "Design: SHACL shapes from the declared vocabulary, validated outside the runtime"
description: Export the declared vocabulary as a SHACL shapes graph so any external engine can validate the ntriples or jsonld export; no reasoner and no new dependency in the runtime, with the optional in-process lane's price written down.
tags: [design, shacl, validation, export, ontology, guardrails]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-07T12:57:04Z" }
---

# Design: SHACL shapes from the declared vocabulary, validated outside the runtime

Status: proposed (2026-12-07). Drafted by an agent for the maintainer's review; nothing is
implemented. Design-level: a new export format (`src/export.ts` is an always-escalate file)
and, in its optional second step, a dependency. Goldfish pass pending:
`/egm-review docs/designs/shacl-validation-lane.md`, then `/egm-resolve`. The tracking
issue is filed once this record is on `origin/main`.

**Review record.** _Pending._

## Context

The knowledge-graph design note ends its ladder in guardrails and keeps validation
advisory: `diagnose` in `src/ontology.ts` reports two things, `unknown-predicate` and
`direction-violation` against a declared `from`/`to`. That is the whole of okf-god's shape
checking. Its §8 decided: "OWL reasoning, SHACL validation and SPARQL stay outside the
runtime. Export is enough." Its §3.1 names oxigraph (SPARQL 1.1, WebAssembly, about 8.8 MB)
as a lazy optional import "when RDF queries must run locally without a server".

The ontology material gathered in [`docs/research/ontologies/`](../research/ontologies/ontologies-as-guardrails.md)
puts SHACL at the centre of the guardrail rung: "RDFS infers; it never rejects. Catching bad
data is SHACL's job" (slide 00-13-49); shapes (SHACL), queries (SPARQL), rules (SWRL).

One correction to earlier framing in this repository's discussion: **oxigraph is a SPARQL
engine and store, not a SHACL processor.** SHACL needs a SHACL engine — pySHACL, dotNetRDF,
the TopBraid SHACL API or its RDF/JS port `rdf-shacl`. oxigraph matters only for
`sh:sparql` constraints and SPARQL rules, which this design does not need.

The exports today are `json`, `mermaid`, `jsonld` (inline context, an IRI for every
predicate), `ntriples` and `arcadedb`. With `jsonld` and `ntriples` the *data* is already
RDF; what is missing for SHACL is the *shapes*.

## Goals

- A bundle's declared vocabulary — `type: Edge Type` with `from`, `to`, `symmetric`,
  `inverse_of`, `uri`; `type: Class` with `description`; the root `index.md` prefixes and
  base — becomes a SHACL shapes graph that an external engine can validate the `ntriples`
  or `jsonld` export against. No new runtime dependency; no reasoner in the extension.
- The recipe is documented and reproducible with tools outside npm where possible, so the
  guardrail rung is reachable for a bundle that wants it.
- A stated, evidence-gated path to in-process validation for whoever needs it, with the
  dependency cost written down.

## Non-goals

- SHACL in the pi runtime; making `okf_check`, `okf_query` or `okf_read` reject anything
  (OKF §11).
- A SHACL engine written here: a subset validator would re-implement a standard poorly, and
  `diagnose` already covers the two most common checks.
- `sh:sparql` constraints (they would require oxigraph; SPARQL is a separate lane).
- Rules (SWRL, Datalog) and inference of any kind.

## Decisions

- **D1 — A `shacl` export format.** `/okf-export shacl [file]` and `exportGraph(…,
  "shacl")` render a Turtle shapes graph from the live vocabulary and ontology. The data
  graph's class key is the one the exports already assign, `classIri(vertex.type,
  vocabulary)`; the shapes target exactly those IRIs, so `ntriples` and `jsonld` validate
  without a mapping step. Per declared `Edge Type` P with `from: [A…]` and `to: [B…]`: a
  `sh:NodeShape` for each A with `sh:property [ sh:path <P's IRI>; sh:class B;
  sh:nodeKind sh:IRI ]` for each B; `symmetric` yields the mirrored shape for B. Per
  `type: Class` and `type: Edge Type`: `sh:property [ sh:path schema:description;
  sh:minCount 1; sh:severity sh:Warning ]` — the "agree on definitions" rule as a shape,
  consistent with #29's warning severity. A predicate in use that nothing declares yields a
  placeholder shape with `sh:deactivated true` and an `sh:message` naming it, so the report
  shows it without a violation. `inverse_of` is recorded as `rdfs:comment` on the shape:
  inverses are traversed, not constrained.
- **D2 — The recipe, not an engine.** README gains *Validate the bundle with SHACL*:
  `/okf-export ntriples data.nt` and `/okf-export shacl shapes.ttl`, then
  `uvx pyshacl data.nt shapes.ttl` — or any engine (dotNetRDF, the TopBraid SHACL API,
  `rdf-shacl` in a scratch Node project). Expected on this repository today: warnings for
  undescribed classes and the deactivated-shape messages; zero violations once #29's
  warnings are cleared. The step is opt-in by nature: nothing runs it unless asked.
- **D3 — In-process validation is deferred, with its price written down.** If the recipe
  proves too awkward in practice, the candidate is a **devDependency-only** lane:
  `rdf-shacl` (SHACL for RDF/JS datasets, pure JavaScript), `@rdfjs/data-model` and an
  N-Triples parser (`n3`), imported lazily by a `scripts/okf-validate.ts` that is never
  shipped (`files` unchanged), run on demand or — once D3 of the gate record lands — by the
  gate. The reason a new devDependency must state (`factory/project.md`): the gate needs a
  standard validator without a Python toolchain. Not taken now; oxigraph is not part of it,
  because SHACL core needs no SPARQL.
- **D4 — Severity mapping stays advisory.** Every generated constraint is `sh:Warning` or
  `sh:Info`, never `sh:Violation`, except the two checks that are already errors in
  `check.ts` (a reserved name; a missing `type` in a file with frontmatter). The engine's
  report is advice to the bundle's owner, as `okf_check` is.
- **D5 — Tests.** `tests/export.test.ts`: the shapes graph for a fixture with `feeds_into`
  (`from: [Service]`, `to: [Table]`) and an undescribed `Class` contains the `Service` node
  shape with `sh:path` `ex:feedsInto` (or its IRI) and `sh:class` Table, the
  `schema:description` `minCount` shape, and a deactivated shape naming an undeclared
  predicate in use. No Turtle parser is a devDependency today, so the test is structural
  (the export renders deterministic lines); parsing the output with a real engine is the
  Done-when step, run by hand. `EXPORT_FORMATS`, `EXPORT_FILE_NAMES`, the README export
  table, the architecture export paragraph and CHANGELOG are updated.
- **D6 — ArcadeDB unchanged.** The projection stays a typed property graph; SHACL is a
  document-lane concern.

## Follow-ups (out of scope here)

- The devDependency lane (D3) and its stated reason, as its own issue once evidence from
  the recipe exists.
- A SPARQL lane via oxigraph (property paths, transitive closure over the export) — a
  separate record if ever wanted.
- A SKOS export of classes as a concept scheme (`skos:Concept`, `skos:prefLabel`,
  `skos:altLabel` from tags) — the natural neighbour of `shacl`; not decided here.

## Done when

- `/okf-export shacl shapes.ttl` on a bundle with one declared predicate writes a Turtle
  file that `uvx pyshacl data.nt shapes.ttl` accepts and runs against
  `/okf-export ntriples data.nt`, reporting the fixture's undescribed class as a Warning.
- The shapes' target IRIs equal the `rdf:type` IRIs in the `ntriples` export of the same
  bundle.
- A predicate in use that nothing declared yields a deactivated shape naming it, not a
  violation.
- No new runtime dependency: `package.json` `dependencies` and `files` are unchanged.
- `tests/export.test.ts` is green; README, `docs/architecture.md` and CHANGELOG are
  updated.
