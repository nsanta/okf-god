---
type: Service
title: Payout Orchestrator
description: "Moves funds from platform accounts to merchant bank accounts, with risk gating, rate locking and bounded retry handling for bank transfers."
tags: [payments, payouts, bank]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-04-21" }
---

# Payout Orchestrator

## Overview

The Payout Orchestrator takes money off the platform and puts it in merchant bank accounts. A payout is an instruction: an amount, a currency, a destination bank account and a rail. The orchestrator gates the instruction through risk, locks an exchange rate when the payout crosses currencies, executes the bank transfer, and records every state change as ledger entries. The Payout Orchestrator is owned by Payments Core.

Merchants create payouts through the public API on `/v2/payouts` or let automatic scheduled payouts run against their available balance. The v1 payout endpoints are deprecated and retire on the schedule the v1 deprecation decision sets; new integrations must use `/v2`.

Teams use payouts for three things: sweeping available balance to a house bank account on a schedule, one-off manual payouts when a merchant asks for money now, and marketplace-style flows where the platform pays sellers out daily. All three are the same instruction shape; only the trigger differs. Whatever triggers it, a payout is always one explicit instruction with one destination, never an implicit sweep that mixes amounts together.

A payout walks a small, explicit state machine:

| State | Meaning | Terminal |
| --- | --- | --- |
| `created` | instruction recorded, funds reserved | no |
| `risk_hold` | waiting for the risk gate to clear | no |
| `processing` | bank transfer submitted to the rail | no |
| `paid` | funds confirmed received at the bank | yes |
| `failed` | transfer gave up after its retries | yes |
| `canceled` | merchant canceled before release | yes |

Transitions are one-way, and every one of them posts entries: the reservation at `created`, the release at `processing`, and the completion entries at `paid` or `failed`. Nothing else moves money for a payout. If a payout's observed state does not line up with a ledger entry pair, that is a bug, and the reconciliation runbook on the Ledger page is where the investigation starts.

## Architecture

Four stages, each with its own failure handling:

1. **Ingestion.** The API request or the automatic schedule creates the payout in `created` and reserves funds with a ledger posting. The reservation makes double funding impossible: a payout can only draw on the merchant's available balance at the moment of creation, and a canceled payout simply releases its reservation.
2. **Risk gate.** Every release decision is scored by the payout-risk-v2.0 model before funds leave the platform. Scores above the release threshold move the payout to `processing`; scores below hold it in `risk_hold` for manual review by the Risk team. The orchestrator never releases around the gate: if scoring is unavailable, releases queue until it recovers.
3. **Execution.** The orchestrator submits the transfer to the banking rail and tracks the rail's asynchronous state. The orchestrator retries failed bank transfers for up to 72 hours before the payout moves to `failed`; after that, a new payout instruction is required. Transient rail errors retry with backoff inside that window, while hard rejections such as a closed account or invalid details fail immediately without consuming the window.
4. **Completion.** On success or final failure the orchestrator posts the completion entries, which surface on `ledger.events`, and the settlement worker carries any resulting settlement legs. Cross-currency payouts request a quote from the FX Rate Service at execution time and stamp the locked rate and the quote id into the payout record, so an audit can trace exactly which quote a payout used.

**Rails.** The orchestrator treats rails as slow, asynchronous and occasionally misleading. A rail can accept a transfer and confirm it hours later, reject it minutes later, or go quiet; the orchestrator's state machine tracks what the rail said, never what it is assumed to have done. That is why a payout can legitimately sit in `processing` for a long while without anyone intervening: the rail's own confirmation clock, not the orchestrator, decides when the wait is over.

**Idempotency.** Payout instructions accept the same `Idempotency-Key` header the rest of the public API uses. A duplicate instruction returns the original payout instead of creating a second one, which is what makes a merchant's retry loop after a timeout safe. The key lives with the payout record for as long as the payout exists, so a retry against an old payout still resolves to that payout rather than to a fresh instruction.

Example payout request:

```json
POST /v2/payouts
{
  "amount": 450000,
  "currency": "EUR",
  "destination": "ba_7c21de90",
  "rail": "sepa_credit_transfer",
  "metadata": { "payout_batch": "2026-06-05-eur" }
}
```

Automatic payouts are configured per merchant account rather than coded per merchant:

```yaml
automatic_payouts:
  merchant_account: acct_5f2b91c8
  currency: EUR
  frequency: daily
  min_amount_minor: 100000
  destination: ba_7c21de90
```

