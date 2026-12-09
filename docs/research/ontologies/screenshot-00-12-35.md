---
type: Research
title: "Start a taxonomy by borrowing"
description: "Three well-known vocabularies already cover most of what an agent talks about."
tags: [research, ontology, slide, screenshot, agents]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-05T03:21:54Z" }
---

# Start a taxonomy by borrowing

*Source: `Screenshot from 2026-12-05 00-12-35.png`, captured 2026-12-05 00:12:35, 1542x782 px. Related transcript: [full_research.txt](full_research.txt) (not confirmed as the source of this slide; see Notes).*

## Transcription

**Title (top left, large bold, dark grey):**

Start a taxonomy by borrowing

**Subtitle (under the title, green):**

Three well-known vocabularies already cover most of what an agent talks about.

**Top-right illustration (a wooden signpost; signs read top to bottom):**

- Guardrails *(red sign, white text)*
- Knowledge Graph *(orange sign, white text)*
  - (1960s) *(smaller white text on the same sign)*
- Ontology *(green sign, white text)*
- Taxonomy *(blue sign, white text)*
  - THESAURUS · HIERARCHY · FOLKSONOMY *(tiny text under "Taxonomy"; reading uncertain — see Notes)*

**Arrow (between the subtitle and the illustration, right side):**

⇨ *(solid blue block arrow, pointing right, toward the signpost illustration)*

### Panel 1 (left, pale blue background)

**Heading:** FOAF
**Badge (pill, orange, white text):** people
**Terms line:** Person · name · knows

**Code box (monospace, Turtle):**

```turtle
ex:ana a foaf:Person ;
  foaf:name "Ana Ruiz" ;
  foaf:knows ex:raj .

ex:raj a foaf:Person .
```

*Emphasis note: the token `ex:ana` on line 1 is bold and carries a lavender highlight.*

**Caption (bold italic, navy blue):** *Who the customer is*

### Panel 2 (centre, pale peach background)

**Heading:** schema.org
**Badge (pill, grey, white text):** commerce
**Terms line:** Order · customer · status

**Code box (monospace, Turtle):**

```turtle
ex:order a schema:Order ;
  schema:customer ex:ana ;
  schema:orderStatus
    schema:OrderDelivered .
```

*Emphasis note: the token `ex:ana` on line 2 is bold and carries a lavender highlight.*

**Caption (bold italic, dark red):** *What they bought*

### Panel 3 (right, pale green background)

**Heading:** SKOS
**Badge (pill, blue, white text):** taxonomy
**Terms line:** Concept · broader · narrower

**Code box (monospace, Turtle):**

```turtle
ex:Damaged a skos:Concept ;
  skos:prefLabel "Damaged" ;
  skos:broader ex:Issue .

ex:Issue skos:narrower
  ex:Damaged, ex:WrongItem .
```

*Emphasis note: no highlighted token in this box; all code is plain monospace.*

**Caption (bold italic, dark green):** *How refund reasons nest*

**Bottom takeaway (single line, full width, dark grey):**

`ex:ana` is in two vocabularies: one identifier, mixed freely. SKOS arranges the concepts.

*Emphasis note: only the token `ex:ana` is in bold purple monospace; the rest of the sentence is regular sans-serif.*

## Structure

Three side-by-side vocabulary panels, each with the same internal anatomy: heading → pill badge → dot-separated terms line → Turtle example → bold-italic caption.

### Panels

| # | Heading | Badge | Terms listed | Caption (bold italic) | Panel colour |
| --- | --- | --- | --- | --- | --- |
| 1 | FOAF | people | Person · name · knows | Who the customer is | pale blue |
| 2 | schema.org | commerce | Order · customer · status | What they bought | pale peach |
| 3 | SKOS | taxonomy | Concept · broader · narrower | How refund reasons nest | pale green |

### Turtle examples, token by token

