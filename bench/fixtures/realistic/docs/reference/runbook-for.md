---
type: Edge Type
title: runbook_for
description: "Connects a runbook to the service whose incidents and alerts it is written for."
from: [Runbook]
to: [Service]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-03-11" }
---

# runbook_for

## Allowed from / to / inverse

`runbook_for` is read from the runbook to the service. The subject is always a runbook: an operational procedure, kept with the other runbooks, that names the service it covers in its opening line. The object is always a service page, because the procedure is only meaningful against a service that exists and has an owner.

The direction encodes authorship and maintenance. When a service changes its failure modes, the runbook that covers it has to change with it, and the edge makes that dependency visible: follow `runbook_for` from any service page and you have the complete set of procedures written against it. The reverse question - which service does this runbook belong to - is answered by the single outgoing edge each runbook carries; a runbook covers one service, and breadth beyond that belongs in a guide instead.

There is no inverse predicate declared. Readers who need the service's runbooks follow this edge forward from the service's folder listing, and writers who find a runbook serving two services split it or reword it, so the one-to-one shape of the edge holds.
