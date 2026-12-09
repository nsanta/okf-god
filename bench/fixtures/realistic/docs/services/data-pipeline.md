---
type: Service
title: Data Pipeline
description: "Moves platform events into the warehouse and keeps the curated tables finance and risk report from."
tags: [data, warehouse, pipeline]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-05-19" }
---

# Data Pipeline

## Overview

The Data Pipeline moves platform events into the Snowflake warehouse and keeps the curated tables that finance reconciliation, risk analytics and merchant reporting read from. It is the only sanctioned path from the event backbone into analytics: dashboards and notebooks read the warehouse, not the services. The pipeline is a set of TypeScript jobs - continuous consumers for the event streams and scheduled jobs for the extracts - all deployed on Kubernetes like the rest of the platform.

Nothing in the pipeline serves merchant traffic; its product is trustworthy tables. That framing drives the design: every load is idempotent and re-runnable, every transformation is versioned, and every rejected record is kept somewhere an operator can find it, with the failure reason attached.

## Architecture

The continuous side consumes the `ledger.events` Kafka topic through the `data-pipeline-ledger` consumer group and lands events in the warehouse in three stages: raw, where events are stored as published; staged, where they are typed and deduplicated; and curated, the tables reports read. Loads are batched and idempotent on the event id, so reprocessing a window after a fix is safe and ordinary rather than an emergency.

| Curated table | Fed from | Read by |
| --- | --- | --- |
| `ledger_entries` | `ledger.events` | Finance reconciliation, risk analytics |
| `settlement_batches` | `ledger.events` | Finance, settlement reporting |
| `payouts` | `ledger.events` | Finance, merchant reporting |

The warehouse runs in us-east-1, and loads are batched every few minutes. The curated schema is versioned in the repository; a schema change is a reviewed change, coordinated with the [Ledger](../services/ledger.md) team when it touches event shapes, so the pipeline's schema never drifts from the events it consumes.

A curated table definition, as an example of the shape the curated layer follows:

```sql
create table curated.ledger_entries (
  entry_id        string,
  event_id        string,
  batch_id        string,
  account         string,
  direction       string,
  amount_minor    number,
  currency        string,
  posted_at       timestamp_tz
) cluster by (posted_at);
```

## Dead-letter queue

Events that fail transformation or validation do not disappear. They are routed to the pipeline's dead-letter queue with the failure reason attached, and the dead-letter queue keeps records for 7 days before they expire. Operators replay from the dead-letter queue after fixing the transform; replay is idempotent, so a record that was partially processed before the failure is simply completed rather than duplicated.

Growth in the queue is the alert that catches schema drift early, and it is watched more closely than raw load: a healthy pipeline has a nearly empty queue, and a growing one has a transformation that no longer matches the events arriving. Replaying a full day of records is a routine operation, done with the replay tooling in the service repository and checked against row counts afterwards.

## Dependencies

- [Ledger](../services/ledger.md "{type: depends_on}") - the pipeline consumes `ledger.events`, which the ledger publishes for every posting. Event shape changes are agreed with the ledger team before they ship, because the pipeline's schema moves with them.

Warehouse credentials come from the secrets manager. There are no other service dependencies; extracts from internal tooling are pulled by the scheduled jobs, never pushed, so the pipeline controls its own load shape.

## SLOs and capacity

The lag SLO is 10 minutes, measured from event publication on the topic to availability in the staged tables. Curated tables are rebuilt from staged on the same cadence, so reporting freshness follows ingestion lag rather than having a separate target to keep honest.

| Indicator | Target | Notes |
| --- | --- | --- |
| Ingestion lag | 10 minutes | Publication to staged availability |
| Curated freshness | follows ingestion lag | Rebuilt from staged on each load |
| Peak sustained throughput | 2000 events/s | Settlement-day peak |
| Warehouse load success, per day | 99.9% | Measured per table |

Peak load is 2000 events per second on settlement days. The continuous consumers scale horizontally on lag, and the scheduled jobs are spread so they never overlap the settlement window, when both event volume and the cost of being behind are at their highest.

## Failure modes

| Failure | Behaviour | On-call action |
| --- | --- | --- |
| Schema drift on events | Records route to the dead-letter queue with the failure reason | Fix or roll back the transform, then replay; strict mode rejects instead of routing |
| Warehouse load failure | The window retries with backoff and is reprocessed idempotently | Inspect the load history; re-run the window if needed |
| Consumer lag growth | Lag rises past target; alerts fire on burn | Scale the consumer group; sustained lag is covered by the runbook below |
| Duplicate events | Dropped on the event id | None; duplicates are expected during replays |

The `data_pipeline_strict_schema` flag changes the drift behaviour: when it is enabled, invalid events are rejected at ingestion instead of being routed to the dead-letter queue. It is used deliberately, during a known schema migration, and switched back afterwards; leaving it on outside a migration turns every upstream mistake into missing rows instead of parked ones.

## Runbooks

[Data pipeline lag over SLO](../runbooks/data-pipeline-lag.md) covers sustained lag over target: how the burn alerts page, how to tell consumer saturation from warehouse slowness, and the replay steps in order.

## Ownership

- **Team**: Platform. The service follows the Platform weekly on-call rotation.
- **Escalation**: PagerDuty service `platform-data-pipeline`; incidents are classified with the [severity definitions](../decisions/severity-levels.md).
- **Dashboards**: Grafana `data-pipeline / lag`; alerts `PipelineLagSLOBurn` and `PipelineDlqGrowth` fire to PagerDuty.
- **Code**: `platform/data-pipeline` in the monorepo; curated schema under `platform/data-pipeline/schema`.
