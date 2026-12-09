---
type: Edge Type
title: decided_by
description: "Connects a service or runbook to the decision whose rules it currently implements or follows."
from: [Service, Runbook]
to: [Decision]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-03-11" }
---

# decided_by

## Allowed from / to / inverse

`decided_by` is read from the page that behaves a certain way to the decision that made it behave that way. The subject is a service page or a runbook; the object is always a decision in the decisions folder, written in the ADR style with context, decision, consequences and status. The edge answers the reader's question "why is it like this, and where do I argue about it" without leaving the page.

A subject may carry several `decided_by` edges when several decisions shape its behavior: a rate limit decision, a storage decision, a signing scheme decision. The object side is where the constraint lives - many pages may be decided by the same decision, and each of them links to it rather than restating its contents. When a decision is superseded, the pages that pointed at it move their edge to the successor as part of the superseding change, so a stale edge is a bug in the page, not in the graph.

There is no inverse predicate declared. To find the pages a decision governs, read the decision itself: its consequences section names them, because a decision that cannot name what it decides was not ready to be accepted.
