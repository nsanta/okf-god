---
type: Decision
title: Event-sourcing the ledger
description: "Why the ledger is an append-only event stream and how balances are derived by replay."
tags: [ledger, events, architecture]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-02-24" }
---

# Event-sourcing the ledger

## Context

The ledger keeps the double-entry records for every movement of money at
Northwind. Restores and rebuilds used to depend on periodic balance snapshots.
A snapshot was a large read against the live tables, it froze a view that was
already stale by the time it finished, and a restore could reproduce balances
only as of the snapshot, never as of any moment in between. Reconciliation
kept finding drift that no snapshot could explain, and auditors wanted the
intermediate history, which snapshots throw away by design.

The retired predecessor decision describes the snapshot approach and its
limits ([Snapshot storage for the ledger](./ledger-snapshot-storage.md)).

The trigger for revisiting this was a restore drill. Restoring a month-old
balance state took hours of manual log replay on top of the snapshot, and the
result did not reconcile cleanly, which meant the drill produced a restore
nobody trusted. The platform had already built the event backbone for
services, which made the stream approach cheap to try in shadow before
committing.

## Decision

The ledger is event-sourced. The system of record is an append-only stream of
immutable events; balances are not stored as primary truth but derived by
replaying the stream. Every posted entry is an event on the `ledger.events`
Kafka topic, delivered through the platform event backbone
([Adopting Kafka for event delivery](./adopt-kafka-for-events.md)).

Rules the implementation follows:

- Events are immutable and never updated. A correction is a new, compensating
  event that references the original, so the stream stays a faithful history.
- Each event carries the double-entry legs, the aggregate it belongs to, and
  the idempotency key of the operation that produced it, so replays collapse
  duplicates instead of double-posting.
- Consumers read the topic with their own consumer group and materialize what
  they need: the [Settlement Worker](../services/settlement-worker.md) tracks
  batch state, the [data pipeline](../services/data-pipeline.md) feeds the
  warehouse, and the ledger's own projector maintains the queryable balances
  projection.

### Events on the topic

| Event | Emitted when | Key fields |
| --- | --- | --- |
| entry.posted | A double-entry entry commits | legs, aggregate, idempotency key |
| entry.reversed | An entry is corrected or canceled | original event id, compensating legs |
| batch.opened | A settlement batch starts | batch id, transfer count |
| batch.closed | A settlement batch completes | batch id, totals |
| balance.checkpoint | A projection emits a derived checkpoint | account, derived balance, stream position |

The checkpoint events belong to the projections, not to the system of record;
a checkpoint is a cache of the stream, and deleting every checkpoint loses no
history.

### Rebuild and replay

A rebuild replays the stream from the beginning into a fresh projection and
switches over when the replay catches up:

```bash
ledger-projector replay --from beginning --into balances_next --verify
```

Because events are immutable and idempotent by key, a replay converges to the
same balances as the live projection. A diverging replay means a bug, and the
[Ledger reconciliation drift](../runbooks/ledger-reconciliation-drift.md)
runbook is the first responder; it treats the projection as the suspect and
the stream as the truth.

An example event, as consumers see it:

```json
{
  "event_id": "evt_8PqWnR4LtQ",
  "type": "entry.posted",
  "aggregate": "payout_po_8NvCxK5rTz",
  "occurred_at": "2026-02-20T14:03:11Z",
  "legs": [
    { "account": "treasury_eur", "direction": "debit", "amount": 250000, "currency": "EUR" },
    { "account": "merchant_ma_nwpr_2Xk9", "direction": "credit", "amount": 250000, "currency": "EUR" }
  ],
  "idempotency_key": "payout_po_8NvCxK5rTz:submit"
}
```

### Replay tooling

Single-aggregate replay is the tool on-call uses most: it rebuilds one payout
or one merchant's entries in place and answers "what did the stream say"
during an incident. Full rebuilds run off to the side, into a shadow
projection, and switch over only after the verify pass agrees with the live
balances. Rebuild tooling never writes into the live projection directly.

### Consistency and the projection

Two stores hold balances: the queryable projection the ledger's read API
serves from, and the stream that defines what it should contain. When the two
disagree, that is a bug, and the reconciliation drift runbook owns the drill
for deciding which side is wrong. In practice the stream is almost always
right and the projection is rebuilt to match it; nothing in the system treats
the projection as authoritative over the stream, which is also why a rebuild
can run during business hours without anyone holding their breath.

## Consequences

- Rebuilds no longer need snapshots. The stream is the truth and the projector
  is disposable; restores converge to any point in the stream, not just to a
  nightly boundary.
- Consumers must be idempotent and must tolerate replay. The backbone gives
  at-least-once delivery, so duplicate events are normal, not exceptional.
- Storage grows with history. The warehouse carries the long horizon and the
  topic carries the operational window, so projector rebuilds start from the
  topic and audits go to the warehouse.
- Debugging shifted from "what did the row say" to "what did the stream say".
  Replaying single aggregates has made ledger incidents faster to explain, and
  the audit trail auditors asked for now exists by construction.
- What we gave up: the old nightly artifact was a single object that could be
  copied anywhere; the stream needs the broker to be reachable. That is an
  accepted dependency of the platform backbone, not a ledger-local one.
- On-call learned a new reflex: instead of patching a row, the drill is to
  replay an aggregate and watch it converge. The runbooks were updated first,
  which is why the cutover felt quiet from the outside.

## Status

Accepted in February 2026 after the projector ran shadow-side for a quarter
against production traffic. Supersedes the snapshot approach described in
[Snapshot storage for the ledger](./ledger-snapshot-storage.md), which remains
online only for the archives it already produced.
