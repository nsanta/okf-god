---
type: Edge Type
title: reviewed_in
description: "Connects a playbook to the decision whose standard the playbook's review steps enforce."
from: [Playbook]
to: [Decision]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-03-12" }
---

# reviewed_in

## Allowed from / to / inverse

`reviewed_in` is read from the playbook to the decision whose standard its review enforces. The subject is always a playbook: a recurring, non-emergency procedure such as incident review or capacity planning, run on a cadence rather than paged for. The object is a decision in the decisions folder that defines the vocabulary or the thresholds the playbook's review is measured against.

The direction encodes who defers to whom. The playbook does not restate the standard - it links to the decision and follows whatever the decision currently says, so when the standard changes, the playbook's text keeps working and only the numbers move in one place. An incident review, for instance, is due within the window the severity definitions set, and the playbook points there rather than copying the table.

There is no inverse predicate declared. To see which procedures enforce a decision, read its consequences section, which names the playbooks that hold people to it. A playbook that copies thresholds into its own text instead of carrying this edge drifts the first time the decision changes, which is precisely the failure the edge exists to prevent.