## Dependencies

- [Ledger](ledger.md "{type: depends_on}") -- reservations, releases and completions are all ledger postings, and the payout's view of "available balance" comes from the ledger's materialized balances.
- [FX Rate Service](fx-rate-service.md "{type: depends_on}") -- quotes and locked rates for cross-currency payouts; the orchestrator holds a quote, never a bare rate.
- [Settlement Worker](settlement-worker.md "{type: depends_on}") -- assembles and settles the batch legs that follow a payout release.

One decision governs the API surface:

- [Deprecating the v1 API](../decisions/deprecate-v1-api.md "{type: decided_by}") -- the `/v1` payout endpoints and their semantics; the retirement schedule lives in the decision, not here.

Client-side integration steps, including webhook handling for payout state changes, are covered in the [integrating payouts](../guides/integrating-payouts.md) guide.

## SLOs and capacity

| Indicator | Target | Window |
| --- | --- | --- |
| Payout submission latency | p99 under 350 ms | rolling 1 hour |
| Submission availability | 99.95% | calendar month |
| Release pipeline lag, `created` to `processing` | p95 under 5 minutes | rolling day |
| Automatic payout schedule adherence | 99.9% of schedules fire in their window | calendar month |

Peak days carry roughly 350000 payout instructions across all rails; the Postgres cluster and the rail connection pools are sized from the quarterly capacity review. Same-day rails have cutoff windows, and payouts submitted after a cutoff execute in the next window; the cutoffs themselves are configuration, not code, so a rail changing its hours is a config change and a changelog entry, not a deploy.

Monitoring lives in the payout Grafana folder: submission latency, release pipeline lag, stuck-transfer ages and risk queue depth, each with a Prometheus alert that pages the Payments Core rotation. The error budget follows the platform [SLO definitions](../reference/slo-definitions.md), and budget burn caused by rail-side incidents is annotated as such so reviews do not blame the orchestrator for its vendors.

## Failure modes

| Failure | Detection | Impact | First response |
| --- | --- | --- | --- |
| Bank transfer stuck in `processing` | Stuck-transfer age alert | Merchant sees a delayed payout; funds stay reserved, not lost | Run the stuck transfers runbook; never re-submit the transfer by hand |
| Risk scoring unavailable | Scoring error-rate alert | Releases queue in `risk_hold` instead of bypassing the gate | Wait for scoring to recover; escalate to the Risk team if the queue grows |
| FX quote unavailable | Quote error-rate alert | Cross-currency payouts hold at execution; same-currency payouts are unaffected | Hold; the orchestrator never posts with a stale or guessed rate |
| Ledger posting failure | Posting error alerts | State changes stall until the ledger recovers | Retries with backoff are automatic; engage the ledger on-call if errors persist |
| Duplicate payout instruction | Idempotency conflict counter | None; the duplicate is rejected | Investigate the producer only if conflicts spike |
| Automatic payout schedule missed | Schedule adherence alert | A merchant's scheduled payout fires late or not at all | Check the schedule config and the risk queue before assuming a code fault |
| Rail maintenance window | Vendor status feed | Transfers queue; nothing is lost | Wait out the window; communicate through the vendor escalation playbook |

## Runbooks

- [Payout transfers stuck in processing](../runbooks/payout-stuck-transfers.md) -- the procedure for transfers that sit in `processing` past the expected rail time.

That runbook is the only one that covers this service, and it is written for the Payments Core rotation. It covers the alert that fires on stuck transfers, the diagnosis against rail status, and the decision between waiting and canceling. None of those steps are safe to improvise: a payout that is still in flight at the bank must not be double-submitted, and canceling a transfer the rail later confirms is exactly the reconciliation drift the ledger team does not want to see.

## Ownership

The orchestrator is run by Payments Core on the team's weekly PagerDuty rotation, shared with the other Payments Core services.

The Risk team operates the risk gate itself and reviews held payouts during their business hours; escalation between the two teams follows the platform severity definitions. Rail-side incidents, meaning bank partner outages and rail maintenance windows, are handled with the [vendor escalation](../playbooks/vendor-escalation.md) playbook rather than through engineering escalation. Merchant questions about a delayed payout route to Developer Experience support first; engineering engages when support triage confirms the payout is genuinely stuck rather than simply inside a rail's normal window.
