---
type: Runbook
title: Settlement batch stuck in PENDING
description: "Unsticks a settlement batch that stops advancing through its lifecycle in PENDING."
tags: [settlement, on-call, payments]
status: stable
generated: { by: "northwind-docs/payments-core", at: "2026-05-06" }
---

# Settlement batch stuck in PENDING

Runbook for the Settlement Worker. [Settlement Worker](../services/settlement-worker.md "{type: runbook_for}") advances settlement batches through their lifecycle by consuming ledger events and pricing batches with FX rates. This runbook covers a batch whose state stops moving while it sits in PENDING.

## Symptoms

The settlements dashboard shows batches whose `updated_at` stops changing while the state remains PENDING. The `settlement-worker-batches` consumer group reports zero lag, so the worker believes it is idle even though the batch has not advanced. Merchant dashboards show settlement timers frozen. The morning reconciliation report lists batches older than their cutoff window.

### Expected dwell times

| State | Normal dwell | Stuck after |
| --- | --- | --- |
| PENDING | under 5 minutes | 30 minutes |
| ASSEMBLED | under 15 minutes | 1 hour |
| IN_FLIGHT | depends on the bank rail | 4 hours |
| SETTLED | terminal | never stuck |

This runbook starts when PENDING crosses its stuck threshold. IN_FLIGHT stalls belong to the rail conversation with treasury, not to the worker.

## Impact

A stuck batch delays merchant funds but loses nothing: the batch's postings are already in the ledger and the worker can resume from the event log at any point. The costs are trust and timing. The longer a batch sits, the more merchants call, and the likelier the daily cutoff passes without it, pushing settlement to the next cycle. Recreating or deleting the batch to unstick it is the one move that can produce duplicate settlements, which is why it is not on the menu here.

## Diagnosis

Establish where the batch actually is before changing anything: the state machine, the worker's logs, or its upstream inputs.

```bash
# The batch record and its state history
nwp settlement batch get bat_20260506_0042 --history

# Worker health and log lines that mention the batch
kubectl -n payments get pods -l app=settlement-worker
kubectl -n payments logs deploy/settlement-worker --since=1h | grep bat_20260506_0042

# Are the inputs flowing? The worker consumes ledger events and FX rates.
kubectl -n platform exec deploy/kafka-exporter -- kafka-consumer-groups.sh \
  --describe --group settlement-worker-batches
nwp fx rates status --pair USD/EUR
```

Three failure shapes cover nearly every stuck batch.

Missing FX rates. The worker refuses to price a multi-currency batch when the rate feed is stale, and it will wait indefinitely rather than price badly. Check the FX Rate Service status output and its dashboard before touching anything else.

A poison event. One malformed ledger event on the batch's partition stops the consumer. The log line to find is `unmarshal failed` followed by the partition and offset; write both down before mitigating.

A lost lease. Each batch is leased to one worker at a time. If the lease holder died mid-advance, the batch waits for the lease to expire before another worker may pick it up.

## Mitigation

The fix depends on the failure shape, but every replay path shares one precondition. Pause the settlement-scheduler before any replay; a running scheduler re-enqueues the batch.

```bash
# 1. Stop the scheduler so it cannot interfere with the replay
kubectl -n payments scale deploy/settlement-scheduler --replicas=0

# 2. Skip the poison event, only after reading its log line
nwp settlement events skip --batch bat_20260506_0042 --offset 148 --reason "unmarshal failed"

# 3. Drive the batch through its next transition
nwp settlement batch advance bat_20260506_0042

# 4. Bring the scheduler back once the batch has left PENDING
kubectl -n payments scale deploy/settlement-scheduler --replicas=1
```

For a stale rate feed, do not advance the batch manually; restore the feed and let the worker price it. For a lost lease, wait for expiry rather than forcing the lease - forcing one mid-advance is how a batch ends up half-transitioned. If the poison event turns out to be a schema change a producer shipped outside change management, page the owning team through their change ticket instead of editing the event by hand.

## Recovery

Confirm the batch reaches SETTLED, or reaches IN_FLIGHT with the rail's acknowledgment attached. Watch the next scheduler cycle end to end: a replayed batch must produce exactly one batch for the cutoff, and the reconciliation report for the affected date must show one set of postings per batch. If a duplicate batch did appear, do not delete it - link it to the original, freeze both, and escalate to the ledger tech lead. Post the outcome in #payments-oncall with the batch id, the failure shape and the fix, so the next stuck batch is faster to work.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| PENDING over 30 minutes with a clear failure shape | Payments Core on-call | #payments-oncall |
| Duplicate batch after a replay | Ledger tech lead | #ledger-alerts |
| Rate feed stale over an hour | Platform on-call | #platform-oncall |
| Rail rejects the batch outright | Treasury operations | #treasury-ops |

## Related

- [Settlement Worker](../services/settlement-worker.md) - the batch lifecycle and its input dependencies.
- [Settlement Scheduler](../services/settlement-scheduler.md) - what enqueues batches and on what cycle.
- [Settlement Batch](../reference/settlement-batch.md) - the states and fields of a batch record.
- [Payout transfers stuck in processing](../runbooks/payout-stuck-transfers.md) - the payout-side sibling runbook.
- [Adopting Kafka for event delivery](../decisions/adopt-kafka-for-events.md) - the consumer group conventions the worker follows.
