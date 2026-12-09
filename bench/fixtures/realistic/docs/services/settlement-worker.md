---
type: Service
title: Settlement Worker
description: "Assembles captured payments into settlement batches, converts currencies with FX quotes and posts the settlement entries to the ledger."
tags: [payments, settlement, kafka]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-02-10" }
---

# Settlement Worker

## Overview

The Settlement Worker turns captured payments into money actually moving to platform bank accounts. It watches the event stream for completed payments, groups them into settlement batches per merchant account and currency, converts amounts when the settlement currency differs from the payment currency, and posts the batch's entries to the ledger when the batch is submitted and again when the bank confirms. Merchants see the result as a settlement batch on their account and a notification when it settles.

The worker is written in Go and is deliberately stateless: batch records live on the ledger, consumer offsets live with its Kafka consumer group, and nothing else needs durable state. That is what makes replay safe; the shape of a batch record is documented in the [settlement batch](../reference/settlement-batch.md) reference. Payments Core owns the worker, and the scheduler that decides when batches open and close is a separate service on the same team.

A settlement batch is the unit the platform uses to talk about money leaving. Each batch groups the captured payments for one merchant account in one currency over one cutoff window, converts them if needed, and moves the total to the platform's bank account for that rail. The merchant-visible record, the notification and the accounting entries all carry the same batch id, which is what keeps support questions answerable years later.

## Architecture

The worker runs two loops: a continuous assembly loop and a cutoff-driven submission loop.

**Assembly.** The worker consumes `ledger.events` with the consumer group `settlement-worker-batching`. Completed payment entries accumulate into an open batch per merchant account and currency. When the scheduler marks a cutoff window due, the worker closes the batch: it totals the entries, requests the conversion rate for any cross-currency remainder from the FX Rate Service, and stamps the quote id and locked rate into the batch record. The worker consumes FX rates from the FX Rate Service; how those rates are produced and refreshed is documented on that service's page, not here.

**Submission.** A closed batch is posted to the ledger, submitted to the banking rail, and tracked to confirmation. On confirmation the worker posts the settlement completion entries and asks the Notification Service to send the merchant's settlement notice. If the rail rejects or stalls the batch, the batch record moves to the exception state and the batch stuck runbook takes over.

A batch walks its own lifecycle: `open` while entries accumulate, `ready` when the scheduler marks its window due and the totals are stamped, `submitted` when the ledger posting and the rail submission succeed, `confirmed` when the bank acknowledges, and `exception` when anything stalls the path. Every transition happens as a ledger posting, so a batch's state is always reconstructible from entries alone. A batch never skips states and never reopens; if a submitted batch fails at the rail, recovery happens in a fresh attempt under the runbook, not by rewinding the old record.

A batch record as the worker writes it:

```yaml
batch:
  id: sb_20260605_eur_001
  merchant_account: acct_5f2b91c8
  currency: EUR
  entries: 1284
  total_minor: 9874500
  fx_quote:
    pair: USD/EUR
    rate: "0.9210"
    quote_id: fxq_88c12a
  state: submitted
```

Every conversion in a batch carries its quote id. That rule exists because a settlement audit has to answer "which rate did this batch use" years later, and a bare number in a record cannot; only a quote reference can.

## Dependencies

- [FX Rate Service](fx-rate-service.md "{type: depends_on}") -- the worker consumes FX rates from the FX Rate Service for every cross-currency conversion; the refresh behavior is documented on that service's page.
- [Ledger](ledger.md "{type: depends_on}") -- batch records, settlement entries and the event stream the worker assembles from.
- [Notification Service](notification-service.md "{type: depends_on}") -- sends the merchant-facing settlement notices once a batch confirms.

## SLOs and capacity

| Indicator | Target | Window |
| --- | --- | --- |
| Cutoff adherence | every batch marked due by the scheduler settles in its cutoff window | per cutoff |
| Assembly lag behind `ledger.events` | p99 under one minute | rolling 1 hour |
| Batch submission latency, close to rail submission | p95 under 10 minutes | per cutoff |
| Notification handoff success | 99.9% of settled batches produce a notice | calendar month |

Nightly settlement dominates load: the heaviest cutoffs process most of a day's volume in a single window, and the consumer group's partition assignment is reviewed at the quarterly capacity review alongside Kafka partition headroom. The worker scales horizontally; batches are keyed by merchant account and currency, so assembly parallelizes without coordination and a slow merchant never delays anyone else's batch.

Dashboards live in the settlement Grafana folder: assembly lag per partition, batch ages by state, cutoff adherence per currency, and notification handoff success. Prometheus alerts page the Payments Core rotation on batch age and consumer lag; the triage order for those alerts lives in the runbook rather than on this page.

## Failure modes

| Failure | Detection | Impact | First response |
| --- | --- | --- | --- |
| Batch stuck before submission | Batch age alert at the exception state | Merchant settlement is delayed; entries stay consistent | Run the batch stuck runbook; its recovery steps coordinate replay with the scheduler's kill switches |
| FX quote unavailable at close | Quote error-rate alert | Cross-currency batches hold open rather than post with a guessed rate | Wait for the FX service to recover; escalate with the vendor escalation playbook if the provider is down |
| Consumer lag on `ledger.events` | Lag metric per partition | Batches assemble late; cutoff adherence slips | Scale the consumer group; check partition headroom from the capacity review |
| Ledger posting failure | Posting error alerts | Batches stay in `ready` until the ledger recovers | Automatic retries; engage the ledger on-call if errors persist |
| Notification handoff failure | Notice error-rate alert | Ledger state is correct; merchants miss the notice | The Notification Service retries; verify from its dashboards before resending by hand |
| Rail confirmation delayed | Batch age alert in `submitted` | Merchants see `submitted` longer than usual; no data problem | Confirm against the rail's status feed; the batch stuck runbook decides between waiting and replay |

The one behavior the worker refuses under failure is guessing: no batch is ever posted with a stale rate, a missing quote, or a manual number typed into a record.

## Runbooks

- [Settlement batch stuck in PENDING](../runbooks/settlement-batch-stuck.md) -- diagnosis and replay for batches that stall before the rail confirms them.

That runbook is the only one that covers the worker, and its replay procedure exists because a replayed batch must not double with the original: recovery coordinates with the scheduler's kill switches and verifies entry totals before anything re-submits to the rail.

## Ownership

The worker is owned by Payments Core and paged on the team's weekly PagerDuty rotation. Because batches are money movement, worker incidents are treated like ledger incidents: conservative severity, careful manual corrections, and every adjustment recorded as new entries rather than edits to existing ones. The worker shares dashboards, alerts and the RFC channel with the ledger and the payout orchestrator, and settlement questions from merchant support arrive through Developer Experience triage rather than paging the rotation directly.
