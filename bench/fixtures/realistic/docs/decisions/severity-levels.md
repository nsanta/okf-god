---
type: Decision
title: Severity definitions
description: "The shared SEV-1 to SEV-4 vocabulary for incidents at Northwind Payments and what each level demands."
tags: [incidents, severity, process]
status: stable
generated: { by: "northwind-docs/platform", at: "2025-11-18" }
---

# Severity definitions

## Context

Before this decision, each team labeled incidents with its own scale, so a
"major" outage for Payments Core and a "major" alert for Platform meant
different things. Paging intensity, review deadlines, and the weekly incident
report could not be compared across teams, and postmortems arrived on
inconsistent schedules because every team negotiated its own. A shared
vocabulary is the cheapest way to make incident response comparable across the
company, and it needs one owner so it does not drift back.

## Decision

Every incident carries exactly one severity from SEV-1 (highest) to SEV-4
(lowest). The severity is set by the responder who declares the incident and
can be revised as impact becomes clear; when in doubt, declare higher and
downgrade. Declaring is cheap, under-severity is expensive.

| Level | Definition | Typical examples |
| --- | --- | --- |
| SEV-1 | Customer-facing payments or ledger integrity is broken; money movement is affected | Gateway rejecting all authorizations; ledger divergence; a full region outage |
| SEV-2 | A core function is degraded for many merchants, or a single-merchant breakage with no workaround | Elevated authorization failures; payout batches delayed; webhook deliveries failing broadly |
| SEV-3 | A component is impaired but workarounds exist, or impact is limited to internal users | Slow dashboard queries; one consumer group lagging; a flaky sandbox |
| SEV-4 | Cosmetic or minor issues with no material impact | A stale dashboard panel; a broken doc link; a noisy alert that needs tuning |

### Paging expectations

SEV-1 and SEV-2 page the owning team's on-call immediately and open an
incident channel; SEV-3 is filed as a ticket that the on-call triages the next
business day; SEV-4 is tracked like ordinary work. Alert routing maps the
Prometheus severity label onto this table, so a fired alert arrives
pre-classified:

```yaml
# Alertmanager routing excerpt: Prometheus label -> Northwind severity
routing:
  - match: { severity: critical }
    sev: SEV-1
  - match: { severity: error }
    sev: SEV-2
  - match: { severity: warning }
    sev: SEV-3
  - match: { severity: info }
    sev: SEV-4
```

Misclassifications are corrected in the weekly triage rather than by hand at
3 a.m.; if a label maps to the wrong level twice, fix the routing, not the
habits.

### Incident review windows

After the incident is resolved, the review is due on this schedule:

- SEV-1: the review is completed within 2 business days.
- A SEV-2 incident review must be completed within 5 business days.
- SEV-3: the review is completed within 10 business days.
- SEV-4: reviewed at the quarterly review, together with the other low-severity
  items of the quarter.

Reviews are blameless and the review document is filed next to the incident
timeline; the review process itself, including who chairs it, lives in the
incident review playbook.

## Consequences

- The [Incident review](../playbooks/incident-review.md) playbook uses these
  levels for its timeline and its review deadlines, so the playbook never
  carries its own copy of the windows.
- Weekly reports and capacity planning count incidents by level, which is only
  meaningful because the vocabulary is shared.
- Teams may keep finer-grained internal scales for their own triage, but an
  incident declared to the company always carries exactly one SEV level.
- Introducing a fifth level, or renaming one, is a company-wide change and
  needs the same review process this decision went through.

## Status

Accepted in November 2025 after a two-team trial and adopted company-wide the
following month. Amended once to clarify paging expectations; the review
windows have not changed since adoption.
