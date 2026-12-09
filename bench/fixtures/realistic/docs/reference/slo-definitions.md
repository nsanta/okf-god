---
type: Reference
title: SLO definitions
description: "The measurement model behind every service SLO at Northwind Payments: indicators, objectives, error budgets and burn alerts."
tags: [slo, reliability, observability]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-04-24" }
---

# SLO definitions

Every SLO in this documentation set uses the same measurement model. The
model defines what is measured, over what window, and what counts as burning
the budget, so that a reader moving between service pages does not have to
relearn the vocabulary each time. The numbers themselves live on each
service's page; this page explains the shape they all share.

## Indicators and objectives

A service-level indicator is a ratio measured in production: the count of
good events over the count of valid events, over a rolling window. "Good" is
defined per indicator - a posting that returned in time, a delivery that
reached the endpoint, a token issued on the first attempt - and the
definition is written next to the objective on the service page, because the
definition, not the number, is what people argue about.

Objectives are stated against percentile latencies and success ratios. A
latency objective reads "p99 under the threshold on the page", which means
ninety-nine percent of the valid events in the window met the threshold, and
the one percent tail is expected, not exceptional. Percentiles are computed
over the whole fleet and over all regions a service runs in, never per
instance, because per-instance health is an alerting concern, not an SLO.

| Term | Meaning |
| --- | --- |
| SLI | The good-over-valid ratio, measured in production |
| Objective | The target the SLI is held to, per service page |
| Window | The rolling period the ratio is computed over |
| Error budget | The complement of the objective, spent by bad events |
| Burn rate | How fast the budget is being spent relative to plan |

## Error budgets

The error budget is what the objective leaves behind: the share of events a
service may handle badly in the window and still be meeting its SLO. The
budget is spent by every bad event and replenished only by the window rolling
forward. Teams spend the budget deliberately - risky deploys, load tests,
cutover work - and the deploy checklist asks whether the budget is healthy
before a change ships.

A budget exhausted inside the window does not page anyone by itself. It
means the change-management conversation happens: the service freezes
non-essential change until the burn slows, and the incident review of any
contributing incident records how the budget was spent.

## Burn alerts

Alerting on the SLO is done through burn rates, not through instantaneous
thresholds. A burn rate is the ratio of the budget actually spent over the
window to the budget that would be spent if the objective were met exactly.
Two alert tiers run on every service:

- A fast-burn alert on a short window, which catches acute failures - an
  outage, a queue wedged shut - and pages the owning team's on-call through
  PagerDuty.
- A slow-burn alert on a long window, which catches persistent degradation
  that an outage page would never show - a subtly worse tail, a replay loop
  eating budget - and opens a ticket for the owning team instead of paging.

The two tiers exist because the opposite failure modes need opposite
responses: paging on a slow burn produces fatigue, and ticketing a fast burn
produces nothing at all. PromQL expressions for both tiers are templated in
the alerting repository, and the Grafana dashboard for each service shows the
budget remaining, not just the raw indicator.

## Where the numbers live

This page deliberately carries no service-specific numbers. Each service page
states its own indicators and objectives in its SLO section - the ledger's
posting latency, the dispatcher's delivery success, identity's token issuance
- because the owner of the number and the owner of the service should be the
same team. When an objective changes, the change goes through the
[Change management](../playbooks/change-management.md) process, and the
[Capacity planning](../playbooks/capacity-planning.md) playbook reviews
whether the objective still fits the traffic at the quarterly review.

## Related

- [Severity definitions](../decisions/severity-levels.md) - what an SLO breach escalates to, and how fast.
- [Incident review](../playbooks/incident-review.md) - how budget spent during incidents is accounted for.
- [Regions and cells](./regions-and-cells.md) - where the fleet being measured runs.
