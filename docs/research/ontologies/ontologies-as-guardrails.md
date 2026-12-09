---
type: Research
title: "Ontologies as guardrails for agents — talk transcript and slide notes"
description: Index of the Frank Coyle "Ontologies as Guardrails for Agents" transcript and seven slide notes extracted from screenshots (jump-starting an ontology, borrowing FOAF/schema.org/SKOS, Onto-Explorer, hierarchies, RDFS properties, OWL property behaviour, provenance on properties), mapped to the talk's taxonomy → ontology → knowledge graph → guardrails ladder.
tags: [research, ontology, agents, guardrails, knowledge-graph, rdfs, owl, skos, provenance]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-05T03:12:11Z" }
---

# Ontologies as guardrails for agents — transcript and slide notes

*Research folder. Status: **draft**, agent-written, not human-reviewed. Sources were captured on
2026-12-05. Whether the slides come from the same deck as the talk is unverified; the talk-timestamp
column below is a topic match, not a provenance claim.*

## What is here

| File | Slide / source | Covers | Talk match |
| --- | --- | --- | --- |
| [full_research.txt](./full_research.txt) | Frank Coyle, UC Berkeley — *Ontologies as Guardrails for Agents* (AI Engineer, ~26:30, [YouTube](https://www.youtube.com/watch?v=438fSpJ-FjE)) | Verbatim English auto-caption transcript with a timestamped table of contents | whole talk |
| [screenshot-00-12-21.md](./screenshot-00-12-21.md) | *How to jump-start an ontology for your organization* | TOP DOWN (experts; "Expert Systems 2.0") and BOTTOM UP (NER / LLM mining) meeting at a Customer–Order–Refund–Product core; optional reuse of Schema.org, FOAF, Dublin Core, SKOS and Wikidata, DBpedia, FIBO, GoodRelations | 16:21–18:04 |
| [screenshot-00-12-35.md](./screenshot-00-12-35.md) | *Start a taxonomy by borrowing* | Three Turtle snippets: FOAF (people), schema.org (commerce), SKOS (refund reasons under `ex:Issue`); shared identifier `ex:ana` | 16:35–16:50, 18:06–18:32 |
| [screenshot-00-13-02.md](./screenshot-00-13-02.md) | *Explore the standard vocabularies before you build* — DRC's Onto-Explorer (onto-explorer.codesupreme.ai) | Web page: pick a sample app or describe a domain, browse twelve vocabularies for fitting terms; "Personal AI muse" example with highlighted term chips | 18:35–20:26 |
| [screenshot-00-13-44.md](./screenshot-00-13-44.md) | *Ontology step 1: identify hierarchies* | `ex:EliteCustomer` / `ex:GuestCustomer` → `ex:Customer` → `foaf:Person` (`subClassOf`); "A borrowed class can top your own hierarchy" | 20:28–21:05 |
| [screenshot-00-13-49.md](./screenshot-00-13-49.md) | *Ontology step 2: define properties* | `ex:Customer -- ex:orders --> ex:Product`; `rdfs:domain` / `rdfs:range` infer types from one fact; "RDFS infers; it never rejects. Catching bad data is SHACL's job" | 21:12–22:02 |
| [screenshot-00-13-59.md](./screenshot-00-13-59.md) | *OWL: properties with behavior* | Transitive ("Denver is in the USA"), inverse ("One fact, read both ways"), functional ("Two names, one entity", `owl:sameAs`) | 22:06–23:13 |
| [screenshot-00-14-06.md](./screenshot-00-14-06.md) | *Properties are entities too* | `ex:orders` carrying `dct:creator`, `dct:created`, `dct:source`; "Provenance for one fact? RDF 1.2 triple terms" | 23:16–24:04 |

Each slide note has the same shape: OKF frontmatter, an italic source line (screenshot name,
capture time, size), **Transcription** (every visible string, verbatim, grouped by panel),
**Structure** (panels as tables, the diagram as a `From | Relation | To | Notes` edge list),
**Diagram** (a Mermaid flowchart) and **Notes** (uncertain readings flagged `[?]`).

## The ladder the slides walk

The talk (15:22–16:17) lays out four rungs; the seven slides cover the first three and the
entry into the fourth:

1. **Taxonomy** — agree on a glossary and synonyms; borrow from FOAF, schema.org, SKOS
   (slides 00-12-21, 00-12-35, 00-13-02).
2. **Ontology** — classes and hierarchies, then properties with RDFS domain/range and OWL
   behaviour (slides 00-13-44, 00-13-49, 00-13-59, 00-14-06).
3. **Knowledge graph** — the actual facts of the domain (talk 24:08; no slide captured).
4. **Guardrails** — constraints and rules: Pydantic (validation), SHACL (shape), SPARQL
   (queries), SWRL (rules), plus ODRL and PROV-O for policy and provenance (talk 24:16–25:50;
   no slide captured). Only the recurring "Guardrails / Knowledge Graph / Ontology / Taxonomy"
   signpost motif on the slides alludes to it.

## Open items

- Several slides carry a signpost illustration at the top-right that the screenshot crops;
   the topmost sign reads `…archy [?]` and the small text under "Taxonomy" is uncertain
   (see the Notes section of each file). Check against a zoomed crop if it matters.
- In slide 00-12-21 the CONTAINS arrowhead is hidden under its label box; direction was
   inferred and flagged.
- Slide 00-13-02 is a web page, not a slide; its footer line is cut off (`[?]`).
- `full_research.txt` is kept as `.txt` as requested. The catalog indexes Markdown and
  OKF-HTML, so rename it to `.md` (frontmatter is already in place) if it should appear in
  the link graph like the slide notes do.

## Related notes

- [knowledge-graph-ontology-layer.md](../knowledge-graph-ontology-layer.md) — the okf-god
  design these sources inform (typed links, predicates, ontology layer).
- [auto-ontology-assessment.md](../auto-ontology-assessment.md) — assessing ontologies
  automatically; the Onto-Explorer slide is a prior-art example.
