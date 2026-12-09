---
type: Runbook
title: Dead-letter queue growth
description: "Replays and resolves dead-lettered webhook events before they age out."
tags: [webhooks, dlq, on-call]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-05-12" }
---

# Dead-letter queue growth

Runbook for the Webhook Dispatcher. [Webhook Dispatcher](../services/webhook-dispatcher.md "{type: runbook_for}") moves events it cannot deliver into a dead-letter queue once the endpoint's delivery policy is exhausted. This runbook covers the dead-letter queue growing, or holding events a merchant still needs.

## Symptoms

The DLQ depth panel leaves its nominal band. The hourly DLQ digest lists the same endpoints day after day, which means a chronic endpoint failure nobody has owned. A merchant reports that notifications stopped entirely - a subscription gone silent is the classic presentation of everything for one endpoint landing in the DLQ.

## Impact

Dead-lettered events are not delivered and do not retry on their own. They wait in the DLQ for the retention window listed on the dispatcher page, and deletion after that is permanent, so both the response time and the replay order matter. Merchants acting on stale state are the real cost: a merchant that never learns of a refunded payment will answer its own customers incorrectly.

### DLQ depth bands

| Depth | Reading | Response |
| --- | --- | --- |
| Under 500 | Nominal churn | Watch the digest |
| 500 to 5000 | One or more endpoints failing | Endpoint triage in this runbook |
| Above 5000 | Systemic: a signer change, an endpoint migration | Page the Platform on-call |

## Diagnosis

Ask what the dispatcher saw, not what the merchant assumes.

```bash
# What is in the DLQ, worst endpoints first
nwp webhook dlq list --top 20

# One event's full failure history; the outcome codes tell the story
nwp webhook dlq inspect evt_7d20aa

# Can the dispatcher reach the endpoint right now?
nwp webhook endpoints check ep_9f31c2
```

The outcome codes decode like this. `connect_failed`: DNS or TLS trouble at the merchant edge. `timeout`: the endpoint accepted the connection but missed the response budget documented on the dispatcher page. `signature_mismatch`: the merchant rotated or regenerated their signing secret without following the signature decision's rotation steps. `non_2xx`: the endpoint answered but rejected the delivery, and the status it returned sits in the attempt history.

## Mitigation

Fix the endpoint first, replay second. Replaying into an endpoint that is still broken burns a merchant's goodwill twice and refills the DLQ.

```bash
# Bulk replay for one endpoint, oldest first, once the merchant confirms health
nwp webhook dlq replay --endpoint ep_9f31c2 --from 2026-05-11T00:00:00Z

# Push a single high-value event ahead of the queue
nwp webhook dlq replay --event evt_7d20aa --priority high
```

For a signature mismatch, the fix is a coordinated secret rotation with the merchant following the HMAC signature decision; replay only after a live delivery verifies clean. Merchants can also rebuild a broken subscription themselves with the webhook subscriptions guide, which is usually faster than a support round trip.

## Recovery

After a bulk replay, watch the delivery success rate and the DLQ insert rate for one digest cycle. Depth should return under the nominal band, and the digest should stop repeating the same endpoints. If the oldest events are close to their deletion age, replay those first and tell the merchant plainly what was and was not recoverable. Record which endpoints chronically produce dead letters; a pattern across months is an integration problem worth a guide, not a runbook page per incident.

## Escalation

| Situation | Escalate to | Channel |
| --- | --- | --- |
| Depth above 5000 and climbing | Platform staff engineer | #platform-oncall |
| Suspected signer regression after a deploy | Platform on-call plus the deploy owner | #platform-deploys |
| Contractual delivery breach raised | Support duty manager | #support-escalations |

## Related

- [Webhook delivery backlog](../runbooks/webhook-backlog.md) - the stage before this one, while events are still being attempted.
- [Handling webhook failures](../guides/handling-webhook-failures.md) - the merchant-facing guide to share in tickets.
- [Webhook Dispatcher](../services/webhook-dispatcher.md) - delivery policy, the retry schedule and the DLQ retention window.
- [HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md) - the signing scheme and its rotation steps.
