---
type: Runbook
title: Payout transfers stuck in processing
description: "Moves payout transfers stuck in processing to a terminal state without double-paying."
tags: [payouts, on-call, payments]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-04-07" }
---

# Payout transfers stuck in processing

Runbook for the Payout Orchestrator. [Payout Orchestrator](../services/payout-orchestrator.md "{type: runbook_for}") sends approved payouts to bank rails and journals every transfer until it reaches a terminal state. This runbook covers transfers sitting in `processing` past their expected dwell time.

## Symptoms

The stuck-transfer alert pages at 300 stuck transfers. Below that threshold the queue is worked as a ticket backlog during business hours rather than as an incident. Individual merchants complain about payouts that have shown "processing" for hours. The rail acknowledgment panel lags its usual minutes-between-send-and-ack rhythm.

### Dwell and stuck thresholds by rail

| Rail | Normal dwell | Stuck after | Usual cause |
| --- | --- | --- | --- |
| Domestic ACH-style rail | minutes | 30 minutes | Acknowledgment delay |
| Cross-border wire rail | up to 2 hours | 4 hours | FX pricing unavailable |
| Instant rail | seconds | 5 minutes | Rail outage suspect |

## Impact

Money is not lost while a transfer sits in `processing`: funds are committed in the ledger, and the rail will eventually accept or reject the transfer. The cost is merchant trust, because payouts are the moment Northwind is most visible in a merchant's bank statement. The dangerous outcome is not the wait but the shortcut: a transfer completed without a rail acknowledgment can double-pay a merchant, which is why force actions live behind evidence and the duty lead.

## Diagnosis

Start from the transfer's journal; every orchestrator step is recorded.

```bash
# One transfer's lifecycle so far
nwp payout transfer get trf_55821 --events

# The stuck fleet grouped by failure signature
nwp payout transfers list --stuck --group signature

# Rail-side view: what was sent versus what has been acknowledged
nwp payout rails status

# Stuck transfers by rail and step, from the orchestrator's database
kubectl -n payments exec deploy/pg-payouts -- psql -d payouts -c "
SELECT rail, current_step, count(*) AS stuck, min(updated_at) AS oldest
FROM payouts.transfers
WHERE state = 'processing'
  AND updated_at < now() - interval '30 minutes'
GROUP BY 1, 2
ORDER BY stuck DESC;"
```

Three shapes cover most pages. Rail acknowledgments delayed: the transfers are fine, the rail is slow, and patience is the treatment. FX pricing unavailable: cross-border transfers cannot be priced, so check the FX Rate Service before anything else; a stale rate feed looks exactly like a rail problem until you look. A step worker that lost its lease: the transfer waits for lease expiry, exactly as settlement batches do, and requeueing early is safe only after confirming no worker still holds it.

## Mitigation

The orchestrator retries on its own within the retry window documented on the Payout Orchestrator page. Manual force actions are the exception, and each needs evidence attached.

```bash
# Re-drive a transfer whose worker lost its lease
nwp payout transfer requeue trf_55821 --reason "lease lost, no holder"

# Force-fail a transfer the rail explicitly rejected; the payout returns
# to the merchant's ledger balance as a compensating entry
nwp payout transfer force-fail trf_55821 --evidence "rail_reject_88231"
```

There is no force-success. A transfer completes on a rail acknowledgment or a force-fail with evidence, and nothing else; any other completion path is how double-pays happen. If the rail is degraded fleet-wide, stop per-transfer work and escalate to treasury operations, so the rail conversation happens once and with one voice.

## Recovery

After a bulk requeue, watch the stuck count fall back through the alert thresholds in reverse and confirm the page clears on its own. Verify every force-failed transfer produced exactly one compensating ledger entry and that the merchant's balance reflects the returned funds; the ledger reconciliation is the checker, not your eyes. Send merchants the explanation from the payouts integration guide rather than ad hoc wording; support keeps a saved reply for exactly this.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Stuck transfers above 300 and climbing | Payments Core on-call | #payments-oncall |
| Rail outage suspected | Duty lead plus treasury operations | #treasury-ops |
| Cross-border pricing unavailable | Platform on-call (FX service owner) | #platform-oncall |
| Suspected double-pay | Head of Payments Engineering | Phone first, then #payments-oncall |

## Related

- [Payout Orchestrator](../services/payout-orchestrator.md) - the transfer lifecycle, retry behavior and the payout risk model.
- [Settlement batch stuck in PENDING](../runbooks/settlement-batch-stuck.md) - the settlement-side sibling runbook.
- [FX Rate Service](../services/fx-rate-service.md) - pricing availability for cross-border transfers.
- [Integrating payouts](../guides/integrating-payouts.md) - merchant-facing behavior to quote in replies.
