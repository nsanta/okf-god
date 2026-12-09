---
type: Playbook
title: Capacity planning
description: "Keeps stores and topics ahead of peak traffic through the quarterly review."
tags: [capacity, kafka, planning]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-06-05" }
---

# Capacity planning

Capacity at Northwind is reviewed quarterly, per store, against peak rather than average. The review is a meeting with a table, not a vibe: every store has a headroom signal, a target and an owner, and the outcome is either "headroom holds" or a ticket with a date.

## The quarterly review

The duty leads of Platform and Payments Core walk the table below with current numbers pulled from Grafana and the cloud consoles. Each row ends in one of three outcomes: green, meaning headroom holds through the next projected peak; amber, meaning a ticket is opened and the work lands inside the quarter; or red, meaning the store goes on the watch list and the next weekly ops sync tracks it. Projected peaks come from the finance growth forecast plus the last quarter's observed peak, not from hopeful extrapolation, and the projections are attached to the review notes so next quarter can grade them.

```bash
# Pull the numbers the review reads
nwp capacity report --quarter 2026-Q2 --store all
```

## Headroom signals

| Store | Headroom signal | Target | Owner |
| --- | --- | --- | --- |
| Kafka topics | Partition count against peak consumer throughput | 2x observed peak | Platform |
| Postgres (gateway, ledger, identity, payouts) | Connection pool use at peak | under 70% | Owning team |
| Redis (config cache, fraud feature cache) | Memory use and eviction rate at peak | No evictions at peak | Platform |
| DynamoDB (dispatcher subscription state) | Throttled requests per minute | Zero | Platform |
| Snowflake warehouse | Load queue time at the morning peak | Under 1 minute | Data platform |

A store that misses its target twice in a row stops being a capacity problem and becomes an architecture conversation; the review records that handoff rather than carrying a failing store indefinitely.

## Off-cycle reviews

The quarterly meeting is the floor, not the ceiling. Three triggers force an off-cycle pass over the table: a merchant cohort landing ahead of forecast, a store that paged for saturation rather than for faults, and any architecture change that moves load between stores - moving a consumer group, adding a replica, resizing a warehouse. An off-cycle review is short: re-read the affected rows, confirm the targets still make sense, and either open the ticket or record green. Skipping the pass because the quarter is nearly over is how an amber row quietly becomes the next SEV-1's contributing factor.

## Kafka partition headroom

Partitions scale with peak consumer throughput, not with average, and the two topics that grow with merchant count are `ledger.events` and `webhooks.outbox`. Adding partitions is cheap; doing it badly is not: partition count changes the key-to-partition mapping, so consumers that expect per-key ordering need a coordinated change with their producers. The convention is that every consumer group is named `<service>-<purpose>`, and the group's lag panel is the evidence the review reads - a group that rides near its limit at peak is amber even if the brokers have room to spare.

Increase partitions during a quiet window, with the producers aware, and never during a SEV-1: repartitioning mid-incident is how a bad hour becomes a lost weekend. The change goes through a ticket like any other, and the verification is the lag panel at the next peak, not the broker's acknowledgment.

## Databases and warehouse

Postgres headroom is read from pool use at peak, not from CPU: a database at 60% CPU with a saturated pool is failing its services while looking healthy on the wrong panel. Redis headroom is eviction-free peak behavior, because evictions mean the feature cache is quietly lying to fraud scoring about warmth. Snowflake headroom is queue time at the morning load peak, which the data pipeline feels first; when queue time creeps, the pipeline lag runbook is the downstream symptom and the warehouse resize ticket is the upstream fix.

## Related

- [Data Pipeline](../services/data-pipeline.md) - the consumer whose lag shows warehouse saturation first.
- [Webhook Dispatcher](../services/webhook-dispatcher.md) - the outbox topic's biggest consumer group.
- [Ledger](../services/ledger.md) - the event stream whose growth drives partition planning.
- [SLO definitions](../reference/slo-definitions.md) - how headroom targets relate to error budgets.
