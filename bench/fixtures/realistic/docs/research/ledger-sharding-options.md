---
type: Research
title: Ledger sharding options
description: "A survey of ways to shard the ledger's posting path and balances as volume grows, with the constraints any option must respect."
tags: [ledger, sharding, architecture]
status: draft
generated: { by: "northwind-docs/payments-core", at: "2026-05-19" }
---

# Ledger sharding options

The ledger's write path is sized for the volume of a year ago, and
settlement batches, payout volume and merchant growth are pushing toward
the point where a single write path becomes the constraint. This note
surveys the sharding options, states the constraints that rule most of
them out, and recommends where to spend investigation effort. It is a
research draft: no decision is made here; see the
[Ledger](../services/ledger.md) page and the
[Event-sourcing the ledger](../decisions/ledger-event-sourcing.md) decision
for the architecture as it stands.

## Constraints every option must respect

- **Single-writer semantics per account.** Entries within one account are
  totally ordered and balances derive by replay, so any key that splits an
  account across writers breaks balance derivation.
- **Balanced pairs.** Every movement produces one debit and one credit of
  equal amount, placed where the reconciliation checks can compare them.
- **Replayability.** Sharding must not change the stream's per-account
  ordering, or the [Data Pipeline](../services/data-pipeline.md) and every
  derived copy drifts in ways the
  [reconciliation drift runbook](../runbooks/ledger-reconciliation-drift.md)
  would have to chase forever.
- **Recoverable failover.** Sharding must not multiply the things promoted
  together when the primary region degrades.

## The options considered

### Option A: shard by account hash

Split accounts across N shards by a stable hash. Each shard owns its
accounts' entries end to end: its own writer, its own order, its own
balance derivation. Cross-account movements - the common case, since every
payment moves between a merchant account and a platform account - post
with a two-phase commit that keeps the pair balanced across shards.

The appeal is symmetry: capacity grows by adding shards, and the current
ledger runs N times, unchanged. The cost is the cross-shard pair:
two-phase commit slows every posting, turns failover into a choreography
across N, and multiplies the reconciliation surface.

### Option B: shard by time

Keep the write path whole and shard history instead: entries older than a
horizon move to archive storage, and the live store holds the recent
window. Balances still derive from the full stream, but replay becomes a
two-tier read, and the working set stops growing with history.

This is not sharding in the write-path sense, and that is its virtue: the
single-writer story, the balanced-pair invariant and the stream's ordering
are untouched. It addresses growth in the store and in replay cost, where
growth is felt today; the cost is the horizon policy and the two-tier
replay read.

### Option C: shard by movement class

Separate the streams by class: card payments, payouts, settlement, fees.
Each class posts through its own path with its own capacity profile, and
classes never share an account - the platform accounts that would carry
entries from several classes are split by class too, which changes what a
balance means there.

The accounting cost is decisive against it. Balances split by class are
balances nobody can state without a query across classes, and
reconciliation becomes a cross-class join. The option solves peak batch
posting but sacrifices what the double-entry model exists to provide.

## Where the investigation should go

The recommendation is to develop Option B into a proposal and keep Option A
as the fallback. The pressure is on the store and the replay, not on the
writer: batch posting peaks sit inside the throughput target, and the
posting latency objective is met with headroom. Option A's cross-shard pair
is easy to draw and hard to operate; pay it only when single-writer
capacity is the binding constraint.

Concretely: measure the working set against archive horizon candidates,
prototype the two-tier replay read, and write the failover story for a
tiered store - the part neither option has answered yet. The quarterly
[Capacity planning](../playbooks/capacity-planning.md) review is the
checkpoint.
## Open questions

- Whether the warehouse's needs justify a second stream per shard, or the
  stream stays whole while the store shards.
- How archive-tier entries participate in finance's audit queries.
- What the trigger for revisiting Option A is, written down so the revisit
  is a measurement, not an argument.

## Related

- [Ledger](../services/ledger.md) - the current architecture and its SLOs.
- [Event-sourcing the ledger](../decisions/ledger-event-sourcing.md) - the decision this draft operates within.
- [Ledger reconciliation drift](../runbooks/ledger-reconciliation-drift.md) - the check options must keep working.
