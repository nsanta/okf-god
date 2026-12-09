---
type: Service
title: Ledger
description: "The double-entry, append-only ledger that records every money movement on the platform and publishes each posting as an event."
tags: [payments, ledger, events, postgres]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-05-07" }
---

# Ledger

## Overview

The Ledger is the accounting core of Northwind Payments: an append-only, double-entry record of every money movement the platform executes. Authorizations, captures, refunds, payouts, settlements and fee movements all reduce to balanced debit and credit entries posted here. Entries are immutable. A correction is a new pair of entries that references the mistake, never an update or a delete, so the entry stream is a complete audit history by construction.

The ledger has no public API. It is internal infrastructure: the Payment Gateway, the Payout Orchestrator and the Settlement Worker post entries through its posting API, and every other consumer reads the `ledger.events` stream instead of querying the ledger directly. This split keeps the write path small and well understood, and it keeps ad hoc reads from competing with money movement on the same service.

Balances are derived. The balance of an account is the sum of its posted entries, materialized into a readable projection for fast lookups and checked continuously against the stored balance rows by the reconciliation job. When the two disagree, that is reconciliation drift, and it has its own runbook. Reading the ledger means reading events: dashboards, the warehouse and downstream features all consume the stream, and none of them query the ledger's database directly. The service is written in Go, runs on Postgres, and is owned by Payments Core.

## Architecture

### Accounts

An account is a colon-separated string that names its owner and purpose, for example `merchant:acct_5f2b91c8:available` or `platform:funds:pending_settlement`. The account taxonomy is part of the ledger's platform-facing contract: producers post to named accounts, consumers parse account segments, and fee movements post to dedicated platform fee accounts so merchant statements never mix fees into gross volume. Every entry names exactly one debit account and one credit account, and the amounts of the pair are equal.

### Event-sourced core

The current design follows the event-sourcing decision: the append-only entry stream is the primary record, and the readable balances are projections built from that stream. An earlier design materialized periodic snapshots and rebuilt balances from the newest snapshot; that approach was retired after it kept producing reconciliation surprises, and the retired decision stays in the decision log as history.

### Kafka delivery

Every posted entry pair is published to the `ledger.events` Kafka topic, following the platform's decision to adopt Kafka for event delivery. Delivery is at-least-once with offsets tracked per consumer group, so consumers must tolerate redelivery. Within a single account, entries are totally ordered by posting time; across accounts there is no ordering promise. The topic partitions by debit account, so all events touching one account arrive in order on one partition, and consumers that need a coherent per-account view can read a single partition. The consumer groups that matter in practice are `settlement-worker-batching`, `data-pipeline-warehouse` and `fraud-scoring-features`, each following the platform's `<service>-<purpose>` naming and owning its own offsets.

### Posting path

A posting request carries a balanced set of entries and an idempotency token. The ledger checks that debits equal credits per currency, appends the entries, updates the materialized balances in the same transaction, and publishes the event. If the publish fails, the post still stands and a repair job republishes from the entry stream, which is one more reason the stream is at-least-once.

An event as consumers see it:

```json
{
  "event": "ledger.entry.posted",
  "entry_ids": ["le_71c0ab39", "le_71c0ab3a"],
  "debit_account": "merchant:acct_5f2b91c8:available",
  "credit_account": "platform:funds:pending_settlement",
  "amount_minor": 12950,
  "currency": "USD",
  "posted_at": "2026-05-04T09:31:22Z"
}
```

### Standby and replication

The ledger is the one stateful service that runs a standby outside the primary region. The standby ledger runs in eu-west-1 and replicates asynchronously. Asynchronous replication means the standby can trail the primary by a short window during steady state, so a regional failover accepts a small, bounded loss of the newest postings rather than slowing the posting path with cross-region writes. Failover is an operator action, not an automatic one: the procedure, the data-loss accounting and the verification steps live in the failover runbook, and the regions and cells reference describes what runs where without duplicating this page.

### Storage

The Postgres schema, abbreviated to the columns that matter for reading the model:

```sql
CREATE TABLE ledger_entries (
  entry_id     uuid PRIMARY KEY,
  batch_id     uuid NOT NULL,
  account_id   text NOT NULL,
  direction    text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_minor bigint NOT NULL,
  currency     char(3) NOT NULL,
  posted_at    timestamptz NOT NULL,
  UNIQUE (batch_id, account_id, direction, amount_minor)
);

CREATE TABLE ledger_balances (
  account_id    text NOT NULL,
  currency      char(3) NOT NULL,
  balance_minor bigint NOT NULL,
  as_of_entry   uuid NOT NULL,
  PRIMARY KEY (account_id, currency)
);
```

