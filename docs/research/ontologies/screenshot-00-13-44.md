---
type: Research
title: "Ontology step 1: identify hierarchies"
description: "rdfs:subClassOf every child is also its parent"
tags: [research, ontology, slide, screenshot, agents]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-05T03:18:59Z" }
---

# Ontology step 1: identify hierarchies

*Source: screenshot `Screenshot from 2026-12-05 00-13-44.png`, captured 2026-12-05 00:13:44, image size 1542x782 px. Related talk transcript: [full_research.txt](./full_research.txt) (Frank Coyle, "Ontologies as Guardrails for Agents").*

## Transcription

### Title and subtitle

- **Ontology step 1: identify hierarchies** (title, bold)
- `rdfs:subClassOf` (subtitle, monospace, dark blue) every child is also its parent (subtitle, olive green, same line)

### Top-right sign (illustration, staircase sign; a blue block arrow points right toward it)

- ierarchy[?] (top step, cut off at the image edge)
- Guardrails (red step)
- Knowledge Graph (yellow step)
- (facts) (small caption under Knowledge Graph)
- Ontology (green step)
- Taxonomy (blue step)
- (controlled vocabulary) (small caption under Taxonomy)

### Left diagram (class hierarchy, top to bottom)

- **`foaf:Person`** (box, bold monospace, dark green text on light green fill)
- `subClassOf` (label to the right of the upward arrow, grey monospace)
- **`ex:Customer`** (box, same style)
- **`ex:EliteCustomer`** (box, same style, bottom left)
- **`ex:GuestCustomer`** (box, same style, bottom right)

### Caption under the diagram (italic)

- *A borrowed class can top your own hierarchy.*

### Right panel: code box

```
ex:EliteCustomer
  rdfs:subClassOf ex:Customer .

ex:Customer
  rdfs:subClassOf foaf:Person .
```

### Right panel: inference (bold, blue; wraps onto two lines)

- **⇒ every EliteCustomer is a**
- **Person**

### Right panel: grey box "More hierarchies"

- **More hierarchies** (bold heading)
- Product → Physical, Digital
- Order → ReturnOrder

## Structure

### Panels

| Panel | Position | Content |
|---|---|---|
| Title | top left | "Ontology step 1: identify hierarchies" |
| Subtitle | under title | `rdfs:subClassOf` + "every child is also its parent" |
| Sign | top right | Staircase sign with five steps (Hierarchy[?] / Guardrails / Knowledge Graph (facts) / Ontology / Taxonomy (controlled vocabulary)); blue block arrow points from the subtitle area toward it |
| Class diagram | left, centre | Three-level hierarchy of four green boxes with upward arrows |
| Caption | bottom left | Italic sentence about a borrowed class topping your hierarchy |
| Code box | right, upper | Two Turtle `rdfs:subClassOf` statements |
| Inference | right, middle | "⇒ every EliteCustomer is a Person" |
| More hierarchies | right, lower (grey box) | Two parent → children lines |

### Diagram edge list

| From | Relation | To | Notes |
|---|---|---|---|
| ex:EliteCustomer | subClassOf | ex:Customer | Solid black line, rises from the top of the box to a shared horizontal bar, then continues upward; arrowhead points up into ex:Customer; no label on the slide (relation implied by the code box) |
| ex:GuestCustomer | subClassOf | ex:Customer | Solid black line, same shared horizontal bar; arrowhead points up into ex:Customer; no label on the slide (relation implied by the code box) |
| ex:Customer | subClassOf | foaf:Person | Solid black line, vertical, arrowhead points up into foaf:Person; labelled `subClassOf` to the right of the arrow |

### Turtle statements (code box)

| Subject | Predicate | Object |
|---|---|---|
| ex:EliteCustomer | rdfs:subClassOf | ex:Customer |
| ex:Customer | rdfs:subClassOf | foaf:Person |

### Inference drawn from the statements

- every EliteCustomer is a Person

### More hierarchies

| Parent | Children |
|---|---|
| Product | Physical, Digital |
| Order | ReturnOrder |

### Sign levels (top to bottom)

1. ierarchy[?] (cut off)
2. Guardrails
3. Knowledge Graph (facts)
4. Ontology
5. Taxonomy (controlled vocabulary)

## Diagram

```mermaid
flowchart BT
    %% Arrows point from child to parent (rdfs:subClassOf direction), as on the slide.
    %% Only the ex:Customer -> foaf:Person edge carries a visible "subClassOf" label.
    elite["ex:EliteCustomer"] --> customer["ex:Customer"]
    guest["ex:GuestCustomer"] --> customer
    customer -->|"subClassOf"| person["foaf:Person"]
    classDef box fill:#e6f4ea,stroke:#1e6b3a,color:#1e6b3a,font-weight:bold
    class elite,guest,customer,person box
```

## Notes

- The top step of the staircase sign is cut off at the image edge: only "ierarchy" is visible. It reads as the tail of "Hierarchy", but the first letter is not visible, so it is transcribed as `ierarchy[?]`.
- The sign also seems to carry very small text on its posts/risers; it is not legible at this resolution and is not transcribed.
- The blue block arrow next to the sign has no label.
- The subtitle is one line in two styles: `rdfs:subClassOf` (monospace, dark blue) followed by "every child is also its parent" (olive green).
- In the class diagram, only the ex:Customer → foaf:Person arrow is labelled (`subClassOf`). The two lower edges (EliteCustomer → Customer, GuestCustomer → Customer) have no visible label; the code box implies they are also `rdfs:subClassOf`.
- The "More hierarchies" lines use arrows in the parent → children direction (Product → Physical, Digital), i.e. the reverse of the diagram's child → parent arrow direction. The slide does not state this explicitly.
- "⇒ every EliteCustomer is a Person" wraps onto two lines on the slide ("...is a" / "Person").
- No transcript timestamp range is cited: the slide's provenance from the related Coyle talk is not asserted.
