---
type: Service
title: Webhook Dispatcher
description: "Delivers signed webhook events to merchant endpoints with bounded retries, a dead-letter queue and merchant-managed subscriptions."
tags: [webhooks, events, api, platform]
status: stable
generated: { by: "northwind-docs/platform", at: "2026-06-03" }
---

# Webhook Dispatcher

## Overview

The Webhook Dispatcher pushes platform events to merchant endpoints: payment state changes, payout state changes, settlement notices and dispute events. Merchants register subscription endpoints, the dispatcher signs every delivery, and merchants verify the signature before trusting the payload. Delivery is best-effort by design: the dispatcher retries hard for a bounded window and then parks the event in a dead-letter queue rather than retrying forever, so a permanently broken endpoint can never stall the platform's event pipeline.

The dispatcher is a Platform service, written in TypeScript. Subscription state, meaning endpoint URLs, signing secrets, enabled flags and per-event-type filters, lives in DynamoDB and replicates across the regions the dispatcher runs in. The dispatcher consumes the `webhooks.outbox` Kafka topic with the consumer group `webhook-dispatcher-delivery` and runs a pool of delivery workers that make the HTTP calls.

Merchants manage subscriptions through the public API:

| Endpoint | Purpose | Notes |
| --- | --- | --- |
| `POST /v2/webhook_endpoints` | Register a subscription | One URL, many event types |
| `GET /v2/webhook_endpoints` | List subscriptions | Includes signing secret metadata |
| `POST /v2/webhook_endpoints/{id}/test` | Send a signed test event | Uses the live signing secret |
| `DELETE /v2/webhook_endpoints/{id}` | Disable a subscription | Events stop immediately |

## Architecture

Events reach the outbox from the platform's producers: ledger postings and authorization events are where most deliveries originate, and the dispatcher's payload shapes mirror those entry events. From there the pipeline is linear:

1. Producers write events they want delivered to `webhooks.outbox`.
2. Delivery workers match each event against the active subscriptions in DynamoDB, filtered by event type.
3. Each matched subscription produces a delivery attempt: sign the payload, POST it to the endpoint, classify the response.
4. Failed attempts enter the retry schedule; exhausted attempts enter the dead-letter queue.

The service runs primary in `us-east-1`. The dispatcher's standby deployment is in us-west-2 and takes traffic automatically when the primary region degrades. Because subscription state replicates to both regions, the failover needs no state promotion and no operator action; the runbook verification is about signature clocks and key caches, not data.

A delivery carries the event payload and a signature header the merchant verifies:

```http
POST /northwind/webhooks HTTP/1.1
Northwind-Signature: t=1780651882,v1=5f8a3c91d2e7b6a4f0c1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7
Content-Type: application/json

{
  "id": "evt_2b91ce04",
  "type": "payment.succeeded",
  "created": "2026-06-05T09:31:22Z",
  "data": { "payment_id": "pay_3f8a21de", "amount": 12950, "currency": "USD" }
}
```

