---
type: Research
title: "Ontology step 2: define properties"
description: "rdfs:domain and rdfs:range let a reasoner infer what things are"
tags: [research, ontology, slide, screenshot, agents]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-05T03:18:59Z" }
---

# Ontology step 2: define properties

*Source: `Screenshot from 2026-12-05 00-13-49.png`, captured 2026-12-05 00:13:49, 1542x782 px. Related talk transcript: [full_research.txt](full_research.txt).*

## Transcription

### Title

**Ontology step 2: define properties**

### Subtitle

rdfs:domain and rdfs:range let a reasoner infer what things are

### Top-right illustration (signpost with a blue arrow)

Reading the signpost top to bottom:

- erarchy [?]
- Guardrails
- Knowledge Graph
  - (facts)
- Ontology
- Taxonomy
  - (controlled vocabulary)

A solid blue block arrow, with no label, sits to the left of the signpost and points left → right, toward it.

### Diagram (domain / range)

- Left box: **`ex:Customer`**
  - Caption under the box: *domain*
- Edge label, above the arrow: **`ex:orders`**
- Right box: **`ex:Product`**
  - Caption under the box: *range*

### Given fact

**Given one fact:**

**`ex:ana   ex:orders   ex:mug .`**

### Inferred facts

**A reasoner infers:**

Three boxes with dashed borders, left to right:

1. **`ex:ana a ex:Customer`**
2. **`ex:mug a ex:Product`**
3. **`ex:ana a foaf:Person`**

Caption under the third box, right-aligned: *via subClassOf*

### Footer

***RDFS infers; it never rejects. Catching bad data is SHACL's job.***

## Structure

### Property definition

| Property | Domain | Range |
| --- | --- | --- |
| `ex:orders` | `ex:Customer` | `ex:Product` |

### Diagram edge list

| From | Relation | To | Notes |
| --- | --- | --- | --- |
| `ex:Customer` | `ex:orders` | `ex:Product` | Solid line, left → right, arrowhead at `ex:Product`; the relation label sits above the line. `ex:Customer` is captioned *domain* and `ex:Product` is captioned *range*. |

### Given and inferred triples

| From | Relation | To | Notes |
| --- | --- | --- | --- |
| `ex:ana` | `ex:orders` | `ex:mug` | Given fact; single solid-border box; written in Turtle with wide spacing between tokens and a closing ` .` |
| `ex:ana` | `a` | `ex:Customer` | Inferred; dashed-border box (left) |
| `ex:mug` | `a` | `ex:Product` | Inferred; dashed-border box (middle) |
| `ex:ana` | `a` | `foaf:Person` | Inferred; dashed-border box (right); captioned *via subClassOf* |

### Signpost illustration (top-right, top → bottom)

| Position | Label | Sub-label |
| --- | --- | --- |
| top (cropped) | erarchy [?] | — |
| 1 | Guardrails | — |
| 2 | Knowledge Graph | (facts) |
| 3 | Ontology | — |
| 4 | Taxonomy | (controlled vocabulary) |

- A blue block arrow to the left of the signpost points right, toward it (no label).

## Diagram

```mermaid
flowchart LR
  customer["ex:Customer<br/><i>domain</i>"]
  product["ex:Product<br/><i>range</i>"]
  customer -- "ex:orders" --> product
```

## Notes

- The signpost illustration at the top-right is cropped by the top edge of the image: its first label reads "erarchy"; the beginning of the word is cut off — most likely "Hierarchy" [?].
- The subtitle is syntax-coloured ("rdfs" in green, the rest in dark text); colour is not representable in Markdown, so it is transcribed as plain text.
- The "A reasoner infers" boxes are drawn as dashed-border text boxes, not as graph edges, so they are not reproduced in the Mermaid flowchart; they are listed in the edge list table above.
- `foaf:` is used on the slide without a prefix definition.
- The transcript in full_research.txt was not consulted for this note (task constraints), so no timestamp range is cited.
- No other text is illegible or cut off.
