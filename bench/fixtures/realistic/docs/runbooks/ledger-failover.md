---
type: Runbook
title: Ledger failover to the secondary region
description: "Promotes the ledger standby when the primary region can no longer serve postings."
tags: [ledger, failover, on-call]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-02-17" }
---

# Ledger failover to the secondary region

Runbook for the Ledger. [Ledger](../services/ledger.md "{type: runbook_for}") runs as a primary in the home region with an asynchronously replicated standby in the standby region named on the Ledger service page. This runbook covers promoting that standby when the primary region degrades.

## Symptoms

The region health board marks the home region impaired, or the ledger primary's health probes fail on every replica at once. Ledger writes time out and the gateway starts failing postings within seconds. The promotion readiness alert pages the Payments Core on-call directly; it is a signal for a human decision, never an automatic promotion.

## Impact

This is a money-path procedure and the highest-calm one in the runbook set. Until the standby is promoted, postings queue at the gateway, and settlement, payouts and reconciliation all stall behind them. Failover is deliberately manual: promoting during a replication lag spike could fork the balance history, which is the one outcome worse than the outage itself. Because replication is asynchronous, the promoted standby starts from the last durable event, and the writes the primary acknowledged in its final moments are the known recovery problem after promotion.

### Promotion decision criteria

| Condition | Evidence | Decision |
| --- | --- | --- |
| Home region impaired, confirmed by infrastructure | Region status board | Promote |
| Replication lag inside the RPO budget | Replication monitor panel | Promote |
| Lag beyond the RPO budget, primary unreachable | Duty lead assessment | Promote with data-loss sign-off |
| Primary reachable and healthy | Any health panel | Do not promote; false page |

## Diagnosis

Confirm the failure is regional before touching the ledger. A partial network partition or a single availability zone event has cheaper mitigations than a promotion.

```bash
# Primary health from the ops plane, not from inside the region
nwp ledger health --region primary

# Replication status: lag, last applied event, standby reachability
nwp ledger replication status

# Are postings failing at the gateway, or is the ledger alone?
nwp gateway posting errors --window 10m
```

Three questions decide the path. Is the primary genuinely impaired, judged against the criteria table above? How far behind is the standby - the lag field in the replication status output is the number the promotion decision trades against? And is traffic still arriving: pause the producers first, so the promoted ledger starts from a quiet point rather than a moving one.

## Mitigation

Run the promotion from the ops plane with the duty lead on the call.

```bash
# 1. Pause producers so the promoted standby starts from a quiet point
nwp gateway postings pause --reason "ledger failover, INC-2431"
kubectl -n payments scale deploy/settlement-worker --replicas=0

# 2. Confirm the standby has applied every durable event
nwp ledger replication wait --until applied

# 3. Promote. This is the point of no return for the old primary.
nwp ledger failover promote --confirm INC-2431

# 4. Health-check the promoted ledger before releasing any producer
nwp ledger health --region standby --expect-primary
```

Release producers in order: gateway postings first, then the settlement worker once the first postings land and the posting SLO panel settles. The promoted ledger serves every read and write but starts with cold caches, so latency runs hot for the first minutes; say so on the incident channel before anyone "fixes" it with a restart.

## Recovery

Run reconciliation for the affected accounts immediately after promotion; the drift runbook is the tool, and the asynchronous gap makes it mandatory rather than optional. Transfers the primary acknowledged but never replicated are recovered by replaying from the gateway's posting journal, which the gateway team owns; agree ownership on the incident call, not in the channel afterwards. Open the incident review the same day. Failback is a separate, planned change with its own replication wait - never fail back during business hours "to be tidy".

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Any promotion decision, no exceptions | Payments Core duty lead plus engineering director | #payments-oncall |
| Data-loss sign-off required | Head of Payments Engineering | Phone first, then #payments-oncall |
| Producers will not resume cleanly | Payments Core on-call (gateway owner) | #payments-oncall |
| Warehouse or reporting confused by the promotion | Data platform on-call | #data-platform |

## Related

- [Ledger](../services/ledger.md) - architecture, replication behavior and the standby region facts.
- [Multi-region standby](../decisions/multi-region-standby.md) - the decision that introduced the standby arrangement.
- [Ledger reconciliation drift](../runbooks/ledger-reconciliation-drift.md) - mandatory after every promotion.
- [Incident review](../playbooks/incident-review.md) - the review this incident owes.
