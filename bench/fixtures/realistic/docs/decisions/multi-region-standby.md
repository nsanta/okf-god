---
type: Decision
title: Multi-region standby
description: "How Northwind Payments runs across two active regions and keeps an asynchronous standby for the ledger."
tags: [regions, resilience, architecture]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-03-19" }
---

# Multi-region standby

## Context

Northwind ran its production footprint in a single AWS region for years, which
made the whole platform dependent on one region's availability. The gateway,
the dispatcher, and identity could be made stateless and replicated cheaply;
the ledger could not, because its system of record needs one writer, and a
second active writer would risk diverging balances. The decision below
separates the two cases instead of pretending one policy fits both.

The drill that forced this decision simulated a region evacuation and found
that the stateless services could move in minutes, while the ledger had
neither a rehearsed plan nor a standby to move to. Fixing only the stateless
half would have left the company one ledger incident away from the same
outcome, so the standby was scoped into the same decision rather than
deferred to a separate one.

## Decision

Stateless services run active in two regions. The payment gateway, the webhook
dispatcher, identity, and fraud scoring accept traffic in `us-east-1` and
`us-west-2`, with routing steered by health checks and capacity in both.

The ledger keeps a single active writer in `us-east-1`. Its standby runs in
the standby region named on the Ledger service page (see the
[Ledger](../services/ledger.md)) and replicates asynchronously, so the standby
lags the primary by the replication delay rather than by a failover procedure.
Writes never go to the standby, which is what keeps a split-brain out of the
design.

Failover to the standby is manual. The on-call follows the
[Ledger failover](../runbooks/ledger-failover.md) runbook, which fixes the
order of steps: stop writes, confirm the replica has caught up, repoint
routing, reopen writes, and then run the reconciliation check. Failover drills
run quarterly against the standby, and the measured recovery time from the
last drill is recorded in the drill notes rather than promised here.

### What runs where

| Component | us-east-1 | us-west-2 |
| --- | --- | --- |
| Payment Gateway | active | active |
| Webhook Dispatcher | active | active |
| Identity | active | active |
| Ledger | active, single writer | none |

The ledger's standby runs outside the two active regions, in
the standby region named on the Ledger service page. The full list of regions
and what runs where is maintained in
[Regions and cells](../reference/regions-and-cells.md).

```yaml
# Failover drill checklist excerpt (ops repo)
drill: ledger-standby-failover
cadence: quarterly
steps:
  - page the owning on-call and open the incident channel
  - stop ledger writes at the edge
  - confirm replication caught up
  - repoint routing
  - reopen writes and run the reconciliation check
```

Recovery objectives: the recovery point is bounded by asynchronous replication
lag, measured in seconds under normal operation. The recovery time is a
rehearsed target tracked in the drill notes; we prefer a number we have
demonstrated over a number we have merely written down.

### Why not an active-active ledger

A second active writer was considered and rejected. Double-entry balances
leave no room for a merge step: two writers that accept the same debit twice
produce different histories, and reconciling them after the fact is the
expensive kind of incident. One writer with an asynchronous standby buys most
of the recovery value at a fraction of the risk, and it keeps the correctness
story simple enough to explain to an auditor in one sentence.

## Consequences

- Stateless failover is boring by design: both regions serve traffic all the
  time, so a region problem looks like a capacity event, not a cutover.
- The ledger standby is a cost we pay for a lower recovery point; because it
  never takes writes, it cannot drift into a competing primary.
- Cross-region replication adds write latency to ledger postings at the
  margin; the budget for that lives in the SLO section of the Ledger page,
  not here.
- Drills are the only source of truth for recovery time. If a drill slips,
  that is an incident for the owning team, not a documentation problem.
- Data residency and routing questions that merchants ask are answered from
  the regions reference, which is kept in step with this decision.
- The standby's replication lag appears on the same dashboards as the ledger's
  posting latency; it is watched, not just configured.

## Status

Accepted in March 2026 for the two-region layout with a ledger standby. The
stateless rollout finished first, and the ledger standby completed in the
following weeks. A third region is explicitly out of scope until the drill
program shows the second one is operated well.
