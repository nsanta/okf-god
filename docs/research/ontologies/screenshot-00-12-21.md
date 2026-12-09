---
type: Research
title: "How to jump-start an ontology for your organization"
description: "Two approaches — not in conflict. Meet in the middle, and reuse what already exists."
tags: [research, ontology, slide, screenshot, agents]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-05T03:21:55Z" }
---

# How to jump-start an ontology for your organization

*Source: `Screenshot from 2026-12-05 00-12-21.png`, captured 2026-12-05 00:12:21, image size 1542x782. Related talk transcript: [full_research.txt](./full_research.txt) (Frank Coyle, "Ontologies as Guardrails for Agents") — whether this slide belongs to that talk is unverified, see Notes.*

## Transcription

Verbatim, top to bottom, grouped by panel. Bold and italic follow the slide.

**Title**

**How to jump-start an ontology for your organization**

**Subtitle**

*Two approaches — **not in conflict**. Meet in the middle, and reuse what already exists.*

**Top panel (above the diagram)**

**TOP DOWN** · experts define entities, properties, relations & constraints

**Annotation (to the right of the top panel)**

***“Expert Systems 2.0”***

**Left panel (left of the diagram)**

**REUSE — general**

- **Schema.org**\
  *Org, Person, Product*
- **FOAF**\
  *people & organizations*
- **Dublin Core**\
  *documents & metadata*
- **SKOS**\
  *concepts & taxonomies*

**Label on the dashed arrow from the left panel into the diagram**

*optional*

**Centre panel — nodes**

- **Customer**
- **Order**
- **Refund**
- **Product**

**Centre panel — edge labels**

- **PLACED** — on the Customer → Order line
- **REFUNDED** — on the Order → Refund line
- **CONTAINS** — on the Order → Product line

**Label on the dashed arrow from the right panel into the diagram**

*optional*

**Right panel (right of the diagram)**

**REUSE — broad & domain**

- **Wikidata**\
  *curated world entities*
- **DBpedia**\
  *extracted from Wikipedia*
- **FIBO**\
  *finance*
- **GoodRelations**\
  *e-commerce*

**Bottom panel (below the diagram)**

**BOTTOM UP** · extract from docs & reviews — NER / LLM mining

No slide number, footer or watermark text is visible.

## Structure

### Approach boxes (solid border, centred)

| Name | Description | Position | Connector to the entity diagram | Annotation |
|---|---|---|---|---|
| TOP DOWN | experts define entities, properties, relations & constraints | above | solid teal block arrow, pointing down | “Expert Systems 2.0” (rust, bold italic, right of the box) |
| BOTTOM UP | extract from docs & reviews — NER / LLM mining | below | solid orange block arrow, pointing up | — |

### Reuse panels (dashed teal border, grey fill)

| Panel | Position | Connector to the entity diagram |
|---|---|---|
| REUSE — general | left | dashed teal arrow labelled *optional*, pointing right into the diagram |
| REUSE — broad & domain | right | dashed teal arrow labelled *optional*, pointing left into the diagram |

| Panel | Name | Description |
|---|---|---|
| REUSE — general | Schema.org | Org, Person, Product |
| REUSE — general | FOAF | people & organizations |
| REUSE — general | Dublin Core | documents & metadata |
| REUSE — general | SKOS | concepts & taxonomies |
| REUSE — broad & domain | Wikidata | curated world entities |
| REUSE — broad & domain | DBpedia | extracted from Wikipedia |
| REUSE — broad & domain | FIBO | finance |
| REUSE — broad & domain | GoodRelations | e-commerce |

### Entity diagram (centre panel, rounded grey box, no title)

Nodes:

| Node | Style |
|---|---|
| Customer | teal filled circle, white person icon, white bold label |
| Order | orange filled circle, white shopping-cart icon, white bold label |
| Refund | purple filled circle, white receipt icon, white bold label |
| Product | dark-green filled circle, white package icon, white bold label |

Edges:

| From | Relation | To | Notes |
|---|---|---|---|
| Customer | PLACED | Order | solid rust line, horizontal left → right; label in a rust-bordered box on the line; arrowhead at Order |
| Order | REFUNDED | Refund | solid purple line from Order down-left to Refund; label in a purple-bordered box on the line; arrowhead at Refund |
| Order | CONTAINS | Product | dark-green label box sitting flush between the Order and Product circles; connector line and arrowhead hidden under the box — direction Order → Product inferred [?] |
| REUSE — general | optional | entity diagram | dashed teal arrow, left → right (into the diagram) |
| REUSE — broad & domain | optional | entity diagram | dashed teal arrow, right → left (into the diagram) |
| TOP DOWN | (feeds) | entity diagram | solid teal block arrow, down, no label |
| BOTTOM UP | (feeds) | entity diagram | solid orange block arrow, up, no label |

## Diagram

```mermaid
flowchart LR
    TOPDOWN["TOP DOWN · experts define entities, properties, relations & constraints"]
    EXPERT["“Expert Systems 2.0”"]
    BOTTOMUP["BOTTOM UP · extract from docs & reviews — NER / LLM mining"]

    subgraph GENERAL["REUSE — general"]
        SchemaOrg["Schema.org<br/><i>Org, Person, Product</i>"]
        FOAF["FOAF<br/><i>people & organizations</i>"]
        DublinCore["Dublin Core<br/><i>documents & metadata</i>"]
        SKOS["SKOS<br/><i>concepts & taxonomies</i>"]
    end

    subgraph BROAD["REUSE — broad & domain"]
        Wikidata["Wikidata<br/><i>curated world entities</i>"]
        DBpedia["DBpedia<br/><i>extracted from Wikipedia</i>"]
        FIBO["FIBO<br/><i>finance</i>"]
        GoodRelations["GoodRelations<br/><i>e-commerce</i>"]
    end

    subgraph CORE[" "]
        Customer(("Customer"))
        Order(("Order"))
        Refund(("Refund"))
        Product(("Product"))
        Customer -- "PLACED" --> Order
        Order -- "REFUNDED" --> Refund
        Order -- "CONTAINS" --> Product
    end

    TOPDOWN ==> CORE
    BOTTOMUP ==> CORE
    GENERAL -. "optional" .-> CORE
    BROAD -. "optional" .-> CORE
```

*Mermaid places every incoming edge on the same side of the entity diagram; on the slide the TOP DOWN box is above, BOTTOM UP below, REUSE — general on the left and REUSE — broad & domain on the right. “Expert Systems 2.0” is an unconnected annotation next to the TOP DOWN box, not a diagram node.*

## Notes

- Right image edge: a small dark-grey vertical bar at the far right, near the lower-right corner, is cut off by the image edge; it looks like a viewer/scrollbar artefact rather than slide content [?].
- CONTAINS connector: the label box covers the whole gap between the Order and Product circles, so no arrowhead is visible; the direction Order → Product is inferred from label placement and wording [?].
- The BOTTOM UP box sits only a few pixels from the bottom image edge; its border is visible and its text is complete (not cut off).
- No slide number, footer or watermark is visible.
- Provenance: the transcript in `full_research.txt` was not consulted while transcribing this slide, so no timestamp range is cited and no claim is made that the slide comes from the Coyle talk.