| Panel | Subject | Predicate | Object / continuation |
| --- | --- | --- | --- |
| FOAF | `ex:ana` (highlighted) | `a` → `foaf:Person` | — |
| FOAF | (same subject, continued) | `foaf:name` | `"Ana Ruiz"` |
| FOAF | (same subject, continued) | `foaf:knows` | `ex:raj` (statement ends with `.`) |
| FOAF | `ex:raj` | `a` → `foaf:Person` | — |
| schema.org | `ex:order` | `a` → `schema:Order` | — |
| schema.org | (same subject, continued) | `schema:customer` | `ex:ana` (highlighted) |
| schema.org | (same subject, continued) | `schema:orderStatus` | `schema:OrderDelivered` (nested object, ends with `.`) |
| SKOS | `ex:Damaged` | `a` → `skos:Concept` | — |
| SKOS | (same subject, continued) | `skos:prefLabel` | `"Damaged"` |
| SKOS | (same subject, continued) | `skos:broader` | `ex:Issue` (statement ends with `.`) |
| SKOS | `ex:Issue` | `skos:narrower` | `ex:Damaged`, `ex:WrongItem` (comma-separated list, ends with `.`) |

### Identifier reuse across panels

| Identifier | Appears in | Role |
| --- | --- | --- |
| `ex:ana` | FOAF panel (line 1) and schema.org panel (line 2) | Same identifier used as a person and as an order's customer; the only token highlighted in both boxes |
| `ex:raj` | FOAF panel only | Object of `foaf:knows`, then subject of its own `foaf:Person` statement |
| `ex:order` | schema.org panel only | Subject of the order statement |
| `ex:Damaged` / `ex:Issue` / `ex:WrongItem` | SKOS panel only | Concept and its broader/narrower neighbours |

### Signpost illustration (top-right, ordered top to bottom)

| Order | Sign text | Sub-text | Colour |
| --- | --- | --- | --- |
| 1 | Guardrails | — | red |
| 2 | Knowledge Graph | (1960s) | orange |
| 3 | Ontology | — | green |
| 4 | Taxonomy | THESAURUS · HIERARCHY · FOLKSONOMY [?] | blue |

### Diagram edges

| From | Relation | To | Notes |
| --- | --- | --- | --- |
| Subtitle line ("Three well-known vocabularies …") | right-pointing block arrow | Signpost illustration (top-right corner) | solid, blue, thick 3-D block arrow, direction left → right |

No connectors are drawn between or below the three panels; the panels are a row of three independent cards, and the bottom takeaway line is a free-standing sentence with no arrows into it. The only cross-panel link is textual (the shared identifier `ex:ana`), not drawn.

## Diagram

```mermaid
flowchart LR
  subtitle["Three well-known vocabularies already cover most of what an agent talks about."] -->|"block arrow, solid blue, L-to-R"| signpost["Signpost illustration (top-right): Guardrails / Knowledge Graph (1960s) / Ontology / Taxonomy"]
  foaf["FOAF — people — Who the customer is"]
  schemaorg["schema.org — commerce — What they bought"]
  skos["SKOS — taxonomy — How refund reasons nest"]
```

The three panel nodes are intentionally unconnected: the slide draws no arrows between the FOAF, schema.org and SKOS cards.

## Notes

- The only drawn arrow is the small solid blue block arrow in the upper right; it points from the subtitle area toward the signpost illustration. No arrow connects the three vocabulary panels or the bottom takeaway line.
- Signpost illustration, small text under "Taxonomy": read as `THESAURUS · HIERARCHY · FOLKSONOMY`, but the glyphs are only a few pixels tall — treat the wording as uncertain [?].
- Signpost illustration, tiny mark at its top-left corner: illegible at this resolution, looks like a short all-caps word (possibly a watermark or logo) [?].
- Signpost illustration, "(1960s)": legible, but its exact placement (directly under "Knowledge Graph") is inferred from a very small font size.
- The panel captions are bold and italic; the title and panel headings are bold only; the subtitle is green regular text. Emphasis is reproduced as described in the Transcription section.
- Far right edge of the image, around the vertical middle-lower area: a small grey rounded shape is clipped by the image border; it appears to be a player/UI artifact of the screenshot, not slide content [?].
- The bottom takeaway line reads cleanly; nothing in it is cut off.
- Transcript alignment: the slide's topic (reusing FOAF, schema.org and SKOS instead of inventing terms) was not matched against a timestamp range in `full_research.txt` for this capture, so no transcript timestamps are cited here and the slide is not asserted to come from that talk.