The signature scheme is the one the signature decision defines: an HMAC over the timestamp and the raw body, verifiable with the subscription's signing secret. Merchant-side verification looks like this:

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifySignature(
  rawBody: string,
  header: string,
  secret: string
): boolean {
  const parts = new Map(
    header.split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k, v] as const;
    })
  );
  const expected = createHmac("sha256", secret)
    .update(`${parts.get("t")}.${rawBody}`)
    .digest("hex");
  return timingSafeEqual(Buffer.from(expected), Buffer.from(parts.get("v1")!));
}
```

## Dependencies

- [Ledger](ledger.md "{type: depends_on}") -- most delivered events describe ledger postings: payment, payout and settlement state changes all surface as entry events whose shapes the dispatcher mirrors.
- [Config Service](config-service.md "{type: depends_on}") -- default retry policies, signing key rotation windows and per-environment feature flags.

One decision governs the delivery contract:

- [HMAC webhook signatures](../decisions/webhook-signature-scheme-hmac.md "{type: decided_by}") -- the signature scheme, header format and key rotation expectations that every delivery follows.

## Delivery and retries

The first attempt fires as soon as the event is matched to a subscription. An attempt counts as failed when the endpoint returns anything outside 2xx, when the TLS handshake fails, or when the endpoint does not respond within the timeout documented in the creating webhook subscriptions guide. Failed attempts enter the retry schedule: the first retry waits the initial backoff, each subsequent retry doubles the previous delay, and the delay caps at one hour between attempts. Retries continue for up to 24 hours with exponential backoff starting at 30 seconds. Once the schedule is exhausted, the event is dead-lettered; it is never dropped silently, and merchants can see exhausted events for each of their subscriptions.

| Stage | Delay |
| --- | --- |
| First delivery | immediate |
| Early retries | double the previous delay, beginning at the initial backoff |
| Late retries | capped at one hour between attempts |
| After the final attempt | event moves to the dead-letter queue |

Response classification is deliberately simple. A 2xx response succeeds. A 429 or a 5xx response is retryable on the next schedule slot. Other 4xx responses fail the attempt immediately, because a deterministic client error will not improve by waiting, but the event still continues through the remaining schedule unless the endpoint returns 410 Gone, which flags the subscription for merchant review.

## Dead-letter queue

When the retry schedule exhausts, the event moves to the subscription's dead-letter queue with the last response code and error detail attached. Operators replay single events or ranges from the dead-letter queue after the endpoint is fixed; a replayed event re-enters the schedule from the first retry rather than from where it left off, so a replay gets the full schedule again. Dead-lettered events are kept for 14 days before deletion. Dead-letter depth per subscription is visible in the merchant dashboard, and queue growth across subscriptions is itself an incident signal rather than a per-merchant curiosity.

## SLOs and capacity

| Indicator | Target | Window |
| --- | --- | --- |
| Delivery success before dead-letter | 99.5% of events | calendar month |
| First-attempt delivery latency, event to POST | p99 under 2 s | rolling 1 hour |
| Outbox consumer lag | p99 under one minute | rolling 1 hour |
| Subscription read availability | 99.99% | calendar month |

The delivery pipeline sustains 8000 attempts per minute at current volume, with headroom re-checked at the quarterly capacity review alongside Kafka partition headroom. A delivery backlog alert pages the Platform on-call; its thresholds and the triage steps live in the backlog runbook rather than on this page, so there is exactly one place to look during an incident.

## Failure modes

| Failure | Detection | Impact | First response |
| --- | --- | --- | --- |
| Merchant endpoint outage | Failing-delivery metrics per subscription | Backlog grows for that subscription; other merchants are unaffected | Run the backlog runbook; contact the merchant if the outage runs long |
| Signature mismatch reports | Merchant-reported verification failures | Merchants reject valid deliveries | Check key rotation state in the Config Service before rotating anything |
| DynamoDB throttling | Throttled-request metrics | Subscription reads fail; deliveries pause for the affected shards | Raise capacity; failover shifts reads if a region degrades |
| Outbox consumer lag | Partition lag metrics | Events deliver late; retry schedules shift out | Scale delivery workers; check Kafka partition headroom |
| Primary region degradation | Availability alarms | Traffic shifts to the standby deployment | Verify signature clocks and key caches on the standby after the shift |

## Runbooks

- [Webhook delivery backlog](../runbooks/webhook-backlog.md) -- triage when pending deliveries pile up faster than the schedule drains them.
- [Dead-letter queue growth](../runbooks/webhook-dispatcher-dlq.md) -- triage when dead-letter depth climbs across subscriptions.

Merchant-facing behavior during dispatcher outages is described in the [handling webhook failures](../guides/handling-webhook-failures.md) guide, and the subscription setup contract lives in the [creating webhook subscriptions](../guides/webhook-subscriptions.md) guide.

## Ownership

The dispatcher is owned by the Platform team on its weekly PagerDuty rotation. Because the dispatcher is the platform's outbound voice, incidents here are merchant-visible immediately; the team classifies them with the [severity definitions](../decisions/severity-levels.md) and communicates through status updates tied to the [incident review](../playbooks/incident-review.md) playbook. Signing key rotation is coordinated with the Platform security channel and always follows the signature decision rather than an ad hoc process.