## Dependencies

The ledger depends on as little as possible, deliberately:

- [Identity Service](identity.md "{type: depends_on}") -- service-to-service credentials for the callers of the posting API.
- [Config Service](config-service.md "{type: depends_on}") -- posting limits, per-currency batch windows and feature flags for the reconciliation job.

Three architecture decisions define how the ledger is built:

- [Event-sourcing the ledger](../decisions/ledger-event-sourcing.md "{type: decided_by}") -- the append-only stream is the record; balances are projections.
- [Multi-region standby](../decisions/multi-region-standby.md "{type: decided_by}") -- why a standby region exists and what the failover promises are.
- [Adopting Kafka for event delivery](../decisions/adopt-kafka-for-events.md "{type: decided_by}") -- why the ledger publishes a stream instead of serving reads.

The retired snapshot design is kept for history in [Snapshot storage for the ledger](../decisions/ledger-snapshot-storage.md).

## SLOs and capacity

The posting SLO is a p99 latency under 250 ms measured at the API gateway. The measurement point is deliberate: it covers the gateway's full call to the ledger, including middleware overhead, rather than the ledger's internal handler time alone, which is the smaller number an internal dashboard would show.

The rest of the indicators:

| Indicator | Target | Window |
| --- | --- | --- |
| Posting latency (p99) | the posting SLO stated above | rolling 1 hour |
| Posting API availability | 99.99% | calendar month |
| Event publish lag, post to `ledger.events` visible | p99 under 2 s | rolling 1 hour |
| Reconciliation freshness | balances at most one minute behind the entry stream | continuous |
| Sustained posting throughput | 12000 posts per second, bursts to 20000 | capacity review |

Capacity is reviewed quarterly by the [capacity planning](../playbooks/capacity-planning.md) playbook, which tracks Postgres growth and Kafka partition headroom for `ledger.events`. Nightly settlement dominates load: batch posting from the Settlement Worker compresses most of a day's volume into a few cutoff windows, and the posting path is sized so those peaks stay well inside the throughput target rather than crowding the latency budget.

## Failure modes

| Failure | Detection | Impact | First response |
| --- | --- | --- | --- |
| Replication lag to the standby grows | Replication lag metric per region | The recovery point worsens; posting is unaffected | Check the replication dashboards; throttle non-critical batch posting if lag keeps climbing |
| Kafka publish failure | Producer error-rate alert | Events are delayed; consumers fall behind until the repair job republishes | Verify the repair job is catching up; engage Platform on-call for broker-side trouble |
| Reconciliation drift | Reconciliation mismatch alert | Stored balances can misstate until resolved | Run the reconciliation drift runbook before any manual correction |
| Postgres primary loss | Health probes | Posting is unavailable until operators promote the standby | Run the failover runbook; posting resumes after promotion and verification |
| Duplicate posting attempt | Idempotency rejection counter | None; the duplicate is rejected | Investigate the producer only if rejections spike |
| Slow disk or vacuum stall on the entries cluster | Database metrics | Posting latency rises before errors appear | Check the database dashboards first; latency warnings usually precede posting errors |
| Cutoff-window posting surge | Queue depth dashboards | Latency margin shrinks during batch windows | Expected and tracked at the capacity review; alert only when the surge spills past its window |

## Runbooks

- [Ledger reconciliation drift](../runbooks/ledger-reconciliation-drift.md) -- what to do when derived balances and stored balances disagree.
- [Ledger failover to the secondary region](../runbooks/ledger-failover.md) -- the operator procedure for promoting the standby after a regional loss.

Both runbooks are written for the Payments Core rotation. Manual corrections to balances are never ad hoc: they go through the reconciliation runbook's evidence checklist and land as new entries, not edits.

## Ownership

The ledger is owned by Payments Core and paged on the team's weekly PagerDuty rotation, shared with the gateway and the payout pipeline. Ledger incidents are classified conservatively: because unrecorded or misrecorded money movement compounds, a failure that would be routine on a stateless service is treated at least one severity level higher while balances are in question. Escalation follows the platform [severity definitions](../decisions/severity-levels.md), and post-incident review follows the [incident review](../playbooks/incident-review.md) playbook. Changes to the account taxonomy or the entry model go through the Payments Core RFC channel before any code moves. Proposals about splitting the ledger as volume grows are tracked as research in [Ledger sharding options](../research/ledger-sharding-options.md); nothing there is decided, and this page describes what is running today.
