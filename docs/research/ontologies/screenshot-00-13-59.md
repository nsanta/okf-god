---
type: Research
title: "OWL: properties with behavior"
description: "Declare how a property behaves; the reasoner draws the conclusions. Dashed = inferred."
tags: [research, ontology, slide, screenshot, agents]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-05T03:19:27Z" }
---

# OWL: properties with behavior

*Source: `Screenshot from 2026-12-05 00-13-59.png`, captured 2026-12-05 00:13:59, image size 1542x782. Related talk transcript: [full_research.txt](full_research.txt) (Frank Coyle, "Ontologies as Guardrails for Agents"). Not asserted to be the source of this slide.*

## Transcription

**Title (top, large bold):** OWL: properties with behavior

**Subtitle (under title, green):** Declare how a property behaves; the reasoner draws the conclusions. Dashed = inferred.

**Signpost graphic (top-right corner, partially cut off at the top edge; signs read top to bottom):**
- [?]archy — topmost sign, cut off at the image edge (only the ending "...archy" is legible; most likely "Hierarchy")
- Guardrails (red sign)
- Knowledge Graph (KGs) (yellow sign; "(KGs)" in smaller type)
- Ontology (green sign)
- Taxonomy (controlled vocabulary) (blue sign; "(controlled vocabulary)" in smaller type)
- A solid blue arrow points rightward from the slide area toward the signpost.

**Panel 1 (left) — heading:** Transitive

```
ex:locatedIn a
  owl:TransitiveProperty
```

Panel 1 diagram: three stacked boxes labelled **Denver**, **Colorado**, **USA**. Solid arrow Denver → Colorado. Solid arrow Colorado → USA. Dashed arrow from Denver, routed around the right side, into USA; its label **locatedIn** is set vertically (rotated, reading upward) alongside the dashed line.

Panel 1 caption (bold italic): *Denver is in the USA*

**Panel 2 (centre) — heading:** Inverse

```
ex:orderedBy
  owl:inverseOf ex:orders
```

Panel 2 diagram: two boxes, **ex:ana** (left) and **ex:mug** (right). Solid arrow ex:ana → ex:mug labelled **orders** (above the arrow). Dashed arrow ex:mug → ex:ana labelled **orderedBy** (below the arrow).

Panel 2 caption (bold italic): *One fact, read both ways*

**Panel 3 (right) — heading:** Functional

```
ex:placedBy a
  owl:FunctionalProperty
```

Panel 3 diagram: box **A-91** at the top; two solid arrows fan out from A-91 down to **ex:ana** (left) and **ex:cust42** (right). The label **placedBy** sits between the two arrows, just under A-91. A dashed double-headed arrow joins ex:ana and ex:cust42 (arrowheads at both ends). Below the boxes: ⇒ owl:sameAs

Panel 3 caption (bold italic): *Two names, one entity*

## Structure

### Property declarations

| Panel | Property declaration (RDF/Turtle) | Meaning shown on slide |
| --- | --- | --- |
| Transitive | `ex:locatedIn a owl:TransitiveProperty` | If Denver is in Colorado and Colorado is in the USA, then Denver is in the USA (inferred) |
| Inverse | `ex:orderedBy owl:inverseOf ex:orders` | One fact, read both ways: `ex:ana` orders `ex:mug` ⇔ `ex:mug` orderedBy `ex:ana` |
| Functional | `ex:placedBy a owl:FunctionalProperty` | A value can only be placed by one thing, so two names for it denote one entity (`owl:sameAs`) |

### Transitive — edge list

| From | Relation | To | Notes |
| --- | --- | --- | --- |
| Denver | locatedIn | Colorado | solid arrow, downward (asserted) |
| Colorado | locatedIn | USA | solid arrow, downward (asserted) |
| Denver | locatedIn | USA | dashed arrow, routed via the right side, arrowhead at USA (inferred); label set vertically |

### Inverse — edge list

| From | Relation | To | Notes |
| --- | --- | --- | --- |
| ex:ana | orders | ex:mug | solid arrow, left to right (asserted) |
| ex:mug | orderedBy | ex:ana | dashed arrow, right to left (inferred) |

### Functional — edge list

| From | Relation | To | Notes |
| --- | --- | --- | --- |
| A-91 | placedBy | ex:ana | solid arrow, downward-left (asserted) |
| A-91 | placedBy | ex:cust42 | solid arrow, downward-right (asserted) |
| ex:ana | owl:sameAs | ex:cust42 | dashed, double-headed (arrowheads at both ends), inferred; the relation name `⇒ owl:sameAs` is written below the boxes rather than on the edge |

## Diagram

The slide is laid out as three side-by-side panels (left to right); one flowchart with a subgraph per panel.

```mermaid
flowchart LR
  subgraph T["Transitive"]
    Denver --> Colorado
    Colorado --> USA
    Denver -. "locatedIn" .-> USA
  end
  subgraph I["Inverse"]
    ex_ana -- "orders" --> ex_mug
    ex_mug -. "orderedBy" .-> ex_ana
  end
  subgraph F["Functional"]
    A91 -- "placedBy" --> ex_ana2
    A91 -- "placedBy" --> ex_cust42
    ex_ana2 <-.-> ex_cust42
  end
```

## Notes

- Signpost, top-right: the topmost sign is cut off by the image edge; only "...archy" is legible, so "Hierarchy" is a best reading marked [?]. The signpost is a recurring deck graphic, not part of the slide's argument.
- Transitive panel: the `locatedIn` label on the dashed edge is rotated 90° in the original; the Mermaid edge label carries the same text unrotated.
- Functional panel: the dashed link between `ex:ana` and `ex:cust42` appears to have an arrowhead at each end (double-headed). Both heads are legible, but if the deck intended a single direction the Mermaid `<-.->` would need adjusting.
- Functional panel: `⇒ owl:sameAs` is a free-standing line below the boxes, not an edge label; it is shown as a caption under the edge list rather than as a Mermaid label so the diagram stays readable.
- The three panels' backgrounds are light green; captions are bold italic; code lines are monospace. No footnotes or watermarks other than the signpost graphic are present.
- No transcript timestamp range is cited: the transcript was not consulted for this slide, so no alignment with the Coyle talk is claimed.
