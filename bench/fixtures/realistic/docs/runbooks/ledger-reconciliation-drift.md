---
type: Runbook
title: Ledger reconciliation drift
description: "Investigates and repairs disagreement between ledger balances and every copy derived from them."
tags: [ledger, reconciliation, on-call]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-03-09" }
---

# Ledger reconciliation drift

Runbook for the Ledger. [Ledger](../services/ledger.md "{type: runbook_for}") keeps the double-entry balances that payouts, settlement and every merchant dashboard ultimately rest on. This runbook covers drift: any balance derived outside the ledger disagreeing with the ledger's own view of the same account.

## Symptoms

The nightly reconciliation job posts a nonzero drift count to #ledger-alerts. The warehouse copy of balances fed by the data pipeline diverges from the operational read model during the day. A merchant's dashboard balance disagrees with the balance the API returns for the same account. Downstream, the payout orchestrator refuses transfers when its pre-flight balance check reads a different number than the ledger does.

## Impact

Drift does not move money. Until reconciled, every copy that disagrees with the balances table is simply wrong, and the danger is operational: a payout sized against a stale balance can overdraw an account, and finance reporting built on the warehouse understates or overstates position until the job reruns. Treat drift above the investigation threshold on any account as a same-day incident for that account.

### Drift severity

| Drift on an account | Classification | Action |
| --- | --- | --- |
| Zero | Nominal | None |
| Under 1 cent | Rounding residue | Auto-requeued into the next run |
| 1 cent to 10 dollars | Investigate | Ticket, batched within the week |
| Above 10 dollars | Page | Payments Core on-call, this runbook |

## Diagnosis

The reconciliation compares three views of each account: the operational read model, the warehouse copy, and the postings themselves. The ledger_balances table is the source of truth for balances. Everything else - warehouse extracts, dashboard caches, API projections - is a copy, and a copy that disagrees with it is either stale or the postings underneath it are incomplete.

```bash
# Result of the last run and the accounts it flagged
nwp ledger reconcile status --date 2026-03-09

# One disagreeing account, with the inputs the job used
nwp ledger reconcile account acct_8c22 --verbose

# Recompute the balance the balances table should hold for this account.
# A mismatch here means a posting never landed; a match means the drift
# lives only in derived copies.
kubectl -n payments exec deploy/pg-ledger -- psql -d ledger -c "
SELECT sum(CASE WHEN entry_side = 'debit' THEN amount_minor ELSE -amount_minor END)
       AS balance_minor
FROM ledger_postings
WHERE account_id = 'acct_8c22';"

# One-sided entries: a posting whose counterparty leg never landed. The usual
# cause is a writer that crashed between the two legs of a transfer.
kubectl -n payments exec deploy/pg-ledger -- psql -d ledger -c "
SELECT a.posting_id, a.account_id, a.entry_side, a.amount_minor, a.created_by
FROM ledger_postings a
LEFT JOIN ledger_postings b
       ON b.transfer_id = a.transfer_id
      AND b.posting_id <> a.posting_id
WHERE a.posted_at > now() - interval '1 day'
  AND b.posting_id IS NULL;"
```

Before blaming the postings, rule out the cheap explanations. If only the warehouse copy drifted, check the pipeline's lag panel first: a warehouse that is simply behind looks exactly like drift, and it will agree once it catches up. If an API projection drifted, look for a projection consumer that paused on the ledger events topic during the window the drift appeared, and check whether a failover happened near that window.

## Mitigation

Never patch a balance by hand. Two legitimate moves, chosen by what the diagnosis found.

Replay the missing postings. If a producer wrote one leg of a transfer, rerun that producer step for the transfer id; the ledger applies postings idempotently, so a rerun lands exactly the missing leg and nothing else.

Rebuild the derived copy. If the ledger agrees with itself and only a projection or the warehouse drifted, rebuild that copy from the ledger events stream instead of patching rows.

```bash
# Pause the drifting projection consumer, rebuild from events, resume
kubectl -n payments scale deploy/ledger-projection --replicas=0
nwp ledger projection rebuild --topic ledger.events --since 2026-03-08T00:00:00Z
kubectl -n payments scale deploy/ledger-projection --replicas=2
```

A genuine one-sided posting that no producer can replay becomes a corrective entry, and corrective entries are reviewable transactions: open a ticket per the change management playbook and let the ledger tech lead approve the compensating posting. Finance wants the audit trail more than it wants speed.

## Recovery

Rerun reconciliation for the affected accounts and confirm zero drift. Confirm the warehouse copy agrees once the pipeline catches up, then tell finance in #ledger-alerts which accounts moved, what the cause class was, and whether any reporting was wrong in the interim. Confirm the payout orchestrator's pre-flight checks pass again before calling the incident closed, and link the incident id from the reconciliation report so the trail is walkable later.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Drift above 10 dollars on any account | Payments Core on-call | #payments-oncall |
| Drift discovered after a regional failover | Duty lead, before payouts resume | #payments-oncall |
| Warehouse-only drift with pipeline lag | Platform on-call | #platform-oncall |
| Same cause class recurring weekly | Ledger tech lead | #ledger-alerts |

## Related

- [Ledger](../services/ledger.md) - the posting model, SLOs and the standby arrangement.
- [Ledger failover to the secondary region](../runbooks/ledger-failover.md) - when drift follows a failover, start there.
- [Data Pipeline](../services/data-pipeline.md) - when only the warehouse copy drifted.
- [Event-sourcing the ledger](../decisions/ledger-event-sourcing.md) - why balances are derived from the event stream.
- [Change management](../playbooks/change-management.md) - the approval path for corrective entries.
