---
type: Decision
title: Adopting Kafka for event delivery
description: "Why Northwind Payments routes service events through Kafka topics instead of point-to-point calls."
tags: [kafka, events, platform]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-01-15" }
---

# Adopting Kafka for event delivery

## Context

Services used to notify each other with direct HTTP calls: the gateway told
the ledger that an authorization cleared, the ledger told the payout
orchestrator that funds were reserved, and every pair maintained its own retry
logic. Adding a consumer meant editing the producer; a consumer outage backed
up the producer; and a lost call was discovered days later in reconciliation,
when the trail had gone cold. The company needed one event backbone with
delivery guarantees, ordering, and a place to replay from.

Two smaller options were considered first. A shared queue with one consumer
per service would have fixed the lost-call problem but not the ordering one,
because the queue rebalanced across consumers mid-stream. A change-data-capture
pipeline off the databases would have covered ledger-shaped events only, and
half of the notifications were produced by services that own no database of
record. A broker with explicit topics, groups, and offsets was the smallest
option that satisfied all three needs.

## Decision

Kafka is the event backbone. Producers publish domain events to a small set of
topics; consumers join with their own consumer group and materialize what they
need. Delivery is at-least-once, so every consumer must be idempotent, and
ordering is guaranteed per key, with producers keying events by the aggregate
they describe.

### Topics

| Topic | Produced by | Typical consumers | Keyed by |
| --- | --- | --- | --- |
| ledger.events | Ledger | settlement worker, data pipeline, ledger projector | aggregate id |
| payments.authorizations | Payment Gateway | fraud scoring, data pipeline | payment intent id |
| webhooks.outbox | Webhook Dispatcher | dispatcher delivery workers | subscription id |

Consumer groups follow one naming rule: `<service>-<purpose>`, for example
`settlement-worker-batch-tracking` or `data-pipeline-warehouse-feed`. The rule
is enforced in code review and by the topic ACLs, because a group name is
load-bearing: it identifies the consumer in lag dashboards and in the runbooks
that reference it.

### Delivery semantics

- At-least-once: a consumer that fails mid-batch sees the batch again. The
  idempotency keys carried in event payloads make re-processing collapse.
- Per-key ordering: events for one aggregate arrive in order; events across
  aggregates do not, and consumers must not assume they do.
- Replay: consumer offsets are owned by the consuming service, so a consumer
  can rewind to a position and rebuild its state without touching the
  producers.

```yaml
# Excerpt: settlement worker consumer definition
service: settlement-worker
purpose: batch-tracking
topics: [ledger.events]
group: settlement-worker-batch-tracking
delivery: at-least-once
```

### Consumer group naming, concretely

```yaml
settlement-worker-batch-tracking      # right
settlement-worker                     # wrong: no purpose
data-pipeline-warehouse-feed          # right
payments-consumer                     # wrong: no service, no purpose
```

The wrong shapes above look harmless and are not: a group name without the
service prefix collides across teams, and one without the purpose collides
with the next reader the same service grows. Both collisions surface later as
two services silently sharing an offset, which is a data-loss incident, not a
naming annoyance.

## Consequences

- Every event consumer owns a consumer group and a lag dashboard; lag is the
  consumer's health signal, reviewed in weekly triage.
- Producers stopped owning delivery lists. Adding a consumer no longer touches
  the producer's code, which is where most of the operational wins came from.
- Schema changes need care. Events are versioned, and consumers must accept
  the versions currently published. Breaking a consumer's assumptions now
  shows up as lag, which is easier to see than a silently lost call.
- The broker cluster is critical infrastructure; its headroom is reviewed with
  the rest of platform capacity planning
  ([Capacity planning](../playbooks/capacity-planning.md)).
- Migration off point-to-point calls is incremental. A producer moves one
  notification at a time, keeps the old call behind a flag until the consumer
  confirms parity, then deletes it. The flag removal is part of the producer's
  migration checklist, not an afterthought, because a forgotten flag means the
  backbone and the old path both run forever.

## Status

Accepted in January 2026 for the platform event backbone; migration of the
remaining point-to-point notifications continues. The event-sourcing decision
for the ledger builds directly on this one
([Event-sourcing the ledger](./ledger-event-sourcing.md)).
