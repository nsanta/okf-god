---
type: Research
title: "Properties are entities too"
description: "So a property can carry its own provenance: who defined it, when, and from where."
tags: [research, ontology, slide, screenshot, agents]
status: draft
generated: { by: "pi-agent/okf-god-research", at: "2026-12-05T03:19:00Z" }
---

# Properties are entities too

*Screenshot file: `Screenshot from 2026-12-05 00-14-06.png` — captured 2026-12-05 00:14:06, image size 1542x782. Related transcript: [full_research.txt](full_research.txt).*

## Transcription

Verbatim, in reading order, grouped by where the text sits on the slide.

**Title** (top-left, large, dark grey)

- Properties are entities too

**Subtitle** (under the title, green)

- So a property can carry its own provenance: who defined it, when, and from where.

**Inset illustration** (top-right corner; a stack of four sign boards on posts, partly cut off at the top and right edges of the image; a blue arrow points at it from the left)

- […]ad by [?] (small text at the very top edge, start cut off)
- Guardrails (red sign)
- Knowledge Graph (orange sign) / (facts) (small text underneath)
- Ontology (green sign)
- Taxonomy (blue sign) / (controlled vocabulary) (small text underneath)

**Main panel** (large rounded peach rectangle filling the lower two-thirds of the slide)

- Box on the left, bold monospace: `ex:orders`
- Arrow labels, bold monospace, each above its arrow: `dct:creator`, `dct:created`, `dct:source`
- Values at the arrow heads, monospace: `"Dr. C"`, `2026-11-06`, `schema.org`
- Callout text, top-right of the panel: Before an agent relies on a term, it can check the definition is trusted and current.
- Footnote, bottom-right of the panel, italic: *Provenance for one fact? RDF 1.2 triple terms.*

## Structure

### Provenance diagram (main panel)

One subject node (`ex:orders`) fans out into three labelled arrows, each ending at a literal value.

| From | Relation | To | Notes |
|---|---|---|---|
| `ex:orders` | `dct:creator` | `"Dr. C"` | solid brown arrow, directed left → right; top branch of a three-way fan-out; label sits above the arrow |
| `ex:orders` | `dct:created` | `2026-11-06` | solid brown arrow, directed left → right; middle branch of the fan-out; label sits above the arrow |
| `ex:orders` | `dct:source` | `schema.org` | solid brown arrow, directed left → right; bottom branch of the fan-out; label sits above the arrow |

The three arrows share one vertical bracket line, joined to the `ex:orders` box by a single horizontal stub. All edges are solid; none are dashed or marked optional.

### Inset sign stack (top-right illustration, top → bottom)

| Position | Sign | Small caption under the sign |
|---|---|---|
| 1 | Guardrails | — |
| 2 | Knowledge Graph | (facts) |
| 3 | Ontology | — |
| 4 | Taxonomy | (controlled vocabulary) |

### Panel text

| Item | Text |
|---|---|
| Callout (top-right of panel) | Before an agent relies on a term, it can check the definition is trusted and current. |
| Footnote (bottom-right of panel, italic) | Provenance for one fact? RDF 1.2 triple terms. |

## Diagram

```mermaid
flowchart LR
    orders["ex:orders"]
    creator["#quot;Dr. C#quot;"]
    created["2026-11-06"]
    source["schema.org"]

    orders -- "dct:creator" --> creator
    orders -- "dct:created" --> created
    orders -- "dct:source" --> source
```

The inset sign stack is an illustration, not an edge diagram; it is recorded as a list in the Structure section rather than drawn as nodes.

## Notes

- The inset illustration at the top-right is cut off by the top and right edges of the screenshot. The small text above the "Guardrails" sign reads approximately "ad by" [?]; its beginning is outside the frame and the reading is uncertain.
- The Mermaid block renders the three arrows as direct edges from `ex:orders`. On the slide they actually leave the box as one stub, split at a vertical bracket, then run horizontally to the three values.
- All three arrows are solid with filled arrowheads pointing at the values. There are no dashed, dotted or optional edges on the slide.
- The blue arrow beside the inset illustration carries no text.
- The transcript `full_research.txt` was not consulted for this note, so no timestamp range is cited and no claim is made that the slide belongs to that talk.
