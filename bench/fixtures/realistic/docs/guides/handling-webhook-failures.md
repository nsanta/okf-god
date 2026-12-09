---
type: Guide
title: Handling webhook failures
description: "How to diagnose, replay, and recover from failed and dead-lettered webhook deliveries."
tags: [webhooks, reliability, api]
status: stable
generated: { by: "northwind-docs/devex", at: "2026-04-14" }
---

# Handling webhook failures

Webhook deliveries fail for ordinary reasons: an endpoint was mid-deploy, a
certificate expired, a bug returned 500s during a traffic spike. This guide
explains how the [Webhook Dispatcher](../services/webhook-dispatcher.md "{type: explains}")
treats a failed attempt, how to find and replay the affected events, and when a
growing queue of pending deliveries stops being noise and becomes an incident.

## Before you start

- An API token with the `webhooks:read` and `webhooks:write` scopes.
- The signing secret of the affected endpoint, stored when the subscription was created.
- Access to the receiver's own logs. Most root causes live on the receiving side, not on ours.

## How delivery works

The dispatcher posts each event to the endpoint URL configured on the
subscription, with a JSON body and an HMAC signature header. An attempt
succeeds when the endpoint answers with a 2xx status while the dispatcher is
still waiting. Anything else - a connection error, a slow response, a non-2xx
status - marks the attempt as failed and schedules redelivery.

### What one attempt looks like

Each POST is one attempt. A response that arrives after the dispatcher has
stopped waiting does not change the outcome: the attempt stays failed and the
late response is discarded. This is why receivers acknowledge first and do the
expensive work after answering.

### Failure causes and what to do about them

| Attempt result | Typical cause | Dispatcher behavior | What you do |
| --- | --- | --- | --- |
| Connection refused or DNS failure | Endpoint down, DNS misconfigured | Retries on its own schedule | Fix the endpoint; redelivery catches up, or replay manually |
| TLS handshake failure | Expired or misconfigured certificate | Retries | Renew the certificate, then replay the affected events |
| Slow response | Handler does heavy work before answering | Retries | Acknowledge immediately, process asynchronously |
| 4xx response | Wrong route, receiver bug, rejected payload | Retries, but a steady 4xx stream usually means a broken subscription | Fix routing or re-create the subscription |
| 5xx response | Receiver error during a deploy or an incident | Retries | Resolve the receiver incident; replay what is left over |

A signature mismatch is a receiver-side verdict, not a dispatcher-side one: the
receiver rejects an authentic delivery because verification failed. Check the
signing secret first, and confirm your verifier reads the raw body; the scheme
and a verification snippet are in
[HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md).

## Diagnosing a failed delivery

Work through the attempts of the affected event in order:

1. List the delivery attempts and read the failure reason of the most recent one.
2. Match the attempt timestamps against your deploy log, certificate renewals, and autoscaling events. Most failures line up with one of them.
3. Reproduce locally. Fetch the event payload, recompute the signature, and POST it to a staging copy of the endpoint.

### Reading an attempt record

```json
{
  "id": "wha_3Fj9QzXb2K",
  "event_id": "whe_8LdRnT4vQm",
  "url": "https://payments.example.com/hooks/northwind",
  "attempt": 4,
  "response_status": 503,
  "failure_reason": "endpoint_returned_5xx",
  "created_at": "2026-04-11T09:42:31Z"
}
```

The `attempt` field counts delivery attempts for this event, not pending
events. `failure_reason` is the dispatcher's own classification of why the
attempt did not succeed, and it is the fastest way to tell a receiver problem
apart from a routing problem.

## Retrying deliveries

Redelivery is automatic. After a failed attempt the dispatcher schedules the
next one with exponential backoff, so a brief outage is usually invisible to
you: the event simply arrives again once your endpoint recovers. Retries run
for a bounded window (see the dispatcher page). When the window closes, the
dispatcher moves the event to the dead-letter queue and stops scheduling
attempts on its own.

For a targeted re-send, replay the event. A replay creates a new attempt
against the current endpoint URL immediately, without waiting for anything:

```bash
curl -X POST https://api.northwindpayments.example/v2/webhook_events/whe_8LdRnT4vQm/replay \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

Replays count against your API budget like any other call; if you are
replaying in bulk after a long outage, pace the loop and see
[Errors and retries](./errors-and-retries.md).

## When deliveries pile up

A handful of failed attempts is normal. A queue of pending events that keeps
growing means the endpoint is down or chronically slow, and no amount of
backoff will hide it. If pending counts climb over minutes instead of
shrinking, treat it as an incident and follow
[Webhook delivery backlog](../runbooks/webhook-backlog.md), which walks
through impact, diagnosis, and mitigation in the order on-call should do them.

## Dead-lettered events

Events that leave the bounded retry window are dead-lettered per subscription.
They are kept for the retention period documented on the dispatcher page; the
operational side of a growing dead-letter queue is covered in
[Dead-letter queue growth](../runbooks/webhook-dispatcher-dlq.md). Replaying a
dead-lettered event re-enqueues it immediately, which is the intended recovery
after a long outage: replay the oldest events first, confirm the endpoint is
keeping up, and then work through the rest rather than dumping the whole
backlog at once.

## Limits and retention

- A subscription is disabled automatically after its endpoint keeps failing for a long stretch; Northwind emails the contact on record. Re-create the subscription, store the new signing secret, and update your verifier.
- Changing an endpoint URL issues a new signing secret; plan the verifier update in the same deploy as the URL change.
- Event payloads and attempt history are stored by the dispatcher; how long each is kept is documented on the dispatcher page, not here.

## History

- 2026-04: added the attempt-record example and the dead-letter replay steps.
- 2026-01: rewrote "When deliveries pile up" to point at the backlog runbook.
