---
type: Runbook
title: Webhook delivery backlog
description: "Drains a Webhook Dispatcher delivery backlog before merchant endpoints fall permanently behind."
tags: [webhooks, delivery, on-call]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-04-14" }
---

# Webhook delivery backlog

Runbook for the Webhook Dispatcher. [Webhook Dispatcher](../services/webhook-dispatcher.md "{type: runbook_for}") consumes the `webhooks.outbox` topic and delivers signed events to merchant endpoints over HTTPS. This runbook covers the case where events queue faster than the dispatcher can drain them, so merchants fall behind on the notifications their integrations depend on.

## Symptoms

The Grafana panel "Webhook delivery depth" climbs steadily instead of oscillating around zero. Merchant support tickets arrive asking why `payment_intent.succeeded` notifications are minutes or hours late. The dispatcher's consumer group `webhook-dispatcher-delivery` shows growing lag on the outbox topic. The backlog alert pages on-call at 7500 pending events.

Softer signals that usually precede the page: delivery success rate trending down across half an hour, retry attempts rising as a share of all attempts, and delivery duration climbing on endpoints that normally answer in well under a second.

### Alert thresholds

| Signal | Nominal | Elevated | Page |
| --- | --- | --- | --- |
| Pending events | under 1000 | 1000 to 7499 | 7500 and above |
| Delivery success rate (5 min window) | above 98% | 95% to 98% | below 90% |
| Consumer lag (messages) | under 500 | 500 to 5000 | above 20000 |
| Dead-letter inserts per hour | under 50 | 50 to 250 | above 1000 |

The pending-events row is the page this runbook is written for; the other rows share the same diagnosis path and usually recover together.

## Impact

Merchants receive events late or, at the far end, not at all if their own processing depends on timeliness. Nothing is lost while events sit in the outbox: delivery is at-least-once, every event is retried on the schedule the dispatcher page describes, and payloads are byte-identical whether it is the first attempt or the fifth. Merchants verifying signatures see no difference in the events themselves; only the timing changes. A long backlog pushes some merchants to poll the API instead, which shows up later as extra read traffic on the gateway.

## Diagnosis

Work top down: confirm the backlog is real, find the bottleneck, then decide between endpoint-side and dispatcher-side mitigation.

```bash
# Depth and age of the backlog, from an ops host with the platform role
nwp webhook pending --summary

# Which endpoints fail most, and how
nwp webhook failures --top 10 --window 1h

# Dispatcher health and recent restarts
kubectl -n platform get pods -l app=webhook-dispatcher
kubectl -n platform logs deploy/webhook-dispatcher --since=30m | grep -E 'deliver|timeout'

# Is the dispatcher keeping up with the outbox topic?
kubectl -n platform exec deploy/kafka-exporter -- kafka-consumer-groups.sh \
  --describe --group webhook-dispatcher-delivery

# Delivery attempts per endpoint over the last hour. Subscription state lives
# in DynamoDB; the attempt log is mirrored to the ops Postgres for this query.
kubectl -n platform exec deploy/pg-ops -- psql -d ops -c "
SELECT endpoint_host,
       count(*) AS attempts,
       count(*) FILTER (WHERE outcome = 'failed') AS failures,
       round(avg(duration_ms)) AS avg_ms
FROM ops.webhook_delivery_attempts
WHERE attempted_at > now() - interval '1 hour'
GROUP BY 1
ORDER BY failures DESC
LIMIT 10;"
```

The most common cause is a small number of slow merchant endpoints. An endpoint that times out on every attempt still occupies a delivery slot while it waits, and enough stalled slots pull the drain rate below the arrival rate. Check the top-failures list first: if one or two endpoints dominate, this is an endpoint-side stall. If failures are spread evenly and pending depth rises while dispatcher CPU sits low, suspect capacity or a dependency instead.

Cross-check three numbers before acting: the arrival rate onto the outbox, the drain rate out of it, and the share of attempts going to retry. A backlog with flat arrival and falling drain means the dispatcher or its endpoints. A backlog with rising arrival and a healthy drain means a producer upstream is bursting, and the fix belongs to the producer's team, not this one.

## Mitigation

Two levers, in order: shed the endpoints that cannot keep up, then widen the drain.

```bash
# Pause deliveries to a misbehaving endpoint (its events keep queuing safely)
nwp webhook endpoints suspend ep_9f31c2 --reason "timing out on every attempt, INC-2419"

# Raise delivery concurrency for the healthy fleet (config service flag)
nwp flags set webhook_delivery_concurrency 64 --reason "backlog drain, INC-2419"

# Scale the dispatcher out; new pods join the consumer group within a minute
kubectl -n platform scale deploy/webhook-dispatcher --replicas=12
```

Suspending an endpoint moves its events toward the dead-letter path on the policy the dispatcher page documents, so use it only when the endpoint is truly down. The notification service emails the merchant when a suspension starts, and support should know before you pull that trigger. If the cause is a bad dispatcher deploy rather than endpoint behavior, roll back instead of scaling; the deploy checklist has the exact steps, and a rollback is faster than any tuning.

## Recovery

The backlog drains at a rate set by healthy endpoints' response times, so expect hours rather than minutes after a large stall. Watch the pending-events panel flatten and then fall. Do not restart pods to "clear" the queue: events live in the outbox topic, and a restart only adds churn. Once depth is back inside the elevated band, restore suspended endpoints one at a time and return the concurrency flag to its default. If events accumulated long enough to reach the dead-letter queue, hand the endpoint list to support and continue in the dead-letter runbook for replay.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Backlog still growing after both levers | Platform staff engineer | #platform-oncall |
| Suspected Kafka broker or partition fault | Infrastructure on-call | #infra-oncall |
| Merchant raising a contractual delivery breach | Support duty manager | #support-escalations |
| Signature verification failing fleet-wide | Security on-call | #security-oncall |

The Platform on-call owns this runbook end to end. Pull in the Payments Core on-call only when the arrival burst originates in the gateway or the ledger, which the arrival-rate check in Diagnosis will show.

## Related

- [Webhook Dispatcher](../services/webhook-dispatcher.md) - delivery policy, retry schedule, signature scheme and the dead-letter retention window.
- [Dead-letter queue growth](../runbooks/webhook-dispatcher-dlq.md) - the next stage, when events exhaust delivery entirely.
- [Handling webhook failures](../guides/handling-webhook-failures.md) - the merchant-facing explanation to link in support replies.
- [HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md) - the signing scheme, for the mass verification failure case.
