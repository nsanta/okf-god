---
type: Edge Type
title: explains
description: "Connects a guide to the service or runbook whose concepts and workflows it teaches in depth."
from: [Guide]
to: [Service, Runbook]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-03-12" }
---

# explains

## Allowed from / to / inverse

`explains` is read from the guide to the thing it explains. The subject is always a guide in the guides folder: prose written for an integrator or a new engineer, teaching a workflow end to end. The object is a service page or a runbook - the service whose API the guide walks through, or the operational procedure whose steps the guide puts into context for a developer audience.

The direction follows teaching order. A reader starts in a guide, meets a concept, and follows the edge to the service page that defines it precisely; the edge therefore points away from the tutorial and toward the reference material, never the other way around. A service page never claims to explain its guides, because the service page is the thing being explained.

There is no inverse predicate declared. The catalog answers the reverse question - which guides cover this service - by listing the guides whose edges land on it, so a service owner can audit whether the integration story for their service is still current. When a guide retires, its outgoing edges retire with it; the superseding guide declares its own.
