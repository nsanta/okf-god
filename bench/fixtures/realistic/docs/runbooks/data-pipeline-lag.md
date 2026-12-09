---
type: Runbook
title: Data pipeline lag over SLO
description: "Finds and fixes the stage holding the warehouse behind the ledger."
tags: [data, warehouse, on-call]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-06-02" }
---

# Data pipeline lag over SLO

Runbook for the Data Pipeline. [Data Pipeline](../services/data-pipeline.md "{type: runbook_for}") moves ledger events into the Snowflake warehouse that finance and analytics read. This runbook covers lag: warehouse tables falling behind the ledger by more than the lag SLO the pipeline page defines.

## Symptoms

The lag panel, measured in seconds behind the ledger tip per table, crosses its SLO band. Finance's morning numbers look like yesterday's: balances that should include overnight postings do not. Analysts rerun queries, get the same stale results, and file tickets. The pipeline's dead-letter queue starts collecting records it could not transform, which turns a freshness problem into a completeness one if ignored.

## Impact

The ledger is unaffected; this is a freshness problem, not a correctness problem, unless someone treats stale warehouse rows as current while reconciling payouts or reporting position. Decisions made on stale numbers are the real cost. Long lags also starve the comparisons the ledger drift runbook depends on, so its alerts start disagreeing with reality in both directions.

### Lag response bands

| Lag against SLO | Reading | Response |
| --- | --- | --- |
| Under 1x | Nominal | None |
| 1x to 3x, sustained 30 minutes | A stage is struggling | Diagnose in this runbook |
| Over 3x | Multi-stage failure or real backlog | Page the Platform on-call |

## Diagnosis

Lag is a property of the slowest stage: consume from Kafka, transform, load into Snowflake. Find the slow stage before touching anything.

```bash
# Per-stage lag and throughput
nwp pipeline lag --stage all

# Job health; the pipeline's workers are TypeScript jobs on Kubernetes
kubectl -n platform get pods -l app=data-pipeline
kubectl -n platform logs deploy/data-pipeline-loader --since=30m | grep -E 'error|retry'

# Where the warehouse consumer group actually sits on ledger.events
kubectl -n platform exec deploy/kafka-exporter -- kafka-consumer-groups.sh \
  --describe --group data-pipeline-warehouse
```

The usual culprits, most likely first. A suspended or resized Snowflake warehouse: loads queue at the warehouse and the pipeline looks idle. A poison record: one malformed event stops a partition until it is moved aside. A genuine backlog: an upstream incident burst ledger events, and the pipeline is behind because the ledger was busy - check the ledger's event rate before declaring a pipeline incident.

## Mitigation

```bash
# Park a poison record out of the consuming partition into the DLQ
nwp pipeline dlq park --partition 7 --offset 4122 --reason "schema drift, TICKET-1188"

# Resume a suspended warehouse and let the loader drain
nwp pipeline warehouse resume --target wh_ledger_loads
```

Do not scale the pipeline up "to catch up faster" without checking warehouse capacity first: the load stage saturates before the consumers do, and a bigger consumer group just queues deeper at Snowflake. Parked records are not fixed records; every one needs a ticket against the schema change that broke it, or the same record parks again tomorrow.

## Recovery

Lag decays at the load stage's drain rate; watch the panel, not the pods. Confirm dead-letter depth returns to nominal and that every parked record has an owner. After a large backlog, post the expected catch-up time in #finance-data before finance opens tickets - a predicted late hour lands better than a surprise one. If lag followed a ledger incident, note the overlap in the incident review so the capacity conversation includes burst behavior, not just steady state.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Lag over 3x SLO for 30 minutes | Platform on-call | #platform-oncall |
| Snowflake warehouse limits hit | Data platform lead | #data-platform |
| Poison records traced to a schema change | Owning team via the change ticket | #platform-deploys |

## Related

- [Data Pipeline](../services/data-pipeline.md) - the stages, the lag SLO and the dead-letter retention facts.
- [Ledger](../services/ledger.md) - the event stream the pipeline consumes.
- [Ledger reconciliation drift](../runbooks/ledger-reconciliation-drift.md) - the comparison stale warehouse data breaks.
- [Change management](../playbooks/change-management.md) - how schema changes that break the pipeline should be routed.
